"""Filesystem-backed project records for trusted local workspaces."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4


MEMBERS = ("arrays.npz", "material.npz", "request.json", "result.json")
REPRESENTATION = "floquet.periodic-ports@1"
GUIDES = ("STANDARD.md", "SKILL.md")
RESOURCE_DIR = Path(__file__).with_name("resources")


class RunFailed(ValueError):
    def __init__(self, run_id, reason):
        self.run_id = run_id
        super().__init__(reason)


class RequestConflict(ValueError):
    pass


def storage_path(path):
    """Use extended absolute paths for Windows filesystem operations."""
    path = Path(path)
    if os.name != "nt":
        return path
    text = os.path.abspath(path)
    if text.startswith("\\\\?\\"):
        return Path(text)
    if text.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + text[2:])
    return Path("\\\\?\\" + text)


def location_name(path):
    """Canonical path used in existing source IDs and user-visible provenance."""
    text = str(path)
    if os.name == "nt" and text.startswith("\\\\?\\UNC\\"):
        return "\\\\" + text[8:]
    return text.removeprefix("\\\\?\\") if os.name == "nt" else text


def now():
    return datetime.now(UTC).isoformat()


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode()


def write_record(path, value):
    path.write_bytes(encode(value))


def read_record(path):
    return json.loads(path.read_text(encoding="utf-8"))


def checked_id(value, size):
    if not isinstance(value, str) or not re.fullmatch(f"[0-9a-f]{{{size}}}", value):
        raise ValueError("Invalid identifier")
    return value


def publish_dir(stage, dest):
    """A populated directory wins a simultaneous create; readers see a complete record."""
    try:
        stage.rename(dest)
        return True
    except OSError:
        if not dest.is_dir() or not any(dest.iterdir()):
            raise
        return False


def init_project(folder):
    root = storage_path(Path(folder).resolve())
    root.mkdir(parents=True, exist_ok=True)
    db = root / ".kosmox"
    if not db.exists():
        with TemporaryDirectory(dir=root, prefix=".kosmox-init-") as temp:
            stage = Path(temp) / "records"
            stage.mkdir()
            for name in ("works", "inputs", "guides"):
                (stage / name).mkdir()
            for name in GUIDES:
                shutil.copyfile(RESOURCE_DIR / name, stage / "guides" / name)
            write_record(stage / "project.json", {
                "schema": "kosmox.project/1", "project_id": uuid4().hex,
                "copy_id": uuid4().hex, "created_at": now(),
                "guides": {name: digest(stage / "guides" / name) for name in GUIDES},
            })
            publish_dir(stage, db)
    _, project = open_project(root)
    try:
        with (root / "KOSMOX.md").open("x", encoding="utf-8") as intro:
            intro.write("# KosmoX 项目\n\n项目标准和 Skill 在 [.kosmox/guides/](.kosmox/guides/)。\n"
                        "运行 `python -m kosmox guide .` 可读取本项目固定的指导。\n"
                        "研究记录在 [.kosmox/works/](.kosmox/works/)。\n")
    except FileExistsError:
        pass
    return project


def open_project(folder):
    db = storage_path(Path(folder).resolve()) / ".kosmox"
    file = db / "project.json"
    if db.is_symlink() or db.is_junction() or not file.is_file():
        raise ValueError("Open an initialized local KosmoX project")
    project = read_record(file)
    if project.get("schema") != "kosmox.project/1":
        raise ValueError("Unsupported project schema")
    return db, project


def guide(folder):
    db, project = open_project(folder)
    data = {}
    for name in GUIDES:
        path = db / "guides" / name
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != project["guides"][name]:
            raise ValueError(f"Project guide differs from its pinned revision: {name}")
        data["standard" if name == "STANDARD.md" else "skill"] = raw.decode("utf-8")
    return {"project_id": project["project_id"], "revisions": project["guides"], **data}


def create_work(folder, title):
    db, project = open_project(folder)
    if not title.strip():
        raise ValueError("Work title is required")
    record = {"schema": "kosmox.work/1", "work_id": uuid4().hex,
              "project_id": project["project_id"], "title": title.strip(), "created_at": now()}
    with TemporaryDirectory(dir=db, prefix="work-") as temp:
        stage = Path(temp) / "work"
        (stage / "runs").mkdir(parents=True)
        write_record(stage / "work.json", record)
        stage.rename(db / "works" / record["work_id"])
    return record


def locate_work(db, project, work_id):
    path = db / "works" / checked_id(work_id, 32)
    if not (path / "work.json").is_file():
        raise ValueError("Work unavailable in this project")
    record = read_record(path / "work.json")
    if record["project_id"] != project["project_id"] or record["work_id"] != work_id:
        raise ValueError("Work scope conflict")
    return path


def list_works(folder):
    db, project = open_project(folder)
    items = []
    for path in (db / "works").iterdir():
        if (path / "work.json").is_file():
            bound = locate_work(db, project, path.name)
            items.append(read_record(bound / "work.json"))
    return {"project_id": project["project_id"], "works": sorted(items, key=lambda w: w["created_at"])}


def revision_of(hashes):
    return hashlib.sha256(encode(hashes)).hexdigest()


def register(folder, archive):
    db, project = open_project(folder)
    archive = storage_path(archive).resolve(strict=True)
    location = location_name(archive)
    key = project["project_id"] + "\0" + os.path.normcase(location)
    artifact_id = hashlib.sha256(key.encode()).hexdigest()
    dest = db / "inputs" / artifact_id
    dest.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=db, prefix="register-") as temp:
        stage = Path(temp) / "revision"
        files = stage / "files"
        files.mkdir(parents=True)
        for name in MEMBERS:
            original = archive / name
            if not original.is_file():
                raise ValueError(f"Missing archive member: {name}")
            shutil.copyfile(original, files / name)
        hashes = {name: digest(files / name) for name in MEMBERS}
        revision = revision_of(hashes)
        record = {"schema": "kosmox.input/1", "project_id": project["project_id"],
                  "artifact_id": artifact_id, "revision": revision, "representation": REPRESENTATION,
                  "members": hashes, "source_directory": location}
        write_record(stage / "input.json", record)
        publish_dir(stage, dest / revision)
    saved, _ = resolve_input(db, project, artifact_id, revision)
    return saved


def resolve_input(db, project, artifact_id, revision):
    path = db / "inputs" / checked_id(artifact_id, 64) / checked_id(revision, 64)
    if not (path / "input.json").is_file():
        raise ValueError("Input revision unavailable in this project")
    record = read_record(path / "input.json")
    if (record["project_id"], record["artifact_id"], record["revision"], record["representation"]) != (
            project["project_id"], artifact_id, revision, REPRESENTATION):
        raise ValueError("Input scope or revision mismatch")
    if revision_of(record["members"]) != revision or set(record["members"]) != set(MEMBERS):
        raise ValueError("Input manifest digest mismatch")
    return record, path / "files"


def request_run_id(project_id, actor, request_id):
    return hashlib.sha256(encode([project_id, actor, "run.submit", request_id])).hexdigest()[:32]


def run(folder, work_id, artifact_id, revision, harmonic, polarization, *, request_id=None,
        actor="local-user", session_ref=None, agreement_ref=None, operation_ref=None):
    import numpy
    from . import floquet

    db, project = open_project(folder)
    work = locate_work(db, project, work_id)
    source, files = resolve_input(db, project, artifact_id, revision)
    run_id = uuid4().hex if request_id is None else request_run_id(project["project_id"], actor, request_id)
    location = work / "runs" / run_id
    selection = {"harmonic": harmonic, "polarization": polarization}
    record = {
        "schema": "kosmox.run/1", "project_id": project["project_id"], "copy_id": project["copy_id"],
        "work_id": work_id, "run_id": run_id, "requested_at": now(), "status": "accepted",
        "input": {"artifact_id": artifact_id, "revision": revision,
                  "representation": REPRESENTATION, "selection": selection},
        "method": {"id": "floquet.directionality", "revision": digest(Path(floquet.__file__))},
        "environment": {"python": os.sys.version.split()[0], "numpy": numpy.__version__},
        "guides": project["guides"],
    }
    if agreement_ref is not None:
        record["agreement_ref"] = agreement_ref
    if operation_ref is not None:
        record["operation_ref"] = operation_ref
    if request_id is not None:
        record.update(request_id=request_id, actor=actor)
        if session_ref is not None:
            record["session_ref"] = session_ref
        claims = db / "requests"
        claims.mkdir(exist_ok=True)
        claim = claims / run_id
        # One directory rename commits the immutable receipt before any scientific work.
        with TemporaryDirectory(dir=db, prefix="claim-") as temp:
            stage = Path(temp) / "claim"
            stage.mkdir()
            write_record(stage / "request.json", record)
            won = publish_dir(stage, claim)
        if not won:
            previous = read_record(claim / "request.json")
            if any(previous.get(key) != record.get(key) for key in (
                    "project_id", "copy_id", "work_id", "input", "actor", "request_id", "session_ref", "agreement_ref", "operation_ref")):
                raise RequestConflict("Request was already accepted with different arguments")
            return show(folder, work_id, run_id)
    try:
        with TemporaryDirectory(dir=work, prefix="accept-") as temp:
            stage = Path(temp) / "run"
            stage.mkdir()
            write_record(stage / "request.json", record)
            stage.rename(location)
    except OSError as exc:
        if request_id is not None:
            raise RunFailed(run_id, f"Request accepted; inspect the receipt before retrying: {exc}") from exc
        raise
    try:
        for name, sha in source["members"].items():
            if digest(files / name) != sha:
                raise ValueError(f"Pinned input changed: {name}")
        result = floquet.analyze(files, harmonic, polarization)
        output_id = uuid4().hex
        output = {"schema": "kosmox.result/1", "project_id": project["project_id"],
                  "artifact_id": output_id, "produced_by": run_id, "result": result}
        content = encode(output)
        with TemporaryDirectory(dir=location, prefix="finish-") as temp:
            stage = Path(temp) / "final"
            stage.mkdir()
            (stage / "output.json").write_bytes(content)
            record.update(status="succeeded", finished_at=now(), result=result,
                          output={"artifact_id": output_id, "revision": hashlib.sha256(content).hexdigest(),
                                  "file": "final/output.json"})
            write_record(stage / "receipt.json", record)
            stage.rename(location / "final")
    except Exception as exc:
        record.update(status="failed", finished_at=now(), error=str(exc))
        record.pop("result", None)
        record.pop("output", None)
        with TemporaryDirectory(dir=location, prefix="fail-") as temp:
            stage = Path(temp) / "final"
            stage.mkdir()
            write_record(stage / "receipt.json", record)
            stage.rename(location / "final")
        raise RunFailed(run_id, str(exc)) from exc
    return record


def show(folder, work_id, run_id=None):
    db, project = open_project(folder)
    work = locate_work(db, project, work_id)
    if run_id is None:
        ids = {p.name for p in (work / "runs").iterdir() if (p / "request.json").is_file()}
        for path in (db / "requests").glob("*/request.json"):
            if path.parent.name not in ids and read_record(path).get("work_id") == work_id:
                ids.add(path.parent.name)
        return {"work_id": work_id, "project_id": project["project_id"], "runs": sorted(ids)}
    location = work / "runs" / checked_id(run_id, 32)
    accepted = location / "request.json"
    if not accepted.is_file():
        accepted = db / "requests" / run_id / "request.json"
    if not accepted.is_file():
        raise ValueError("Run unavailable in this Work")
    final = location / "final" / "receipt.json"
    result = read_record(final if final.is_file() else accepted)
    if (result["project_id"], result["work_id"], result["run_id"]) != (project["project_id"], work_id, run_id):
        raise ValueError("Saved receipt does not belong to the requested Work")
    if result["status"] == "accepted":
        return {**result, "status": "unknown", "last_observed": "accepted"}
    if result["status"] == "succeeded" and digest(location / "final" / "output.json") != result["output"]["revision"]:
        raise ValueError("Saved output no longer matches its revision")
    return result
