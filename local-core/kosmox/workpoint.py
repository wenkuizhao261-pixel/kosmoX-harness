"""Content-addressed checkpoints of a registered local project's working files.

The manifest describes regular-file bytes within an explicit capture policy. It
does not represent an atomic filesystem snapshot, ACLs, or an installed OS.
"""
import hashlib
from importlib import metadata
import json
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile

from . import core


MAX_FILE = 64 * 1024 * 1024
MAX_BYTES = 256 * 1024 * 1024
MAX_ENTRIES = 10_000
MAX_METADATA = 8 * 1024 * 1024
BLOCK = 256 * 1024
IGNORED = {
    "node_modules", "venv", "dist", "build", "target", "coverage", "__pycache__",
    "private", "secrets", "credentials", "site-packages",
}
ENV_FILES = {
    "pyproject.toml", "uv.lock", "poetry.lock", "pipfile", "pipfile.lock",
    "requirements.txt", "environment.yml", "environment.yaml", "conda-lock.yml",
    "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock",
    "cargo.toml", "cargo.lock", "go.mod", "go.sum", "renv.lock", "dockerfile",
}
PRIVATE = re.compile(r"(^|[._-])(credentials?|secrets?|passwords?|tokens?|private[-_]?key|api[-_]?key|service[-_]?account)([._-]|$)", re.I)
SECRET_SUFFIXES = (".pem", ".key", ".pfx", ".p12", ".keychain", ".jks", ".kdbx")


class CaptureUnavailable(ValueError):
    """A valid working copy could not be captured at this boundary."""
    reason = "capture_io"


class CaptureLimit(CaptureUnavailable):
    """The configured budget cannot hold this workspace boundary."""
    reason = "budget_exceeded"


class WorkspaceChanged(CaptureUnavailable):
    reason = "workspace_changed"


class GitUnavailable(CaptureUnavailable):
    reason = "git_unavailable"


def _budget(name, default):
    setting = os.environ.get("KOSMOX_CHECKPOINT_" + name)
    if setting is None:
        return default
    if not re.fullmatch(r"[1-9][0-9]{0,17}", setting):
        raise ValueError("Invalid checkpoint budget configuration")
    return int(setting)


def _link(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0)
                                               & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _directory(path, create=False):
    if create:
        path.mkdir(exist_ok=True)
    info = path.lstat()
    if _link(info) or not stat.S_ISDIR(info.st_mode):
        raise ValueError("Checkpoint directory is not a regular directory")
    return path


def _regular(path):
    info = path.lstat()
    if _link(info) or not stat.S_ISREG(info.st_mode):
        raise ValueError("Invalid checkpoint file")
    return info


def _signature(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_mtime_ns, info.st_size


def _open(path, signature):
    # Compare the opened handle *before* reading. On POSIX O_NOFOLLOW also
    # prevents following the last component in a rename race.
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                 | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0))
    stream = os.fdopen(fd, "rb")
    if _signature(os.fstat(fd)) != signature:
        stream.close()
        raise WorkspaceChanged("Workspace changed during checkpoint")
    return stream


def _metadata(path):
    info = _regular(path)
    if info.st_size > MAX_METADATA:
        raise CaptureLimit("Oversized checkpoint metadata")
    with _open(path, _signature(info)) as handle:
        data = handle.read(MAX_METADATA + 1)
    if len(data) != info.st_size:
        raise ValueError("Checkpoint metadata changed during read")
    return data


def _identity(db):
    if db.name != ".kosmox":
        raise ValueError("A registered project record directory is required")
    _directory(db)
    project = json.loads(_metadata(db / "project.json"))
    if project.get("schema") != "kosmox.project/1":
        raise ValueError("Unsupported project identity")
    return {k: core.checked_id(project[k], 32) for k in ("project_id", "copy_id")}


def _check_registration(workspace, db, identity):
    if db.parent == workspace:
        return
    # In-place imports keep records under <bindings>/records/<workspace hash>.
    # The filesystem boundary is the host-registered working copy.
    key = core.location_name(workspace)
    if os.name == "nt":
        key = key.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
    key = hashlib.sha256(key.encode()).hexdigest()
    if db.parent.name != key or db.parent.parent.name != "records":
        raise ValueError("Workspace does not match the registered working copy")
    binding = json.loads(_metadata(db.parents[2] / (key + ".json")))
    if (binding.get("schema") != "kosmox.ai4s-in-place/1" or binding.get("record_store") != "host"
            or binding.get("workspace_key") != key or not binding.get("ai4s_project_id")
            or any(binding.get(k) != v for k, v in identity.items())):
        raise ValueError("Invalid external working-copy binding")


