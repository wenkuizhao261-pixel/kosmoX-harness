"""Freeze the projected standing-mode coefficients and original hashes for a Work."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np


def prepare(root):
    base = root / "sptc_toolbox/results/zhen_open_sptc"
    names = [base/"zhen_ep_goldstone_20261120/nonlinear/core/projection.npz",
             base/"zhen_ep_goldstone_exceptional_20261120/q0/core_actual_fold.npz",
             base/"zhen_ep_goldstone_exceptional_20261120/reflection_break/stationary_jordan.npz",
             base/"zhen_ep_goldstone_exceptional_20261120/reflection_break/stationary_jordan.json"]
    with np.load(names[0], allow_pickle=False) as p, np.load(names[1], allow_pickle=False) as fold, np.load(names[2], allow_pickle=False) as seed:
        u,gg = fold["standing_columns"],fold["generator"]
        standing = lambda a: (u.conj().T@a@u).real
        tensor = np.einsum("ai,bj,abcd,ck,dl->ijkl",u.conj(),u.conj(),p["K"],u,u,optimize=True)
        if np.max(abs(tensor.imag))>1e-10*max(1,np.max(abs(tensor.real))):
            raise ValueError("Invalid standing chart")
        model = {k:v.tolist() for k,v in dict(omega=np.diag(standing(np.diag(p["W"]))),damping=standing(p["D"]),
            uniform=standing(p["P"]),odd=standing(seed["projection"]),state=seed["state"],generator=gg[:9,:9],kerr=tensor.real).items()}
    ctrl=json.loads(names[3].read_bytes())
    model.update(schema="floquet.standing-maxwell-kerr@1",frequency=ctrl["F"],eta=ctrl["eta"],ratio=ctrl["odd_to_uniform_peak"],phase=ctrl["pump_phase"],
                 sources=[{"file":str(x.relative_to(root)),"sha256":hashlib.sha256(x.read_bytes()).hexdigest()} for x in names])
    return model


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive",type=Path);parser.add_argument("destination",type=Path)
    args=parser.parse_args()
    args.destination.parent.mkdir(parents=True,exist_ok=True)
    with args.destination.open("x", encoding="utf-8") as out:
        json.dump(prepare(args.archive),out,separators=(",",":"),allow_nan=False)
