"""Run the two archived Floquet cases in fresh projects, then reopen and verify them."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import mkdtemp

import numpy as np


ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT / "fixtures"
QUANTITIES = ("upper", "lower", "directionality")
MEMBERS = {"request.json", "result.json", "arrays.npz", "material.npz"}
ARCHIVES = {"A": "uniform_tensor", "B": "uniform_scalar"}
BASELINE = {
    "A": (0.0000290225973630853, 0.0000314207949084430, -0.0396767529953359),
    "B": (0.0000798466191727113, 0.0000862406821084648, -0.0384982047780325),
}
TOLERANCE = 1e-12
WORK_TITLE = "正一阶方向性"


def check(condition, detail):
    if not condition:
        raise ValueError(detail)


def read_json(file):
    return json.loads(file.read_bytes())


def checked_manifest():
    """Pin all eight input files before computing any reference values."""
    manifest = read_json(FIXTURES / "manifest.json")
    check(set(manifest["archives"]) == set(ARCHIVES.values()), "Fixture manifest needs both archives")
    for name, members in manifest["archives"].items():
        check(set(members) == MEMBERS, f"Unexpected fixture members for {name}")
        for member, declared in members.items():
            data = (FIXTURES / name / member).read_bytes()
            actual = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            check(actual == declared, f"Mismatch in {name}/{member}")
    return manifest


def raw_reference(folder):
    """Compute the four port powers directly from the raw complex amplitudes."""
    summary = read_json(folder / "result.json")["summary"]
    incident = {"harmonic": 0, "order": [0, 0], "polarization": "TE", "side": "upper"}
    input_column, = [i for i, port in enumerate(summary["inputs"]) if port == incident]
    pin = summary["input_power"][input_column]
    check(math.isfinite(pin) and pin > 0, "Invalid incident power")
    with np.load(folder / "arrays.npz", allow_pickle=False) as archive:
        amplitudes = archive["outgoing"][:, input_column]
    powers = {}
    for side in ("upper", "lower"):
        terms = []
        for polarization in ("TE", "TM"):
            idx, = [i for i, port in enumerate(summary["outputs"])
                    if (port["harmonic"], port["order"], port["side"], port["polarization"])
                    == (1, [0, 0], side, polarization)]
            z = amplitudes[idx]
            terms.append(float(z.real * z.real + z.imag * z.imag) / pin)
        powers[side] = math.fsum(terms)
    up, down = powers["upper"], powers["lower"]
    powers["directionality"] = (up - down) / (up + down)
    return powers


def call(directory, record, *arguments, expect_failure=False):
    command = [sys.executable, "-m", "kosmox", *map(str, arguments)]
    env = {**os.environ, "PYTHONPATH": str(ROOT), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"}
    result = subprocess.run(command, cwd=directory, env=env, capture_output=True,
                            text=True, encoding="utf-8", timeout=60)
    entry = {"command": command, "exit_code": result.returncode, "stderr": result.stderr}
    record["commands"].append(entry)
    if expect_failure:
        check(result.returncode != 0, f"Unexpected success: {arguments!r}")
        entry["stdout"] = result.stdout
        return
    if result.returncode:
        raise RuntimeError(f"{arguments[0]} failed ({result.returncode}): {result.stderr or result.stdout}")
    entry["reply"] = json.loads(result.stdout)
    return entry["reply"]


def run_demo(directory, record):
    record["fixture_manifest"] = checked_manifest()
    projects = record["projects"]
    for label, name in ARCHIVES.items():
        project = directory / label
        state = call(directory, record, "init", project)
        work = call(directory, record, "work", project, WORK_TITLE)
        archive = FIXTURES / name
        asset = call(directory, record, "register", project, archive)
        run = call(directory, record, "run", project, work["work_id"], asset["artifact_id"],
                   asset["revision"], "--harmonic", 1)
        check(run["status"] == "succeeded" and run["work_id"] == work["work_id"], "Unexpected run ownership or status")
        for field in ("artifact_id", "revision", "representation"):
            check(run["input"][field] == asset[field], f"{label} run input mismatch: {field}")
        check(run["input"]["selection"]["harmonic"] == 1, "Wrong harmonic selection")
        check(run["method"]["id"] and run["method"]["revision"], "Incomplete method revision")
        check(run["output"]["artifact_id"] and run["output"]["revision"], "Incomplete output revision")
        reference = raw_reference(archive)
        differences = {}
        for key, expected in zip(QUANTITIES, BASELINE[label]):
            value = run["result"][key]
            delta = max(abs(value - reference[key]), abs(value - expected))
            check(math.isfinite(value) and delta <= TOLERANCE, f"{label}/{key} exceeds tolerance")
            differences[key] = {"raw": abs(value-reference[key]), "specification": abs(value-expected)}
        projects[label] = {
            "project_id": state["project_id"], "work_id": work["work_id"], "work_title": WORK_TITLE,
            "archive": name, "registered": asset, "run": run, "raw_reference": reference,
            "specification_reference": dict(zip(QUANTITIES, BASELINE[label])), "absolute_errors": differences,
        }
    first, second = projects["A"], projects["B"]
    for key in ("project_id", "work_id"):
        check(first[key] != second[key], f"Projects share {key}")
    check(first["run"]["run_id"] != second["run"]["run_id"], "Projects share run identity")
    for label, other in (("B", "A"), ("A", "B")):
        case = projects[label]
        reopened = call(directory, record, "show", directory / label, case["work_id"], case["run"]["run_id"])
        check(reopened == case["run"], f"{label} did not restore its original run")
        case["reopened_identical"] = True
        foreign_run = projects[other]["run"]["run_id"]
        call(directory, record, "show", directory / label, case["work_id"], foreign_run, expect_failure=True)
        case["foreign_run_rejected"] = True


def markdown(record):
    lines = ["# 正一阶方向性的双项目复验", "", "每条命令由新的 Python 进程运行。两个项目均使用同名 Work。",
             "", "| 项目 | 上侧入射功率分数 | 下侧入射功率分数 | 方向性 |", "| --- | ---: | ---: | ---: |"]
    for label, case in record["projects"].items():
        cells = [format(case["run"]["result"][key], ".16g") for key in QUANTITIES]
        lines.append(f"| {label} · {case['archive']} | " + " | ".join(cells) + " |")
    errors = [error for case in record["projects"].values() for pair in case["absolute_errors"].values()
              for error in pair.values()]
    lines.extend(("", f"从归档原始复振幅独立复算，同时核对规格参考值。两种对照的最大绝对差为 {max(errors):.3g}，容差为 1e-12。",
                  "", "另启进程按 B、A 的顺序从原 Work 查询，均找回相同运行记录。以另一项目的 Run ID 查询时均被拒绝。",
                  "", "逐项误差、八份输入的摘要、命令及各次 Run 的输入、方法和输出见 [evidence.json](evidence.json)。", ""))
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="create this new output directory")
    output = parser.parse_args().out
    if output is None:
        directory = Path(mkdtemp(prefix="kosmox-first-run-"))
    else:
        directory = output.absolute()
        try:
            directory.mkdir(parents=True, exist_ok=False)
        except FileExistsError:
            parser.error(f"Output path already exists: {directory}")
    record = {"status": "running", "python": platform.python_version(), "numpy": np.__version__,
              "platform": platform.platform(), "absolute_tolerance": TOLERANCE, "projects": {}, "commands": []}
    try:
        run_demo(directory, record)
        (directory / "RESULT.md").write_text(markdown(record), encoding="utf-8")
        record["status"] = "passed"
    except Exception as exc:
        record.update(status="failed", error=str(exc))
        raise
    finally:
        (directory / "evidence.json").write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(directory / "RESULT.md")


if __name__ == "__main__":
    main()
