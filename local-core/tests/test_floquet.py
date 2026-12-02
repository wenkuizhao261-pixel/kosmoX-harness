"""Fixed physical readings and negative cases made from copies of the original archives."""
import hashlib
import json
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np

from kosmox.floquet import analyze


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
ORACLES = {
    "uniform_tensor": (0.0000290225973630853, 0.0000314207949084430, -0.0396767529953359),
    "uniform_scalar": (0.0000798466191727113, 0.0000862406821084648, -0.0384982047780325),
}


class FloquetArchiveTests(unittest.TestCase):
    def copy_fixture(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        return Path(shutil.copytree(FIXTURES / "uniform_tensor", Path(temporary.name) / "archive"))

    def test_independent_reference_numbers_and_output_units(self):
        for name, reference in ORACLES.items():
            with self.subTest(archive=name):
                result = analyze(FIXTURES / name, 1)
                for field, expected in zip(("upper", "lower", "directionality"), reference):
                    self.assertAlmostEqual(result[field], expected, delta=1e-12)
                self.assertEqual(result["unit"], "fraction of incident power")
                self.assertEqual(result["directionality_unit"], "1")
                self.assertEqual(result["polarization"], "all")
                self.assertEqual(result["harmonic"], 1)
                json.dumps(result, allow_nan=False)

    def test_output_polarization_matches_independent_raw_component_powers(self):
        folder = FIXTURES / "uniform_tensor"
        summary = json.loads((folder / "result.json").read_bytes())["summary"]
        inputs = summary["inputs"]
        incident, = [i for i, port in enumerate(inputs) if port["side"] == "upper"
                     and port["polarization"] == "TE" and port["harmonic"] == 0 and port["order"] == [0, 0]]
        with np.load(folder / "arrays.npz", allow_pickle=False) as arrays:
            amps = arrays["outgoing"][:, incident]
        for pol in ("TE", "TM"):
            selected = analyze(folder, 1, pol)
            for side in ("upper", "lower"):
                row, = [i for i, port in enumerate(summary["outputs"]) if port["side"] == side
                        and port["polarization"] == pol and port["harmonic"] == 1]
                expected = (amps[row].real ** 2 + amps[row].imag ** 2) / summary["input_power"][incident]
                self.assertAlmostEqual(selected[side], expected, delta=1e-15)

    def test_tampered_material_bytes_and_missing_member_rejected(self):
        folder = self.copy_fixture()
        with (folder / "material.npz").open("ab") as member:
            member.write(b"changed")
        with self.assertRaisesRegex(ValueError, "digest"):
            analyze(folder, 1)
        (folder / "material.npz").unlink()
        with self.assertRaises(FileNotFoundError):
            analyze(folder, 1)

    def test_valid_member_hash_cannot_override_request_identity(self):
        folder = self.copy_fixture()
        record = json.loads((folder / "result.json").read_bytes())
        request = json.loads((folder / "request.json").read_bytes())
        request["frequency"] += 0.01
        raw = json.dumps(request).encode()
        (folder / "request.json").write_bytes(raw)
        next(m for m in record["artifacts"] if m["role"] == "request")["sha256"] = hashlib.sha256(raw).hexdigest()
        (folder / "result.json").write_text(json.dumps(record), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "identity"):
            analyze(folder, 1)

    def alter_outputs(self, folder, mode):
        record = json.loads((folder / "result.json").read_bytes())
        summary = record["summary"]
        path = folder / "arrays.npz"
        with np.load(path, allow_pickle=False) as saved:
            arrays = {key: saved[key] for key in saved.files}
        selected = [i for i, p in enumerate(summary["outputs"]) if p["harmonic"] == 1]
        if mode == "missing":
            row = selected[0]
            summary["outputs"].pop(row)
            arrays["outgoing"] = np.delete(arrays["outgoing"], row, axis=0)
        elif mode == "zero_TM":
            for i in selected:
                if summary["outputs"][i]["polarization"] == "TM":
                    arrays["outgoing"][i] = 0
        else:
            arrays["outgoing"][selected] = 0
        summary["output_power"] = np.sum(np.abs(arrays["outgoing"]) ** 2, axis=0).tolist()
        np.savez(path, **arrays)
        next(m for m in record["artifacts"] if m["role"] == "fields_and_ports")["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
        (folder / "result.json").write_text(json.dumps(record), encoding="utf-8")

    def test_absent_channel_is_not_zero_filled(self):
        folder = self.copy_fixture()
        self.alter_outputs(folder, "missing")
        with self.assertRaisesRegex(ValueError, "Missing output channel"):
            analyze(folder, 1)

    def test_existing_ports_with_zero_total_have_no_directionality(self):
        folder = self.copy_fixture()
        self.alter_outputs(folder, "zero")
        result = analyze(folder, 1)
        self.assertEqual((result["upper"], result["lower"], result["directionality"]), (0., 0., None))
        json.dumps(result, allow_nan=False)

    def test_inspector_keeps_zero_tm_distinct_from_missing_tm(self):
        from kosmox import core
        from kosmox.service import dispatch

        archive = self.copy_fixture()
        self.alter_outputs(archive, "zero_TM")
        with tempfile.TemporaryDirectory() as tmp:
            core.init_project(tmp)
            ref = core.register(tmp, archive)
            info = dispatch(tmp, "input.inspect", {key: ref[key] for key in ("artifact_id", "revision")})
        row, = [r for r in info["rows"] if r["harmonic"] == 1]
        self.assertEqual((row["lower_TM"], row["upper_TM"], row["directionality_TM"]), (0., 0., None))
        self.assertAlmostEqual(row["directionality"], row["directionality_TE"])
        json.dumps(info, allow_nan=False)

    def test_selection_rejects_unavailable_harmonic_or_unknown_polarization(self):
        for harmonic, pol in ((100, "all"), (1, "both"), (True, "TE")):
            with self.subTest(harmonic=harmonic, polarization=pol), self.assertRaises(ValueError):
                analyze(FIXTURES / "uniform_scalar", harmonic, pol)
