"""Verify local job lifetime, competing requests and persisted scientific outcomes."""
import concurrent.futures
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from kosmox import core, jobs, service


ROOT = Path(__file__).resolve().parents[1]


def wait_for(predicate, seconds=12):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(0.03)
    raise AssertionError("Expected condition was not observed")


class JobTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        self.project = self.temp / "研究项目"
        core.init_project(self.project)
        self.work = core.create_work(self.project, "方向性")["work_id"]
        item = core.register(self.project, ROOT / "fixtures" / "uniform_tensor")
        self.args = {"work_id": self.work, "artifact_id": item["artifact_id"], "revision": item["revision"],
                     "harmonic": 1, "request_id": "one-physical-run"}
        self.first = self.manager()
        self.second = self.manager()

    def manager(self):
        manager = jobs.JobManager(self.project)
        self.addCleanup(manager.close)
        return manager

    def submit(self, manager):
        return manager.call("job.submit", self.args)

    def test_existing_synchronous_request_can_be_reused_only_with_its_original_arguments(self):
        receipt = service.dispatch(self.project, "run.submit", self.args)
        with self.assertRaisesRegex(service.ServiceError, "different scientific operation"):
            self.first.call("job.submit", {**self.args, "harmonic": 0})
        accepted = self.first.call("job.submit", self.args)
        self.assertEqual(accepted["status"], "succeeded")
        self.assertEqual(accepted["run"], receipt)
        self.assertEqual(core.show(self.project, self.work)["runs"], [receipt["run_id"]])

    def test_competing_owners_share_one_scientific_receipt_and_reject_drift(self):
        with concurrent.futures.ThreadPoolExecutor(2) as executor:
            records = list(executor.map(self.submit, (self.first, self.second)))
        self.assertEqual(records[0]["job_id"], records[1]["job_id"])
        lookup = {"work_id": self.work, "job_id": records[0]["job_id"]}
        job = wait_for(lambda: (r := self.first.call("job.read", lookup))["status"] == "succeeded" and r)
        self.assertEqual([job["run_id"]], core.show(self.project, self.work)["runs"])
        self.assertAlmostEqual(job["run"]["result"]["directionality"], -0.0396767529953359, delta=1e-12)
        self.first.close()
        self.second.close()
        fresh = self.manager()
        self.assertEqual(fresh.call("job.submit", self.args)["run"], job["run"])
        with self.assertRaises(service.ServiceError):
            fresh.call("job.submit", {**self.args, "harmonic": 0})
        other = core.create_work(self.project, "另一项工作")["work_id"]
        with self.assertRaises(service.ServiceError):
            fresh.call("job.read", {**lookup, "work_id": other})

    def slow_worker(self):
        # Only test children load this test double. The real worker accepts its
        # real request and verifies the fixed input before entering this gate.
        directory = self.temp / "slow"
        directory.mkdir()
        marker = self.temp / "actual-worker-pid"
        (directory / "sitecustomize.py").write_text(
            "import sys, os, time\nfrom pathlib import Path\n"
            "if 'kosmox.jobs' in sys.orig_argv:\n"
            " from kosmox import floquet\n"
            " def slow(*args):\n"
            f"  Path({str(marker)!r}).write_text(str(os.getpid()))\n"
            "  time.sleep(60)\n"
            " floquet.analyze = slow\n", encoding="utf-8")
        return marker, {**os.environ, "PYTHONPATH": os.pathsep.join([str(directory), str(ROOT)]),
                        "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}

    def test_real_api_process_closes_owned_jobs_and_new_process_reads_history(self):
        marker, env = self.slow_worker()
        processes = []

        def start():
            host = subprocess.Popen([sys.executable, "-B", "-m", "kosmox", "api", str(self.project)],
                                    cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    encoding="utf-8", stderr=subprocess.DEVNULL)
            processes.append(host)
            return host

        def send(host, op, params):
            host.stdin.write(json.dumps({"api": 1, "id": 1, "op": op, "args": params}) + "\n")
            host.stdin.flush()
            reply = json.loads(host.stdout.readline())
            self.assertTrue(reply["ok"], reply)
            return reply["data"]

        try:
            host = start()
            record = send(host, "job.submit", self.args)
            lookup = {"work_id": self.work, "job_id": record["job_id"]}
            wait_for(lambda: marker.is_file())
            self.assertEqual(send(host, "job.list", {"work_id": self.work})["jobs"][0]["job_id"], record["job_id"])
            self.assertEqual(send(host, "job.read", lookup)["run"]["status"], "unknown")
            host.stdin.close()
            self.assertEqual(host.wait(timeout=8), 0)
            fresh = start()
            self.assertEqual(send(fresh, "job.submit", self.args)["status"], "interrupted")
            self.assertEqual(send(fresh, "job.cancel", lookup)["status"], "interrupted")
            other = send(fresh, "work.create", {"title": "其他"})["work_id"]
            self.assertEqual(send(fresh, "job.list", {"work_id": other})["jobs"], [])
            self.assertEqual(send(fresh, "run.get", {"work_id": self.work, "run_id": record["run_id"]})["run_id"],
                             record["run_id"])
            messages = [
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                 "params": {"name": "kosmox_job_submit", "arguments": {}}},
            ]
            response = subprocess.run([sys.executable, "-B", "-m", "kosmox", "mcp", str(self.project), self.work],
                                      cwd=ROOT, env=env, encoding="utf-8", capture_output=True, timeout=10,
                                      input="".join(json.dumps(m) + "\n" for m in messages), check=True)
            catalog, unknown = map(json.loads, response.stdout.splitlines())
            tools = [item["name"] for item in catalog["result"]["tools"]]
            self.assertIn("kosmox_run", tools)
            self.assertFalse(any("job" in tool for tool in tools))
            self.assertTrue(unknown["result"]["isError"])
        finally:
            for process in processes:
                process.stdin.close()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
                process.stdout.close()

    def test_clean_close_or_cancel_retains_the_original_run_with_confirmed_worker_stop(self):
        marker, env = self.slow_worker()
        with patch.dict(os.environ, env):
            for op in ("job.cancel", "close"):
                with self.subTest(op=op):
                    manager = self.manager()
                    args = {**self.args, "request_id": op}
                    record = manager.call("job.submit", args)
                    wait_for(lambda: marker.is_file() and marker.read_text())
                    marker.unlink()
                    lookup = {"work_id": self.work, "job_id": record["job_id"]}
                    observed = self.second.call("job.cancel", lookup)
                    self.assertFalse(observed["can_cancel"])
                    if op == "close":
                        manager.close()
                    else:
                        self.assertEqual(manager.call(op, lookup)["status"], "cancelled")
                    reopened = self.second.call("job.read", lookup)
                    self.assertEqual(reopened["status"], "interrupted" if op == "close" else "cancelled")
                    self.assertEqual(reopened["run"]["status"], "unknown")
                    self.assertEqual(reopened["run"]["run_id"], record["run_id"])
                    self.assertEqual(self.second.call("job.submit", args)["status"], reopened["status"])

    @unittest.skipUnless(os.name == "nt", "Windows process-handle lifetime proof")
    def test_forced_parent_exit_terminates_actual_worker_and_restart_reports_unknown(self):
        from ctypes import wintypes as wt
        marker, env = self.slow_worker()
        parent_pid_file = self.temp / "actual-parent-pid"
        script = ("import json,os,sys,time\nfrom pathlib import Path\nfrom kosmox.jobs import JobManager\n"
                  "Path(sys.argv[3]).write_text(str(os.getpid()))\n"
                  "m=JobManager(sys.argv[1]); print(json.dumps(m.call('job.submit',json.loads(sys.argv[2]))),flush=True)\n"
                  "time.sleep(60)\n")
        with subprocess.Popen([sys.executable, "-B", "-c", script, str(self.project),
                               json.dumps(self.args), str(parent_pid_file)],
                              cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as host:
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
            kernel.OpenProcess.restype = wt.HANDLE
            kernel.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
            kernel.TerminateProcess.argtypes = [wt.HANDLE, wt.UINT]
            kernel.CloseHandle.argtypes = [wt.HANDLE]
            try:
                record = json.loads(host.stdout.readline())
                worker_pid = int(wait_for(lambda: marker.is_file() and marker.read_text()))
                observed = kernel.OpenProcess(0x100000, False, worker_pid)
                self.assertTrue(observed)
                try:
                    # A Windows venv can have a separate redirector. Terminate
                    # the actual Python manager, then wait on the pre-opened child handle.
                    parent = kernel.OpenProcess(0x1, False, int(parent_pid_file.read_text()))
                    self.assertTrue(parent)
                    try:
                        self.assertTrue(kernel.TerminateProcess(parent, 17))
                    finally:
                        kernel.CloseHandle(parent)
                    self.assertEqual(kernel.WaitForSingleObject(observed, 5000), 0)
                finally:
                    kernel.CloseHandle(observed)
                host.wait(timeout=5)
                lookup = {"work_id": self.work, "job_id": record["job_id"]}
                recovered = self.second.call("job.read", lookup)
                self.assertEqual(recovered["status"], "unknown")
                self.assertFalse(recovered["can_cancel"])
                self.assertEqual(self.second.call("job.submit", self.args)["job_id"], record["job_id"])
                self.assertEqual(core.show(self.project, self.work)["runs"], [record["run_id"]])
            finally:
                if host.poll() is None:
                    host.kill()
