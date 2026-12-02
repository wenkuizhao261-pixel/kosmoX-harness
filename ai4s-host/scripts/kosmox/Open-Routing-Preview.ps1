[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Trial,
    [Parameter(Mandatory)][string] $Executable,
    [string] $ProfilePath = (Join-Path $env:LOCALAPPDATA 'KxRoute01'),
    [switch] $PrepareOnly
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$python = Join-Path $root 'runtime/kosmox/.venv-0.1.10/Scripts/python.exe'
$exe = (Resolve-Path -LiteralPath $Executable).Path
$trialPath = (Resolve-Path -LiteralPath $Trial).Path
$profile = [IO.Path]::GetFullPath($ProfilePath)
if (!(Test-Path -LiteralPath (Join-Path $profile 'examples-ready.json'))) {
    # Preserve only project records and native session history. Generate normal runtime configuration on startup.
    @'
import json, os, pathlib, shutil, sqlite3, sys, tempfile
from contextlib import closing
trial, target = map(pathlib.Path, sys.argv[1:])
record = json.loads((trial / "native-reopen.json").read_text(encoding="utf-8-sig"))
verified = json.loads((trial / "verified-desktop.json").read_text(encoding="utf-8-sig"))
assert verified["status"] == "passed" and len(verified["cases"]) == 2, "Both example reviews must be verified"
source = pathlib.Path(record["profile"])
assert not target.exists(), "Choose a new example profile or its completed profile"
target.parent.mkdir(parents=True, exist_ok=True)
stage = pathlib.Path(tempfile.mkdtemp(prefix="kx-ex-", dir=target.parent))
try:
    base = source / "projects"
    for case in record["cases"]:
        src = pathlib.Path(case["desktop_path"])
        assert src.parent.resolve() == (base / "projects").resolve() and not src.is_symlink() and not src.is_junction()
        assert all(not n.is_symlink() and not n.is_junction() for n in src.rglob("*")), "Unexpected project link"
        extended = lambda path: "\\\\?\\" + str(path.resolve())
        shutil.copytree(extended(src), extended(stage / "projects" / "projects" / src.name), ignore=shutil.ignore_patterns(".git"))
    state = stage / "state" / "runtime"
    data = pathlib.Path("xdg-data/opencode/opencode.db")
    (state/data).parent.mkdir(parents=True)
    with closing(sqlite3.connect((source/"state/runtime"/data).as_uri()+"?mode=ro", uri=True)) as old, closing(sqlite3.connect(state/data)) as new:
        old.backup(new)
        # OpenCode uses native absolute directories when restoring archived sessions.
        for table, cols in (("project_directory", ["directory"]), ("project", ["worktree","sandboxes"]),
                            ("session_v2", ["directory","path"]), ("worktree", ["directory"])):
            known = {c[1] for c in new.execute("pragma table_info("+table+")")}
            for col in cols:
                if col in known:
                    for before, after in [(str(base), str(target/"projects")), (base.as_posix(), (target/"projects").as_posix())]:
                        new.execute("update "+table+" set "+col+"=replace("+col+",?,?) where instr("+col+",?)>0", (before, after, before))
        new.commit()
        assert new.execute("pragma integrity_check").fetchone() == ("ok",)
        for case in record["cases"]:
            row = new.execute("select directory from session_v2 where id=?", (case["source_native_id"],)).fetchone()
            assert row and pathlib.Path(row[0]).is_relative_to(target/"projects"), "Native session missing in copied project"
    (state/"base-workspace.txt").write_text(str(target/"projects"),encoding="utf-8")
    first = pathlib.Path(record["cases"][0]["desktop_path"]).name
    (state/"active-workspace.txt").write_text(str(target/"projects/projects"/first),encoding="utf-8")
    (stage/"examples-ready.json").write_text(json.dumps({"schema":1,"cases":[c["case"] for c in verified["cases"]]}),encoding="utf-8")
    os.rename(stage,target)
finally:
    if stage.exists() and stage.resolve().parent == target.resolve().parent and stage.name.startswith("kx-ex-"): shutil.rmtree(extended(stage))
'@ | & $python -I -B - $trialPath $profile
    if ($LASTEXITCODE) { throw 'Could not prepare the verified examples.' }
}
if ($PrepareOnly) { return }
$env:KOSMOX_DESKTOP_PROFILE = $profile
$env:KOSMOX_PYTHON = $python
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $profile 'webview'
$env:OSD_STATE_DIR = Join-Path $profile 'state'
foreach ($name in @('OPENCODE_CONFIG','OPENCODE_CONFIG_CONTENT','OPENCODE_TEST_HOME','OPENCODE_DISABLE_MODELS_FETCH')) {
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe)
