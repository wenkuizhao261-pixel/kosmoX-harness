from concurrent.futures import ThreadPoolExecutor
import json
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from kosmox import core, floquet, operations, service, transport


class OperationTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        core.init_project(self.folder)
        self.work = core.create_work(self.folder, "Compare outgoing power")["work_id"]
        self.manifest = self.call("operation.catalog")["operations"][0]
        self.pin = {k:self.manifest[k] for k in ("release_id","operation_id","contract_version")}
        archive = core.register(self.folder,Path(__file__).resolve().parents[1] / "fixtures/uniform_tensor")
        self.step = self.call("step.begin",request_id="start",title="Compare powers",agreement={"objective":"Compare harmonics"})["step_id"]
        self.invoke = {**self.pin,"step_id":self.step,"agreement_revision":1,"artifact_id":archive["artifact_id"],
                       "revision":archive["revision"],"harmonic":1,"request_id":"calc"}

    def call(self, op, **args):
        return service.dispatch(self.folder, op, {"work_id":self.work, **args})

    def adopt(self):
        return self.call("operation.adopt",release_id=self.pin["release_id"],expected_revision=0,request_id="adopt")

    def test_invoke_registers_pinned_data_output_check_and_result(self):
        with self.assertRaises(service.ServiceError):
            self.call("operation.invoke",**self.invoke)
        with self.assertRaises(service.ServiceError):
            service.dispatch(self.folder,"operation.adopt",{"work_id":self.work,"release_id":self.pin["release_id"],
                             "expected_revision":0,"request_id":"fake"},actor="harness:codex")
        self.adopt()
        receipt = transport.call_tool(self.folder,self.work,"kosmox_invoke",self.invoke,runtime="codex")
        self.assertEqual(receipt["status"],"succeeded")
        self.assertAlmostEqual(receipt["result"]["directionality"],-0.0396767529953359,delta=1e-12)
        self.assertEqual(receipt["operation_ref"]["implementation"]["sha256"],receipt["method"]["revision"])
        self.assertEqual(receipt["operation_ref"]["loaded_skill_versions"],[])
        self.assertEqual(receipt["operation_ref"]["authorization"]["actor"],"harness:codex")
        linked = receipt["integration"]
        self.assertEqual((linked["status"],linked["check"]["verdict"]),("recorded","passed"))
        self.assertEqual(linked["material"]["revision"],receipt["output"]["revision"])
        self.assertEqual(linked["check"]["revision"],1)
        projected = self.call("research.state")["validations"][0]
        self.assertEqual(projected["criterion"],"directionality-output/1")
        result = next(i for i in self.call("work.state")["items"] if i["id"] == linked["result_id"])
        self.assertEqual((result["status"],len(result["evidence"])),("proposed",3))
        self.assertEqual(transport.call_tool(self.folder,self.work,"kosmox_invocation",{"run_id":receipt["run_id"]},runtime="opencode"),receipt)
        self.assertEqual(transport.call_tool(self.folder,self.work,"kosmox_invoke",self.invoke,runtime="codex"),receipt)
        self.assertEqual(self.call("work.state")["revision"],2)

    def test_rejected_inputs_do_not_execute_and_failed_execution_remains_queryable(self):
        self.adopt()
        for extra in ({"release_id":"wrong"},{"contract_version":"other"},{"agreement_revision":2},{"revision":"1"*64},{"harmonic":True}):
            with self.subTest(extra=extra), self.assertRaises(service.ServiceError):
                self.call("operation.invoke",**{**self.invoke, **extra})
        self.assertEqual(core.show(self.folder,self.work)["runs"],[])
        failed = self.call("operation.invoke",**{**self.invoke,"harmonic":15})
        self.assertEqual((failed["status"], failed["integration"]["status"]),("failed","not_applicable"))
        self.assertEqual(self.call("operation.get",request_id="calc")["run_id"],failed["run_id"])
        with self.assertRaises(service.ServiceError):
            self.call("operation.invoke",**self.invoke)
        foreign = core.create_work(self.folder,"Other")["work_id"]
        with self.assertRaises(service.ServiceError):
            self.call("operation.get",work_id=foreign,run_id=failed["run_id"])

    def test_unknown_during_execution_does_not_submit_again(self):
        self.adopt()
        started, release = Event(), Event()
        original = floquet.analyze
        def pause(*args):
            started.set()
            if not release.wait(10):
                raise RuntimeError("test synchronization timed out")
            return original(*args)
        with ThreadPoolExecutor(1) as pool, patch.object(floquet,"analyze",side_effect=pause) as compute:
            first = pool.submit(lambda:self.call("operation.invoke",**self.invoke))
            try:
                self.assertTrue(started.wait(10))
                pending = self.call("operation.get",request_id="calc")
                self.assertEqual(pending["status"],"unknown")
                duplicate = self.call("operation.invoke",**self.invoke)
                self.assertEqual((duplicate["run_id"],duplicate["status"]),(pending["run_id"],"unknown"))
            finally:
                release.set()
            final = first.result()
            self.assertEqual(compute.call_count,1)
        self.assertEqual((final["status"],final["run_id"]),("succeeded",pending["run_id"]))

    def test_recover_post_run_interruption_without_recomputing(self):
        self.adopt()
        with patch.object(operations.research,"material_attach",side_effect=OSError("test interruption")):
            first = self.call("operation.invoke",**self.invoke)
        self.assertEqual((first["status"],first["integration"]["status"]),("succeeded","pending"))
        self.call("step.end",step_id=self.step,request_id="finish",expected_revision=1,status="completed",outcome="Review completed")
        with patch.object(floquet,"analyze",side_effect=AssertionError("unexpected re-execution")):
            final = self.call("operation.invoke",**self.invoke)
        self.assertEqual(first["run_id"],final["run_id"])
        self.assertEqual(final["integration"]["status"],"recorded")
        step = self.call("step.read",step_id=self.step)
        self.assertEqual((len(step["checks"]),step["status"]),(1,"completed"))

    def test_skill_attribution_requires_bound_host_and_exact_pinned_guide(self):
        self.adopt()
        connection = "a" * 32
        self.call("session.bind", runtime="opencode", native_id="live-session", connection_id=connection)
        digest = core.guide(self.folder)["revisions"]["SKILL.md"]
        with self.assertRaises(ValueError):
            transport.call_tool(self.folder,self.work,"kosmox_invoke",{**self.invoke,"loaded_skill_sha256":digest},
                                connection=connection)
        for bound, supplied in ((None,digest),(connection,"0"*64)):
            with self.subTest(bound=bound), self.assertRaises(service.ServiceError):
                transport.call_tool(self.folder,self.work,"kosmox_invoke",self.invoke,connection=bound,
                                    loaded_skill_sha256=supplied)
        run = transport.call_tool(self.folder,self.work,"kosmox_invoke",self.invoke,connection=connection,
                                  turn_ref="message-42",loaded_skill_sha256=digest)
        self.assertEqual(run["operation_ref"]["loaded_skill_versions"],
                         [{"guide":"SKILL.md","sha256":digest,"source":"session_host"}])
        self.assertEqual(run["operation_ref"]["turn_ref"],"message-42")
        self.assertEqual(run["session_ref"]["native_id"],"live-session")

    def test_agent_proposal_cannot_enable_execution(self):
        proposed = {"kind":"decision","id":operations.KEY,"status":"proposed","text":self.pin["release_id"]}
        transport.call_tool(self.folder,self.work,"kosmox_work_commit",
                            {"expected_revision":0,"request_id":"recommend","changes":[proposed]})
        with self.assertRaises(service.ServiceError):
            transport.call_tool(self.folder,self.work,"kosmox_work_commit",{"expected_revision":1,
                "request_id":"accept","changes":[{**proposed,"status":"accepted"}]})
        with self.assertRaises(service.ServiceError):
            transport.call_tool(self.folder,self.work,"kosmox_invoke",self.invoke)
        self.assertEqual(core.show(self.folder,self.work)["runs"], [])

    def test_reconcile_after_a_user_adopted_the_output(self):
        self.adopt()
        publish = operations.research._publish
        def miss_integration(dest,data):
            if dest.name == "operation-integration":
                raise OSError("receipt write interrupted")
            return publish(dest,data)
        with patch.object(operations.research,"_publish",side_effect=miss_integration):
            first = self.call("operation.invoke",**self.invoke)
        self.assertEqual(first["integration"]["status"],"pending")
        state = self.call("work.state")
        item = next(row for row in state["items"] if row["kind"] == "result")
        self.call("work.commit",expected_revision=state["revision"],request_id="adopt-output",
                  changes=[{"kind":"result","id":item["id"],"status":"adopted","text":item["text"]}])
        with patch.object(floquet,"analyze",side_effect=AssertionError("unexpected new calculation")):
            recovered = self.call("operation.invoke",**self.invoke)
        self.assertEqual(recovered["integration"]["state_revision"],item["revision"])
        adopted = next(row for row in self.call("work.state")["items"] if row["kind"] == "result")
        self.assertEqual(adopted["status"],"adopted")

    @unittest.skipUnless(os.environ.get("KOSMOX_FLOQUET_ARCHIVE"), "Select the historical Floquet project")
    def test_original_archive_reaches_new_session_through_work_receipts(self):
        manifest = json.loads((Path(__file__).resolve().parents[1] / "fixtures/manifest.json").read_text(encoding="utf-8"))
        original = Path(os.environ["KOSMOX_FLOQUET_ARCHIVE"]) / manifest["source_directory"] / "uniform_tensor"
        expected = {name:row["sha256"] for name,row in manifest["archives"]["uniform_tensor"].items()}
        self.assertEqual({name:core.digest(original/name) for name in expected},expected)
        source = service.dispatch(self.folder,"input.register",{"archive":str(original)})
        self.adopt()
        run = transport.call_tool(self.folder,self.work,"kosmox_invoke",{
            **self.invoke,"artifact_id":source["artifact_id"],"revision":source["revision"]},runtime="opencode")
        state = transport.call_tool(self.folder,self.work,"kosmox_work_state",{},runtime="codex")
        candidate = next(i for i in state["items"] if i["id"] == run["integration"]["result_id"])
        ref = next(e for e in candidate["evidence"] if e["kind"] == "material")
        data = transport.call_tool(self.folder,self.work,"kosmox_material",
                                   {k:ref[k] for k in ("material_id","revision")},runtime="codex")
        values = json.loads(data["preview"])["result"]
        self.assertAlmostEqual(values["upper"],0.0000290225973630853,delta=1e-12)
        self.assertAlmostEqual(values["lower"],0.0000314207949084430,delta=1e-12)
        self.assertAlmostEqual(values["directionality"],-0.0396767529953359,delta=1e-12)
        self.assertEqual({name:core.digest(original/name) for name in expected},expected)

    @unittest.skipUnless(os.name == "nt", "Windows long-path records")
    def test_long_project_register_invoke_and_reopen(self):
        # With a short TEMP this still puts the pinned manifest beyond MAX_PATH.
        target = self.folder / ("comparison-" + "x" * 56) / ("adopted-" + "y" * 52)
        self.addCleanup(lambda: shutil.rmtree(Path(chr(92)*2 + "?" + chr(92) + str(target)), ignore_errors=True))
        core.init_project(target)
        work = core.create_work(target, "Long directory")["work_id"]
        def call(op, **args):
            return service.dispatch(target, op, {"work_id":work, **args})
        archive = Path(__file__).resolve().parents[1] / "fixtures/uniform_tensor"
        source = service.dispatch(target, "input.register", {"archive":str(archive)})
        rev_path = target / ".kosmox/inputs" / source["artifact_id"] / source["revision"] / "input.json"
        self.assertGreater(len(str(rev_path)),260)
        start = call("step.begin",request_id="start",title="Compare powers",agreement={"objective":"Read archived harmonic"})
        self.assertIsNotNone(start["checkpoint"])
        release = call("operation.catalog")["operations"][0]
        call("operation.adopt", release_id=release["release_id"],expected_revision=0,request_id="adopt")
        run = call("operation.invoke", **{k:release[k] for k in ("operation_id","contract_version","release_id")},
                   step_id=start["step_id"],agreement_revision=1,artifact_id=source["artifact_id"],
                   revision=source["revision"],harmonic=1,request_id="long")
        self.assertEqual((run["status"],run["integration"]["status"]),("succeeded","recorded"))
        pinned = run["integration"]["material"]
        read = call("material.read", **{k:pinned[k] for k in ("material_id","revision")})
        self.assertAlmostEqual(json.loads(read["preview"])["result"]["directionality"],-0.0396767529953359)
        self.assertEqual(call("operation.get",request_id="long")["run_id"],run["run_id"])
