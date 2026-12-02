from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from kosmox import core, workpoint


class WorkpointTests(unittest.TestCase):
    def setUp(self):
        sandbox = TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.outer = Path(sandbox.name).resolve()
        self.project = self.outer / "working copy"
        self.identity = core.init_project(self.project)
        self.store = self.project / ".kosmox"

    def capture(self):
        return workpoint.capture(self.project, self.store)

    def manifest(self, point):
        return workpoint.verify(self.store, point["manifest_sha256"])

    def test_two_boundaries_keep_independent_bytes_and_environment(self):
        source = self.project / "method.py"
        lock = self.project / "requirements.txt"
        source.write_bytes(b"original script\n")
        lock.write_bytes(b"numpy==2.2.6\n")
        first = self.capture()
        duplicate = self.capture()
        self.assertEqual(first["manifest_sha256"], duplicate["manifest_sha256"])
        blob_dir = self.store / "workpoints" / "blobs"
        original_blobs = set(blob_dir.iterdir())
        source.write_bytes(b"changed script\n")
        second = self.capture()
        self.assertEqual(len(set(blob_dir.iterdir()) - original_blobs), 1)
        self.assertEqual(second["environment_sha256"], first["environment_sha256"])
        lock.write_bytes(b"numpy==2.3.0\n")
        third = self.capture()
        self.assertNotEqual(third["environment_sha256"], first["environment_sha256"])
        original = {f["path"]:f for f in self.manifest(first)["files"]}
        self.assertEqual((blob_dir / original["method.py"]["sha256"]).read_bytes(), b"original script\n")
        env = json.loads((self.store / "workpoints/environments" / first["environment_sha256"]).read_bytes())
        self.assertEqual((blob_dir / env["declarations"][0]["sha256"]).read_bytes(), b"numpy==2.2.6\n")
        self.assertFalse(env["replay_verified"])
        self.assertNotIn("PATH", env)

    def test_scope_rejects_foreign_source_and_resolves_registered_shadow(self):
        foreign = self.outer / "external"
        foreign.mkdir()
        (foreign / "experiment.txt").write_text("material", encoding="utf-8")
        with self.assertRaises(ValueError):
            workpoint.capture(foreign, self.store)
        name = str(foreign)
        if os.name == "nt":
            name = name.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
        key = hashlib.sha256(name.encode()).hexdigest()
        index = self.outer / "host-bindings"
        record_dir = index / "records" / key
        identity = core.init_project(record_dir)
        shadow = record_dir / ".kosmox"
        record = {"schema":"kosmox.ai4s-in-place/1", "workspace_key":key, "ai4s_project_id":"host-project",
                  "record_store":"host", "project_id":identity["project_id"], "copy_id":identity["copy_id"]}
        binding = index / (key + ".json")
        binding.write_text(json.dumps(record), encoding="utf-8")
        point = workpoint.capture(foreign, shadow)
        rows = workpoint.verify(shadow, point["manifest_sha256"])["files"]
        self.assertEqual([row["path"] for row in rows], ["experiment.txt"])
        self.assertFalse((foreign / ".kosmox").exists())
        binding.write_text(json.dumps(record | {"copy_id":"0"*32}), encoding="utf-8")
        with self.assertRaises(ValueError):
            workpoint.capture(foreign, shadow)

    def test_credentials_metadata_dependencies_and_shared_files_are_excluded(self):
        outside = self.outer / "elsewhere"
        outside.write_text("fixture outside scope", encoding="utf-8")
        for folder in [".openscience", "private", "node_modules", ".venv"]:
            path = self.project / folder
            path.mkdir()
            (path / "fixture").write_text("fixture", encoding="utf-8")
        for file in [".env", "credentials.json", "test-access-token.txt", "keys.pem"]:
            (self.project / file).write_text("fixture", encoding="utf-8")
        os.link(outside, self.project / "shared.txt")
        try:
            (self.project / "external-link").symlink_to(outside)
        except OSError:
            pass  # Windows can require special privileges to make symlinks.
        (self.project / "actual.txt").write_text("included", encoding="utf-8")
        rows = self.manifest(self.capture())
        self.assertEqual({v["path"] for v in rows["files"]}, {"KOSMOX.md", "actual.txt"})
        self.assertIn("private_or_generated", rows["excluded"])
        self.assertEqual(rows["excluded"]["special_or_shared_file"], 1)

    @unittest.skipUnless(shutil.which("git"), "Git required")
    def test_git_ignored_and_tracked_uncommitted_are_distinguished(self):
        def git(*args):
            env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
            env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
            result = subprocess.run(["git", "-C", str(self.project), *args], env=env, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        git("init", "-q")
        (self.project / "tracked.txt").write_text("before", encoding="utf-8")
        git("add", "--", "tracked.txt")
        (self.project / "tracked.txt").write_text("after", encoding="utf-8")
        (self.project / ".gitignore").write_text("tracked.txt\nlarge.csv\n", encoding="utf-8")
        (self.project / "large.csv").write_bytes(b"a" * 5120)
        with patch.object(workpoint, "MAX_FILE", 1024):
            manifest = self.manifest(self.capture())
        paths = {row["path"]:row["sha256"] for row in manifest["files"]}
        self.assertEqual(paths["tracked.txt"], hashlib.sha256(b"after").hexdigest())
        self.assertNotIn("large.csv", paths)
        self.assertEqual(manifest["excluded"]["git_ignored"], 1)

    def test_project_skills_and_workflows_are_inputs(self):
        for name in [".agents/skills/model/SKILL.md", ".github/workflows/ci.yaml",
                     ".python-version", ".agents/sessions/chat.json",
                     ".agents/skills/model/private/settings.yaml", ".github/workflows/.env"]:
            target = self.project / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"fixture")
        names = {f["path"] for f in self.manifest(self.capture())["files"]}
        self.assertEqual(names, {"KOSMOX.md", ".agents/skills/model/SKILL.md",
                                 ".github/workflows/ci.yaml", ".python-version"})

    def test_interrupted_capture_never_publishes_a_point(self):
        file = self.project / "changing.txt"
        file.write_bytes(b"before")
        original = workpoint._scan
        attempts = []
        def scan(root):
            if attempts:
                file.write_bytes(b"new content")
            attempts.append(1)
            return original(root)
        with patch.object(workpoint, "_scan", side_effect=scan):
            with self.assertRaisesRegex(ValueError, "changed"):
                self.capture()
        self.assertEqual(list((self.store / "workpoints/manifests").iterdir()), [])
        with patch.object(workpoint, "MAX_FILE", 3):
            with self.assertRaisesRegex(ValueError, "budget"):
                self.capture()

    def test_capture_budgets_can_be_raised_for_a_scientific_project(self):
        (self.project / "measurement.bin").write_bytes(b"s" * 4096)
        with patch.dict(os.environ, {"KOSMOX_CHECKPOINT_FILE_BYTES": "4095"}):
            with self.assertRaises(workpoint.CaptureLimit):
                self.capture()
        with patch.dict(os.environ, {"KOSMOX_CHECKPOINT_FILE_BYTES": "8192"}):
            found = {r["path"]: r["bytes"] for r in self.manifest(self.capture())["files"]}
            self.assertEqual(found["measurement.bin"], 4096)

    def test_parallel_capture_publishes_one_manifest_and_rejects_corrupt_bytes(self):
        with ThreadPoolExecutor(3) as pool:
            refs = list(pool.map(lambda _: self.capture(), range(3)))
        ids = {ref["manifest_sha256"] for ref in refs}
        self.assertEqual(len(ids), 1)
        manifest = self.manifest(refs[0])
        blob = self.store / "workpoints/blobs" / manifest["files"][0]["sha256"]
        content = blob.read_bytes()
        blob.write_bytes(b"z" * len(content))
        with self.assertRaisesRegex(ValueError, "Damaged"):
            self.manifest(refs[0])
