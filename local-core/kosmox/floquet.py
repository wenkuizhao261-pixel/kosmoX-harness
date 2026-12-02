"""Read the four members of a saved native_periodic_source_v1 archive.

Port selection and normalization follow PTC scientific_workbench/plugins/floquet.py
(source SHA-256 3b486e1157a07169333b2fe5651ea87d829d8201364c1065ed34d157c7706a3f).
PTC sptc_toolbox/artifacts.py defines the canonical request key. License below.
"""

# MIT License
# Copyright (c) 2026 Floquet–Maxwell contributors
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

import hashlib
import io
import json
import math
from pathlib import Path
from zipfile import BadZipFile

import numpy as np

_ROLES = {
    "request": "request.json",
    "fields_and_ports": "arrays.npz",
    "native_regional_material": "material.npz",
}
_INCIDENT = {"side": "upper", "polarization": "TE", "harmonic": 0, "order": [0, 0]}
_CHANNELS = {(side, pol) for side in ("upper", "lower") for pol in ("TE", "TM")}


def _exact(value):
    """PTC's exact-key encoding, restricted to JSON request values."""
    if type(value) is int:
        return {"int": str(value)}
    if type(value) is float:
        if not math.isfinite(value):
            raise ValueError("Nonfinite request number")
        return {"float": value.hex()}
    if isinstance(value, list):
        return [_exact(item) for item in value]
    if isinstance(value, dict):
        return {key: _exact(item) for key, item in value.items()}
    return value


def _request_key(request):
    payload = {"domain": "agent-native-periodic-request-v1", "payload": request}
    raw = json.dumps(_exact(payload), sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _load(archive_dir):
    record = json.loads((archive_dir / "result.json").read_bytes())
    if (record["capability"], record["status"], record["operation"], record["schema_version"]) != (
        "native_periodic_source_v1", "completed_with_limits", "periodic_source", 1
    ):
        raise ValueError("Expected a completed native periodic-source v1 archive")
    members = {}
    for member in record["artifacts"]:
        role = member["role"]
        if role not in _ROLES or member["path"] != _ROLES[role] or role in members:
            raise ValueError("Unexpected or duplicate archive member")
        content = (archive_dir / _ROLES[role]).read_bytes()
        if hashlib.sha256(content).hexdigest() != member["sha256"]:
            raise ValueError(f"Archive digest mismatch: {_ROLES[role]}")
        members[role] = content
    if members.keys() != _ROLES.keys():
        raise ValueError("Missing archive member")
    request = json.loads(members["request"])
    if _request_key(request) != record["request_id"]:
        raise ValueError("Archived request identity mismatch")
    if (request["model"]["physics"] != "periodic_lossless_nondispersive"
            or request["numerics"]["spatial_order"] != 0 or request["model"]["layer"]["shapes"]):
        raise ValueError("Only a uniform lossless nondispersive slab at diffraction order (0, 0) is supported")
    with np.load(io.BytesIO(members["fields_and_ports"]), allow_pickle=False) as arrays:
        metadata = json.loads(str(arrays["__artifact_metadata_json__"]))
        if any(metadata[key] != record[key] for key in ("request_id", "physical_model_id", "representation_id")):
            raise ValueError("Port array identity mismatch")
        return record["summary"], request, arrays["harmonics"], arrays["physical_frequencies"], arrays["outgoing"]


def _port_powers(summary, request, harmonics, frequencies, outgoing):
    inputs = summary["inputs"]
    if inputs != request["inputs"] or inputs.count(_INCIDENT) != 1:
        raise ValueError("Expected one upper TE carrier input")
    index = inputs.index(_INCIDENT)
    incident_power = float(summary["input_power"][index])
    if not math.isfinite(incident_power) or incident_power <= 0:
        raise ValueError("Invalid incident power")
    order = request["numerics"]["harmonic_order"]
    if type(order) is not int or not 0 <= order <= 16:
        raise ValueError("Invalid harmonic order")
    if (harmonics.dtype.kind not in "iu" or harmonics.tolist() != list(range(-order, order + 1))
            or frequencies.shape != harmonics.shape or outgoing.dtype.kind not in "fc"
            or outgoing.shape != (len(summary["outputs"]), len(inputs)) or not np.isfinite(outgoing).all()):
        raise ValueError("Invalid port matrix or harmonic coverage")
    rows = {}
    carrier, pump = request["frequency"], request["drive"]["omega"]
    for h, frequency in zip(harmonics.tolist(), frequencies.tolist()):
        if not (frequency > 0 and math.isclose(frequency, carrier + h * pump, rel_tol=0, abs_tol=1e-12)):
            raise ValueError("Invalid harmonic frequency")
        rows[h] = {}
    for port, amplitude in zip(summary["outputs"], outgoing[:, index]):
        h = port["harmonic"]
        channel = port["side"], port["polarization"]
        if (type(h) is not int or h not in rows or port["order"] != [0, 0] or channel not in _CHANNELS
                or channel in rows[h] or not math.isclose(port["frequency"], carrier + h * pump, rel_tol=0, abs_tol=1e-12)):
            raise ValueError("Duplicate or invalid output port")
        power = float(abs(amplitude)) ** 2 / incident_power
        if not math.isfinite(power):
            raise ValueError("Nonfinite port power")
        rows[h][channel] = power
    if any(row.keys() != _CHANNELS for row in rows.values()):
        raise ValueError("Missing output channel")
    total = sum(sum(row.values()) for row in rows.values())
    if not math.isclose(total, float(summary["output_power"][index]) / incident_power, rel_tol=1e-9, abs_tol=1e-11):
        raise ValueError("Port powers disagree with producer's archived total")
    return rows


def analyze(archive_dir: Path, harmonic: int, polarization: str = "all") -> dict:
    """Derive selected outgoing powers (fractions of incident power) from saved complex amplitudes."""
    if type(harmonic) is not int or polarization not in ("all", "TE", "TM"):
        raise ValueError("Expected an integer harmonic and outgoing polarization all, TE or TM")
    try:
        rows = _port_powers(*_load(Path(archive_dir)))
    except (KeyError, IndexError, TypeError, OverflowError, BadZipFile, EOFError) as exc:
        raise ValueError(f"Malformed Floquet archive: {exc}") from exc
    if harmonic not in rows:
        raise ValueError(f"Harmonic {harmonic} is absent")
    row = rows[harmonic]
    pols = ("TE", "TM") if polarization == "all" else (polarization,)
    upper = sum(row["upper", pol] for pol in pols)
    lower = sum(row["lower", pol] for pol in pols)
    return {
        "harmonic": harmonic, "polarization": polarization, "upper": upper, "lower": lower,
        "directionality": (upper - lower) / (upper + lower) if upper + lower else None,
        "unit": "fraction of incident power", "directionality_unit": "1",
        "normalization": "Sum of |outgoing amplitude|^2 / incident power over the selected output polarizations.",
        "scope": "Archived finite positive-frequency uniform lossless nondispersive slab, diffraction order (0,0), upper TE carrier input.",
    }