def _excluded(relative):
    parts = tuple(p.lower() for p in relative.parts)
    name = parts[-1]
    # Project guidance and workflow definitions belong to the working inputs;
    # agent state, credentials and other hidden application folders do not.
    if len(parts) >= 2 and parts[0] in {".agents", ".github"}:
        if parts[:2] not in {(".agents", "skills"), (".github", "workflows")}:
            return "private_or_generated"
    approved_dot = name in {".gitignore", ".gitattributes", ".python-version", ".editorconfig"}
    approved_dot |= len(parts) == 1 and name in {".agents", ".github"}
    if (name.startswith(".") and not approved_dot
            or name in IGNORED or name.endswith((".egg-info", ".pyc", ".pyo"))):
        return "private_or_generated"
    if (PRIVATE.search(name) or name.endswith(SECRET_SUFFIXES)
            or name in {"id_rsa", "id_ed25519", "id_dsa", "id_ecdsa", "kubeconfig", "terraform.tfstate"}):
        return "credential_file"
    return None


def _scan(root):
    files, omitted = {}, {}
    count = 0
    limit = _budget("ENTRIES", MAX_ENTRIES)
    def visit(directory):
        nonlocal count
        _directory(directory)
        if directory.resolve(strict=True) != directory:
            raise ValueError("Directory changed during checkpoint")
        with os.scandir(directory) as entries:
            for entry in entries:
                count += 1
                if count > limit:
                    raise CaptureLimit("Workspace checkpoint entry budget exceeded")
                relative = Path(entry.path).relative_to(root)
                reason = _excluded(relative)
                if not reason:
                    p = Path(entry.path)
                    # DirEntry.stat on Windows may return zero for st_ino and st_dev.
                    info = p.lstat()
                    if _link(info):
                        reason = "link"
                    elif stat.S_ISDIR(info.st_mode):
                        if (p / ".git").exists():
                            reason = "nested_repository"
                        else:
                            visit(p)
                    elif not stat.S_ISREG(info.st_mode) or info.st_nlink > 1:
                        reason = "special_or_shared_file"
                    else:
                        files[p.relative_to(root).as_posix()] = _signature(info)
                if reason:
                    omitted[reason] = omitted.get(reason, 0) + 1
    visit(root)
    return files, omitted


def _git(root, paths):
    if not (root / ".git").exists():
        return set(), None
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
    env["GIT_OPTIONAL_LOCKS"] = "0"
    prefix = ["git", "-c", "core.fsmonitor=false", "-C", str(root)]
    # Bounded paths from the filesystem walk. Tracked files are retained even
    # if a later ignore rule matches them. No Git object store is copied.
    try:
        proc = subprocess.run(prefix + ["check-ignore", "--stdin", "-z"],
                              input=b"".join(os.fsencode(p) + b"\0" for p in paths),
                              capture_output=True, timeout=15, env=env)
        rev = subprocess.run(prefix + ["rev-parse", "--verify", "HEAD"], capture_output=True,
                             timeout=15, env=env).stdout.decode("ascii", "replace").strip()
    except (FileNotFoundError, subprocess.TimeoutExpired) as error:
        raise GitUnavailable("Git did not confirm the working-copy scope in time") from error
    if proc.returncode not in (0, 1):
        raise ValueError("Could not determine Git's working-copy scope")
    return {os.fsdecode(p) for p in proc.stdout.split(b"\0") if p}, rev if re.fullmatch(r"[0-9a-f]{40,64}", rev) else None


def _sync_folder(path):
    if os.name == "posix":
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _hash(path, signature, output=None):
    h = hashlib.sha256()
    with _open(path, signature) as source:
        remaining = signature[4]
        while remaining:
            chunk = source.read(min(BLOCK, remaining))
            if not chunk:
                raise WorkspaceChanged("Workspace changed during checkpoint")
            h.update(chunk)
            if output is not None:
                output.write(chunk)
            remaining -= len(chunk)
        if source.read(1) or _signature(os.fstat(source.fileno())) != signature:
            raise WorkspaceChanged("Workspace changed during checkpoint")
    return h.hexdigest()


def _ensure_blob(folder, digest, size, write):
    """Re-use verified content. Only new bytes are written and synchronised."""
    dest = folder / digest

    def validate():
        info = _regular(dest)
        if info.st_size != size or _hash(dest, _signature(info)) != digest:
            raise ValueError("Damaged checkpoint content")

    if dest.exists() or dest.is_symlink():
        validate()
        return
    tmp = None
    try:
        with NamedTemporaryFile(dir=folder, prefix=".pending-", delete=False) as output:
            tmp = Path(output.name)
            write(output)
            output.flush()
            os.fsync(output.fileno())
        # NTFS cannot replace a file a concurrent verifier has opened.
        try:
            os.link(tmp, dest)
        except FileExistsError:
            validate()
        _sync_folder(folder)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def _store_file(folder, path, signature):
    # Most research/code files are small. Bound RAM for large files and read
    # them twice only when their content is new.
    if signature[4] <= BLOCK:
        with _open(path, signature) as handle:
            data = handle.read(BLOCK + 1)
            if len(data) != signature[4] or _signature(os.fstat(handle.fileno())) != signature:
                raise WorkspaceChanged("Workspace changed during checkpoint")
        digest = hashlib.sha256(data).hexdigest()
        _ensure_blob(folder, digest, len(data), lambda stream: stream.write(data))
    else:
        digest = _hash(path, signature)

        def write(stream):
            if _hash(path, signature, stream) != digest:
                raise WorkspaceChanged("Workspace changed while storing checkpoint")

        _ensure_blob(folder, digest, signature[4], write)
    return digest


