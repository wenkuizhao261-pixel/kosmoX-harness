"""Drive the local research workflow through newly started CLI processes."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures"
TENSOR = (0.0000290225973630853, 0.0000314207949084430, -0.0396767529953359)
SCALAR = (0.0000798466191727113, 0.0000862406821084648, -0.0384982047780325)


class LocalCliTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def cli(self, *args, success=True, cwd=None):
        env = dict(os.environ, PYTHONPATH=str(ROOT), PYTHONUTF8="1")
        call = subprocess.run(
            [sys.executable, "-B", "-m", "kosmox", *map(str, args)],
            cwd=cwd or self.directory,
            env=env,
            capture_output=True,
            encoding="utf-8",
            timeout=30,
        )
        if success:
            self.assertEqual(call.returncode, 0, (args[0], call.stdout, call.stderr))
            return json.loads(call.stdout)
        self.assertNotEqual(call.returncode, 0, (args[0], call.stdout))
        self.assertTrue((call.stdout + call.stderr).strip(), "Expected a diagnostic")
        return json.loads(call.stderr)

    def run_analysis(self, project, work, artifact, harmonic=1, success=True):
        return self.cli(
            "run", project, work, artifact["artifact_id"], artifact["revision"],
            "--harmonic", harmonic, success=success,
        )

    def assert_result(self, receipt, work, artifact, expected):
        self.assertEqual(receipt["work_id"], work)
        self.assertEqual(receipt["input"]["artifact_id"], artifact["artifact_id"])
        self.assertEqual(receipt["input"]["revision"], artifact["revision"])
        self.assertEqual(receipt["input"]["representation"], artifact["representation"])
        self.assertEqual(receipt["input"]["selection"]["harmonic"], 1)
        self.assertTrue(receipt["method"]["id"])
        self.assertTrue(receipt["method"]["revision"])
        self.assertTrue(receipt["output"]["artifact_id"])
        self.assertTrue(receipt["output"]["revision"])
        for key, value in zip(("upper", "lower", "directionality"), expected):
            self.assertAlmostEqual(receipt["result"][key], value, delta=1e-12)

    def test_project_guide_available_from_a_new_process(self):
        project = self.directory / "研究项目 A"
        created = self.cli("init", project)
        self.assertTrue(created["project_id"])
        self.assertTrue((project / ".kosmox" / "project.json").is_file())
        self.assertEqual(self.cli("init", project)["project_id"], created["project_id"])
        self.assertEqual(self.cli("works", project)["works"], [])
        work = self.cli("work", project, "接续研究")
        self.assertEqual(self.cli("works", project)["works"], [work])
        self.assertIn("guide", (project / "KOSMOX.md").read_text(encoding="utf-8"))
        guide = self.cli("guide", project)
        self.assertIn("python -m kosmox", guide["standard"])
        self.assertIn("kosmox-local-research", guide["skill"])
        for key in ("standard", "skill"):
            adopted = project / ".kosmox" / "guides" / (key.upper() + ".md")
            self.assertEqual(guide[key].splitlines(), adopted.read_text(encoding="utf-8").splitlines())
        adopted.write_text("已修改的本地指引", encoding="utf-8")
        self.cli("guide", project, success=False)

    def test_same_title_in_two_projects_never_rebinds_a_saved_run(self):
        projects = [self.directory / letter / "研究项目" for letter in ("A", "B")]
        identities = [self.cli("init", p)["project_id"] for p in projects]
        self.assertNotEqual(*identities)
        works = [self.cli("work", p, "边带分析")["work_id"] for p in projects]
        archives = [self.cli("register", p, FIXTURES / name) for p, name in
                    zip(projects, ("uniform_tensor", "uniform_scalar"))]
        receipts = [self.run_analysis(p, w, a) for p, w, a in zip(projects, works, archives)]
        for i, expected in enumerate((TENSOR, SCALAR)):
            with self.subTest(project=i):
                p, w, a, r = projects[i], works[i], archives[i], receipts[i]
                self.assert_result(r, w, a, expected)
                self.assertEqual(
                    self.cli("show", p, w, r["run_id"], cwd=projects[1-i]), r
                )
                self.cli("show", projects[1-i], works[1-i], r["run_id"], success=False)
                self.run_analysis(p, w, archives[1-i], success=False)
                self.assertEqual(self.cli("show", p, w)["runs"], [r["run_id"]])

    def test_old_archive_and_result_survive_source_replacement_and_failure(self):
        project = self.directory / "恢复实验"
        self.cli("init", project)
        work = self.cli("work", project, "版本对照")["work_id"]
        live = self.directory / "端口谱"
        shutil.copytree(FIXTURES / "uniform_tensor", live)
        first = self.cli("register", project, live)
        previous = self.run_analysis(project, work, first)
        shutil.copytree(FIXTURES / "uniform_scalar", live, dirs_exist_ok=True)
        second = self.cli("register", project, live)
        self.assertEqual(first["artifact_id"], second["artifact_id"])
        self.assertNotEqual(first["revision"], second["revision"])
        changed = self.run_analysis(project, work, second)
        self.assert_result(changed, work, second, SCALAR)
        error = self.run_analysis(project, work, second, harmonic=999999, success=False)
        failed = self.cli("show", project, work, error["run_id"])
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["work_id"], work)
        self.assertEqual(failed["input"]["revision"], second["revision"])
        self.assertEqual(self.cli("show", project, work, previous["run_id"]), previous)
        repeated = self.run_analysis(project, work, first)
        self.assert_result(repeated, work, first, TENSOR)
        self.assertNotEqual(previous["run_id"], repeated["run_id"])
        history = self.cli("show", project, work)["runs"]
        for run in (previous, changed, failed, repeated):
            self.assertIn(run["run_id"], history)


if __name__ == "__main__":
    unittest.main()
