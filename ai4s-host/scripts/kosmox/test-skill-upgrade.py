"""Exercise a real osd upgrade and OpenCode discovery in a fresh private profile.

From ai4s-host run:
    python scripts/kosmox/test-skill-upgrade.py --receipt ../outputs/ai4s-skills-v1/native-upgrade.json

Use --osd and --opencode to test other local production binaries. No provider or
network account is involved. The only HTTP connection this test opens is loopback.
"""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from urllib import error, parse, request

ROOT = Path(__file__).resolve().parents[2]
RETIRED = set("""ai4s-agent research-explorer experiment-suite literature-survey
paper-writer integrity-auditor mindmap-render computer-use domain-check large-file
modal-run osd-agents publication-figures remote-compute stats-integrity traceability-review""".split())
OFFICE_BROWSER = {"docx", "pdf", "pptx", "xlsx", "open-science-browser"}
PROJECT = set("""kx-figure-architecture kx-figure-production kx-literature-search
kx-literature-synthesis kx-manuscript-writing kx-research-design kx-research-execution
kx-research-exploration kx-research-positioning kx-research-review kx-results-interpretation
kx-scientific-argument kx-study-reading kx-host-controls kx-data-inspection
kx-compute-backends kx-outline-render""".split())
USER_ID = "lab-local-research-notes"


def require(match, message):
    if not match:
        raise RuntimeError(message)


