"""Prepare and reopen two independent Work records used in routing acceptance."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kosmox import core, service


SOFTWARE = "请核验 KosmoX 在 Windows 的长路径修复。确认固定输入清单确实超过 260 字符，再检查注册、调用、集成和回读能否在同一个 Work 完成。标明哪些边界经过测试。"
GOLDSTONE = "请核验指定九模 Maxwell–Kerr 条纹在 q=0 的轴向平移 Goldstone 方向。区分二维近单位谱子空间内的证据、数值近零和严格零，并说明有限 q 还缺什么。"


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(core.encode(data))


def goldstone_measurement(path):
    report = load(path)
    runs = report["fresh_integrations"]
    if len(runs) < 2:
        raise ValueError("Expected two independently integrated solver settings")
    data = {"schema": "goldstone.check-summary/1", "scope": report["model_scope"],
            "measurements": {
                "period_count": report["parameters"]["periods"],
                "return_residual_a": runs[0]["axial_unit_tangent_return_residual"],
                "return_residual_b": runs[1]["axial_unit_tangent_return_residual"],
                "cluster_dimension": runs[-1]["spectrum"]["cluster_dimension"],
                "cluster_max_distance_from_unity": max(row["spectrum"]["cluster_max_distance_from_unity"] for row in runs),
                "nearest_excluded_distance": min(row["spectrum"]["nearest_excluded_distance_from_unity"] for row in runs),
                "max_tangent_projection_residual": max(row["spectrum"]["tangent_projection_residual_spectral"] for row in runs),
                "finite_shift_residual": report["finite_spatial_translation"]["endpoint_equivariance_residual_relative"],
            }, "thresholds": report["spectral_acceptance_criteria"],
            "source_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "verdict": "passed" if report["checks_passed"] and report["spectral_acceptance_passed"] else "failed"}
    return data


def software_measurement(root):
    if os.name != "nt":
        raise ValueError("This acceptance case uses native Windows filesystem behavior")
    command = [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_operations.py", "-v"]
    process = subprocess.run(command, cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    output = process.stdout + process.stderr
    relevant = [line for line in output.splitlines() if "test_long_project_register_invoke_and_reopen" in line]
    if not relevant:
        raise ValueError("The focused Windows regression did not run")
    return {"schema": "kosmox.windows-long-path-check/1", "test_run_exit_status": process.returncode,
            "test": relevant[0], "scope": "Native Windows process. The assertion requires the pinned input manifest path to exceed MAX_PATH and verifies archived input registration, operation integration, and result readback.",
            "observed": {"minimum_manifest_path_length_exclusive": 260, "test_passed": process.returncode == 0 and relevant[0].endswith("ok")},
            "verdict": "passed" if process.returncode == 0 and relevant[0].endswith("ok") else "failed"}


def seed(case, folder, report_dir, source):
    project = core.init_project(folder)
    gold = case == "goldstone"
    title, prompt = ("Goldstone q=0 平移方向核验", GOLDSTONE) if gold else ("Windows 长路径固定输入回归", SOFTWARE)
    work = core.create_work(folder, title)
    work_id = work["work_id"]

    def call(op, **fields):
        return service.dispatch(folder, op, {"work_id": work_id, **fields})

    if gold:
        data = goldstone_measurement(source)
        check_observed = "两档精度重新积分 2T，并分别核对近单位谱簇和平移切向量投影。"
        limits = "指定九模条纹 q=0 轴向平移；两根数值分裂依赖精度，有限 q 与横向扰动未核验。"
        agreement = {"objective": prompt, "check_method": "用两档积分精度对照轴向切向量回归及近单位谱簇投影。",
                     "completion_standard": "分别报告回归残差、谱簇维度与投影残差，并说明适用范围。"}
    else:
        data = software_measurement(Path(__file__).resolve().parents[1])
        check_observed = data["test"]
        limits = "本地原生 Windows 和一个固定夹具；UNC 或其他存储拓扑留作独立用例。"
        agreement = {"objective": prompt, "check_method": "运行已提交的 Windows 长路径回归测试。",
                     "completion_standard": "固定清单路径超过 260 字符，注册、运行、集成与读回均成功。"}
    compact = folder / "routing-evidence.json"
    save(compact, data)
    material = call("material.attach", path=str(compact))
    step = call("step.begin", title="委派独立核验", agreement=agreement, request_id="seed-review-task")
    source_step = call("step.begin", title="登记本机验证来源", agreement=agreement, request_id="seed-source-task")
    check = call("step.check", step_id=source_step["step_id"], agreement_revision=1, observed=check_observed,
                 verdict=data["verdict"], limitations=limits, request_id="seed-source-check")
    call("step.end", step_id=source_step["step_id"], expected_revision=1, status="completed",
         outcome=check_observed, request_id="seed-source-finished")
    pin = {"kind": "material", "material_id": material["material_id"], "revision": material["revision"],
           "locator": "$.measurements" if gold else "$.observed"}
    plan = call("plan.revise", plan_id="verification", expected_revision=0, request_id="seed-plan",
                source={"text": prompt}, objective=title, completion_standard=agreement["completion_standard"],
                members=[{"step_id": source_step["step_id"], "agreement_revision": 1},
                         {"step_id": step["step_id"], "agreement_revision": 1, "depends_on": [
                             {"step_id": source_step["step_id"], "agreement_revision": 1,
                              "check_id": check["check_id"], "deliverable": pin}]}], reason="登记本地测量与独立复核的顺序")
    manifest = {"case": case, "project_path": str(folder.resolve()), "project_id": project["project_id"],
                "copy_id": project["copy_id"], "work_id": work_id, "step_id": step["step_id"],
                "source_step_id": source_step["step_id"], "agreement_revision": 1,
                "material_id": material["material_id"], "material_revision": material["revision"],
                "check_id": check["check_id"], "plan_id": plan["plan_id"], "plan_revision": plan["revision"],
                "prompt": prompt, "configured_native_session": None}
    save(report_dir / "seed.json", manifest)
    save(report_dir / "evidence.json", data)
    return manifest


def verify(manifest):
    folder = Path(manifest["project_path"])
    work = {"work_id": manifest["work_id"]}
    read = lambda op, **fields: service.dispatch(folder, op, {**work, **fields})
    plan = read("plan.get", plan_id=manifest["plan_id"], revision=manifest["plan_revision"])
    task = read("step.read", step_id=manifest["step_id"], revision=manifest["agreement_revision"])
    source = read("step.read", step_id=manifest["source_step_id"], revision=1)
    evidence = read("material.read", material_id=manifest["material_id"], revision=manifest["material_revision"])
    routes = read("routing.get")
    return {"case": manifest["case"], "agreement_revision": task["revision"], "plan_revision": plan["revision"],
            "plan_view": plan["view"], "source_check": next(x for x in source["checks"] if x["check_id"] == manifest["check_id"]),
            "material_revision": evidence["revision"], "attempts": routes["attempts"], "results": routes["results"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=("goldstone", "software-long-path", "verify"))
    parser.add_argument("--project", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--goldstone-source", type=Path)
    args = parser.parse_args()
    if args.case == "verify":
        result = verify(load(args.output / "seed.json"))
        save(args.output / "reopen.json", result)
    else:
        if args.project is None or args.case == "goldstone" and args.goldstone_source is None:
            parser.error("Seeding requires a project and Goldstone additionally requires the source report")
        existing = args.output / "seed.json"
        if existing.exists():
            raise SystemExit("This isolated fixture is already seeded")
        result = seed(args.case, args.project, args.output, args.goldstone_source)
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
