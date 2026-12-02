"""Check the desktop and tool entry points from a real client process."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from kosmox import core


class TransportTests(unittest.TestCase):
    def exchange(self, mode, project, messages, *scope):
        env = dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parents[1]), PYTHONUTF8="1")
        process = subprocess.run([sys.executable, "-B", "-m", "kosmox", mode, project, *scope],
                                 input="".join(json.dumps(m) + "\n" for m in messages),
                                 encoding="utf-8", capture_output=True, env=env, timeout=30)
        self.assertEqual(process.returncode, 0, process.stderr)
        return [json.loads(line) for line in process.stdout.splitlines()]

    def test_version_and_work_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            init = self.exchange("api", project, [
                {"id": 1, "api": 0, "op": "project.open"},
                {"id": 2, "api": 1, "op": "project.open"},
                {"id": 3, "api": 1, "op": "work.create", "args": {"title": "甲"}}])
            self.assertFalse(init[0]["ok"])
            self.assertTrue(init[1]["ok"])
            work = init[2]["data"]["work_id"]
            foreign = core.create_work(tmp, "乙")["work_id"]
            def request(id_, method, params):
                return {"jsonrpc": "2.0", "id": id_, "method": method, "params": params}
            responses = self.exchange("mcp", project, [
                request(1, "initialize", {"protocolVersion": "2025-03-26"}),
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                request(2, "tools/list", {}),
                request(3, "tools/call", {"name": "kosmox_note", "arguments": {"work_id": foreign, "text": "wrong"}}),
                request(4, "tools/call", {"name": "kosmox_note", "arguments": {"text": "current"}}),
            ], work, "--runtime", "codex")
            self.assertEqual(len(responses), 4)
            self.assertEqual(responses[0]["result"]["protocolVersion"], "2025-03-26")
            names = {t["name"] for t in responses[1]["result"]["tools"]}
            self.assertIn("kosmox_run", names)
            self.assertNotIn("material.attach", names)
            self.assertTrue(responses[2]["result"]["isError"])
            body = json.loads(responses[3]["result"]["content"][0]["text"])
            self.assertEqual(body["work_id"], work)

    def test_recall_only_session_cannot_invoke_hidden_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            core.init_project(tmp)
            work = core.create_work(tmp, "Handoff")["work_id"]
            listing, denied = self.exchange("mcp", tmp, [
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                 "params": {"name": "kosmox_note", "arguments": {"text": "unexpected"}}},
            ], work, "--only-tool", "kosmox_route_recall")
            self.assertEqual([t["name"] for t in listing["result"]["tools"]], ["kosmox_route_recall"])
            self.assertTrue(denied["result"]["isError"])
            self.assertEqual(json.loads(denied["result"]["content"][0]["text"])["code"], "FORBIDDEN")

    def test_host_actor_owns_the_receipt_across_processes(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            core.init_project(folder)
            work = core.create_work(folder, "shared analysis")["work_id"]
            source = core.register(folder, Path(__file__).resolve().parents[1] / "fixtures" / "uniform_tensor")
            args = {k: source[k] for k in ("artifact_id", "revision")}
            args.update(work_id=work, harmonic=1, request_id="same-intent")
            msg = dict(id=1, api=1, op="run.submit", args=args)
            first, = self.exchange("api", folder, [msg], "--actor", "account:member-a")
            retry, = self.exchange("api", folder, [msg], "--actor", "account:member-a")
            other, = self.exchange("api", folder, [msg], "--actor", "account:member-b")
            self.assertEqual(first["data"]["actor"], "account:member-a")
            self.assertEqual(retry["data"]["run_id"], first["data"]["run_id"])
            self.assertNotEqual(other["data"]["run_id"], first["data"]["run_id"])