def snapshot(directory):
    return {p.relative_to(directory).as_posix(): (hashlib.sha256(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
            for p in sorted(directory.rglob("*")) if p.is_file()}


def setup_resources(temp, packaged=None):
    if packaged is not None:
        registry = {entry.parent.name: entry.parent for pack in ("skills-kosmox", "skills-office", "skills-agent-browser")
                    for entry in (packaged/pack).glob("*/SKILL.md")}
        require(set(registry) == PROJECT | OFFICE_BROWSER, "Packaged resources do not match the release catalog")
        return packaged, registry
    resources = temp / "resources"
    registry = {}
    base = ROOT / "runtime/skills"
    for pack, source in (("skills-kosmox", base/"kosmox"), ("skills-office", base/"external/anthropic-skills"),
                         ("skills-agent-browser", base/"external/agent-browser")):
        for skill in source.glob("*/SKILL.md"):
            name = skill.parent.name
            if name not in PROJECT | OFFICE_BROWSER:
                continue
            destination = resources / pack / name
            shutil.copytree(skill.parent, destination)
            registry[name] = destination
    require(set(registry) == PROJECT | OFFICE_BROWSER, "The release resource set is incomplete")
    return resources, registry


def write_fixture(directory, name):
    directory.mkdir(parents=True)
    (directory / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: Isolated upgrade fixture for {name}.\n---\n\n# {name}\n\nLocally edited fixture {name}.\n",
        encoding="utf-8")
    (directory / "local-notes.txt").write_bytes(f"original bytes for {name}\r\n".encode())


def environment(temp, runtime):
    # Build an allowlist instead of forwarding any personal account credentials.
    system = {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "LANG",
              "PROGRAMFILES", "PROGRAMFILES(X86)", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"}
    env = {key: value for key, value in os.environ.items() if key.upper() in system}
    private = {"HOME": temp/"home", "USERPROFILE": temp/"home", "LOCALAPPDATA": temp/"local",
               "APPDATA": temp/"roaming", "TMP": temp/"tmp", "TEMP": temp/"tmp", "TMPDIR": temp/"tmp",
               "XDG_CONFIG_HOME": runtime/"xdg-config", "XDG_DATA_HOME": runtime/"xdg-data",
               "XDG_CACHE_HOME": runtime/"xdg-cache", "XDG_STATE_HOME": runtime/"xdg-state"}
    for key, directory in private.items():
        directory.mkdir(parents=True, exist_ok=True)
        env[key] = str(directory)
    env["OPENCODE_DISABLE_MODELS_FETCH"] = "true"
    env["OPENCODE_DISABLE_AUTOUPDATE"] = "true"
    return env


def discover(executable, workspace, env, files):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    token = secrets.token_hex(24)
    url = f"http://127.0.0.1:{port}/api/skill?" + parse.urlencode({"location[directory]": str(workspace)})
    header = base64.b64encode(("opencode:" + token).encode()).decode()
    local = request.build_opener(request.ProxyHandler({}))
    req = request.Request(url, headers={"Authorization": "Basic " + header})
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    server = subprocess.Popen([str(executable), "serve", "--hostname", "127.0.0.1", "--port", str(port)],
                              cwd=workspace, env={**env, "OPENCODE_SERVER_PASSWORD": token},
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
    deadline, last_ids = time.monotonic() + 135, []
    try:
        while time.monotonic() < deadline:
            require(server.poll() is None, "OpenCode serve exited before the catalog was ready")
            try:
                with local.open(req, timeout=5) as response:
                    rows = json.load(response)["data"]
            except (error.URLError, OSError):
                time.sleep(.4)
                continue
            last_ids = [r["id"] for r in rows]
            if not set(files).issubset(last_ids):
                time.sleep(.4)
                continue
            require(len(set(last_ids)) == len(rows), "Native skill IDs repeat")
            builtin, users = {}, {}
            for row in rows:
                if row["path"].startswith("/builtin/"):
                    builtin[row["id"]] = row["path"]
                else:
                    users[row["id"]] = row
            require(set(users) == set(files), f"Unexpected active skill IDs: {sorted(set(users) ^ set(files))}")
            for name, location in files.items():
                row = users[name]
                text = location.read_text(encoding="utf-8-sig").strip()
                content = row["content"].replace("\r\n", "\n").strip()
                require(Path(row["path"]).resolve() == location.resolve(), f"Wrong native path for {name}")
                require(bool(row["description"].strip()), f"No native description for {name}")
                require(content in (text, text.split("---", 2)[2].strip()), f"Wrong native content for {name}")
            return {"http_status": 200, "native_row_count": len(rows), "active_ids": sorted(users),
                    "runtime_builtins": builtin, "matching_paths_and_bodies": len(users)}
        raise RuntimeError(f"Timed out waiting for /api/skill. Last visible IDs: {last_ids}")
    finally:
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=8)


def exercise(temp, args):
    resources, registry = setup_resources(temp, args.resources)
    state, workspace = temp / "state", temp / "work"
    workspace.mkdir()
    runtime = state / "runtime"
    env = environment(temp, runtime)
    active = runtime / "xdg-config/opencode/skills"
    for name in RETIRED:
        write_fixture(active/name, name)
    for name in OFFICE_BROWSER:
        shutil.copytree(registry[name], active/name)
    custom = active / "user" / USER_ID
    write_fixture(custom, USER_ID)
    before = {name: snapshot(active/name) for name in RETIRED | OFFICE_BROWSER}
    note = snapshot(custom)
    initial = {name: active/name/"SKILL.md" for name in before}
    initial[USER_ID] = custom/"SKILL.md"
    original = discover(args.opencode, workspace, env, initial)
    print(f"Before upgrade: {len(initial)} active skills verified", flush=True)
    operation = [str(args.osd), "provision-skills", "--state-dir", str(state), "--resources", str(resources)]
    subprocess.run(operation, env=env, cwd=workspace, check=True, capture_output=True, timeout=90)
    archives = runtime / "skill-backups"
    batches = sorted(archives.iterdir())
    require(len(batches) == 1, "Expected exactly one upgrade backup")
    require({p.name for p in batches[0].iterdir()} == RETIRED, "Backup does not match the retired entries")
    for name in RETIRED:
        require(not (active/name).exists(), f"Retired ID still active: {name}")
        require(snapshot(batches[0]/name) == before[name], f"Archive differs for {name}")
    for name in OFFICE_BROWSER:
        require(snapshot(active/name) == before[name], f"Unchanged passthrough skill modified: {name}")
    require(snapshot(custom) == note, "User skill changed during upgrade")
    files = {name: active/name/"SKILL.md" for name in registry}
    files[USER_ID] = custom/"SKILL.md"
    first_snapshot, backup_snapshot = snapshot(active), snapshot(archives)
    subprocess.run(operation, env=env, cwd=workspace, check=True, capture_output=True, timeout=90)
    require(first_snapshot == snapshot(active) and backup_snapshot == snapshot(archives)
            and batches == sorted(archives.iterdir()), "Second provision changed the active or backup tree")
    upgraded = discover(args.opencode, workspace, env, files)
    print(f"After two provisions: {len(files)} active skills verified", flush=True)
    version = subprocess.check_output([str(args.opencode), "--version"], env=env, cwd=workspace, timeout=30).decode().strip()
    return {"checked_at_utc": datetime.now(timezone.utc).isoformat(), "opencode_version": version,
            "operation": "osd provision-skills", "discovery_endpoint": "GET /api/skill?location[directory]=<workspace>",
            "before": original, "after": upgraded, "kosmox": len(PROJECT), "passthrough": len(OFFICE_BROWSER),
            "user_fixture": USER_ID, "retired_archived_byte_for_byte": sorted(RETIRED),
            "passthrough_contents_and_mtimes_unchanged": True, "user_content_and_mtimes_unchanged": True,
            "second_provision_changed_files_or_backups": False, "model_inference_requested": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--osd", type=Path, default=ROOT/"target/kosmox-skills-v1/debug/osd.exe")
    parser.add_argument("--opencode", type=Path, default=ROOT/"apps/desktop/src-tauri/binaries/opencode-x86_64-pc-windows-msvc.exe")
    parser.add_argument("--resources", type=lambda p: Path(p).resolve(), help="Use the resources staged beside the desktop or CLI executable")
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    args.osd, args.opencode = args.osd.resolve(), args.opencode.resolve()
    for executable in (args.osd, args.opencode):
        require(executable.is_file(), f"Missing binary: {executable}")
    with tempfile.TemporaryDirectory(prefix="kx-upgrade-", ignore_cleanup_errors=True) as temp:
        receipt = exercise(Path(temp).resolve(), args)
    data = json.dumps(receipt, indent=2, ensure_ascii=False) + "\n"
    if args.receipt:
        args.receipt.parent.mkdir(parents=True, exist_ok=True)
        args.receipt.write_text(data, encoding="utf-8")
    else:
        print(data)


if __name__ == "__main__":
    main()