def _environment(files):
    versions = {}
    for name in ("kosmox-local-core", "numpy"):
        try:
            versions[name] = metadata.version(name)
        except metadata.PackageNotFoundError:
            pass
    return {
        "schema": "kosmox.workpoint-environment/1",
        "observer": "kosmox-local-research-service",
        "platform": sys.platform, "architecture": platform.machine(),
        "python": platform.python_version(), "python_implementation": platform.python_implementation(),
        "observed_packages": versions,
        "declarations": [entry for entry in files if Path(entry["path"]).name.lower() in ENV_FILES],
        "coverage": "service_runtime_and_workspace_declarations",
        "replay_verified": False,
    }


def _put_json(folder, obj):
    raw = core.encode(obj)
    if len(raw) > MAX_METADATA:
        raise CaptureLimit("Checkpoint metadata budget exceeded")
    digest = hashlib.sha256(raw).hexdigest()
    _ensure_blob(folder, digest, len(raw), lambda stream: stream.write(raw))
    return digest


def capture(workspace: Path, store: Path) -> dict:
    """Capture a boundary before formal project changes, then return its fixed reference."""
    db = core.storage_path(Path(store).absolute())
    try:
        root = core.storage_path(workspace).resolve(strict=True)
        identity = _identity(db)
        _check_registration(root, db, identity)
    except (ValueError, OSError, KeyError) as exc:
        raise ValueError("Cannot validate the registered working copy") from exc
    try:
        return _capture_registered(root, db, identity)
    except OSError as exc:
        raise CaptureUnavailable("Working files or checkpoint storage unavailable") from exc


def _capture_registered(root, db, identity):
    points = _directory(db / "workpoints", True)
    blobs = _directory(points / "blobs", True)
    environments = _directory(points / "environments", True)
    manifests = _directory(points / "manifests", True)
    files, excluded = _scan(root)
    ignored, commit = _git(root, files)
    if ignored:
        excluded["git_ignored"] = len(ignored)
    included = {p: s for p, s in files.items() if p not in ignored}
    file_limit = _budget("FILE_BYTES", MAX_FILE)
    total_limit = _budget("TOTAL_BYTES", MAX_BYTES)
    if any(s[4] > file_limit for s in included.values()) or sum(s[4] for s in included.values()) > total_limit:
        raise CaptureLimit("Workspace checkpoint byte budget exceeded")
    records = []
    for relative, sig in sorted(included.items()):
        path = root / relative
        if path.resolve(strict=True) != path:
            raise ValueError("Workspace changed during checkpoint")
        digest = _store_file(blobs, path, sig)
        records.append({"path": relative, "bytes": sig[4], "sha256": digest})
    later, _ = _scan(root)
    later_ignored, later_commit = _git(root, later)
    if {p: s for p, s in later.items() if p not in later_ignored} != included or later_commit != commit:
        raise WorkspaceChanged("Workspace changed during checkpoint; retry from the current state")
    environment = _put_json(environments, _environment(records))
    manifest = {
        "schema": "kosmox.workspace-files/1", **identity, "git_commit": commit,
        "policy": "regular-project-files/1", "excluded": excluded,
        "files": records, "environment_sha256": environment,
    }
    manifest_id = _put_json(manifests, manifest)
    return {"schema": "kosmox.workpoint-ref/1", "manifest_sha256": manifest_id,
            "environment_sha256": environment, "observed_at": core.now(),
            "file_count": len(records), "byte_count": sum(r["bytes"] for r in records)}


def _read_fixed(folder, digest):
    raw = _metadata(_directory(folder) / core.checked_id(digest, 64))
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("Damaged checkpoint metadata")
    return json.loads(raw)


def verify(store: Path, manifest_sha256: str) -> dict:
    """Verify the selected manifest, its environment and every referenced file."""
    db = core.storage_path(store)
    identity = _identity(db)
    points = _directory(db / "workpoints")
    manifest = _read_fixed(points / "manifests", manifest_sha256)
    if manifest.get("schema") != "kosmox.workspace-files/1" or any(manifest.get(k) != v for k, v in identity.items()):
        raise ValueError("Checkpoint belongs to another working copy")
    env = _read_fixed(points / "environments", manifest["environment_sha256"])
    if env.get("schema") != "kosmox.workpoint-environment/1":
        raise ValueError("Unsupported checkpoint environment")
    blobs = _directory(points / "blobs")
    for row in manifest["files"]:
        blob = blobs / core.checked_id(row["sha256"], 64)
        info = _regular(blob)
        if info.st_size != row["bytes"] or _hash(blob, _signature(info)) != row["sha256"]:
            raise ValueError("Damaged checkpoint content")
    return manifest
