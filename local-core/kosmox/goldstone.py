"""Bounded real-coordinate nine-mode Maxwell--Kerr methods at q=0.

Input conventions follow NonlinearElectricMass and the Zhen standing-mode archive:
d=M(t)e+T[e,e,e], d'=Wb, b'=-We-2Db. The orbit and its linearization
advance together over two drive periods. Only local NumPy is required.
"""
from pathlib import Path
import math
import numpy as np
from . import core, work_state

SPECTRUM = "floquet.goldstone.q0"
SYMMETRY = "floquet.goldstone.symmetry"
REPRESENTATION = "floquet.standing-maxwell-kerr@1"


def catalog():
    implementation = core.digest(Path(__file__))
    descriptions = {
        SPECTRUM: "Reintegrate a supplied nine-mode stripe and variational equation over 2T at q=0; compare two time grids and the near-unit invariant subspace.",
        SYMMETRY: "Test axial translation equivariance of the supplied projected mass, damping, frequencies and cubic constitutive tensor at q=0.",
    }
    releases = []
    for name, description in descriptions.items():
        manifest = {"operation_id":name, "capability_id":name, "contract_version":"1",
                    "input_representation":REPRESENTATION, "description":description,
                    "implementation":{"id":"kosmox.goldstone","sha256":implementation},
                    "numpy_version":np.__version__, "resource":"local-cpu", "output_check":"goldstone-output/1"}
        releases.append({**manifest,"release_id":work_state._hash(manifest)})
    return releases


def _array(data, name, shape):
    a = np.asarray(data[name], dtype=float)
    if a.shape != shape or not np.isfinite(a).all():
        raise ValueError(f"Invalid finite shape for {name}")
    return a


def solve(method, data):
    if data.get("schema") != REPRESENTATION:
        raise ValueError("Unsupported projected model")
    n = 9
    w = _array(data, "omega", (n,))
    damping, uniform, odd, gen = [_array(data,k,(n,n)) for k in ("damping","uniform","odd","generator")]
    t4 = _array(data,"kerr",(n,n,n,n))
    initial = _array(data,"state",(2*n,))
    frequency, eta, ratio, phase = [_array(data,k,()).item() for k in ("frequency","eta","ratio","phase")]
    if frequency <= 0 or np.min(w) <= 0 or not np.allclose(gen.T, -gen, rtol=0, atol=1e-10):
        raise ValueError("Invalid standing-mode model or axial translation generator")
    gg = np.kron(np.eye(2),gen)
    tangent = gg @ initial
    norm = np.linalg.norm(tangent)
    if norm <= 1e-14 * max(np.linalg.norm(initial), np.finfo(float).tiny):
        raise ValueError("The initial state has no resolved axial translation tangent")
    unit = tangent / norm
    if method == SYMMETRY:
        defects = {}
        for label, mat in (("frequency", np.diag(w)), ("damping",damping),("uniform",uniform),("odd",odd)):
            defects[label] = float(np.linalg.norm(gen@mat-mat@gen)/max(np.linalg.norm(mat),np.finfo(float).tiny))
        # G P(e)=DP(e) G e, evaluated coefficient by coefficient.
        residual = np.einsum("ia,ajkl->ijkl",gen,t4)
        residual -= np.einsum("iakl,aj->ijkl",t4,gen)
        residual -= np.einsum("ijal,ak->ijkl",t4,gen)
        residual -= np.einsum("ijka,al->ijkl",t4,gen)
        defects["kerr"] = float(np.linalg.norm(residual)/max(np.linalg.norm(t4),np.finfo(float).tiny))
        return {"method":method,"relative_defects":defects,"threshold":1e-9,
                "passed":max(defects.values())<1e-9,"scope":"Numerical coefficient identity on the supplied nine-mode q=0 projection; no exact symbolic or finite-q proof."}
    if method != SPECTRUM:
        raise ValueError("Unknown frozen method")
    identity = np.eye(n)
    W = np.diag(w)
    T = t4.reshape(n*n,n*n)
    def derivative(clock, aug):
        x, variational = aug[:,0], aug[:,1:]
        mass = identity+eta*(math.cos(clock*2*math.pi*frequency)*uniform+
                             ratio*math.cos(clock*2*math.pi*frequency-phase)*odd)
        d,b = np.split(x,2)
        e = np.linalg.solve(mass,d)
        for _ in range(20):
            k = (T @ np.outer(e,e).ravel()).reshape(n,n)
            H = mass + 3*k
            r = (mass+k)@e-d
            if np.linalg.norm(r,np.inf) <= 2e-13*max(np.linalg.norm(d,np.inf),np.finfo(float).tiny):
                break
            e -= np.linalg.solve(H,r)
        else:
            raise ValueError("Constitutive inversion did not converge")
        np.linalg.cholesky(H)
        jac = np.block([[np.zeros_like(W), W],[-np.linalg.solve(H.T,W).T, -2*damping]])
        return np.column_stack((np.r_[w*b,-w*e-2*damping@b], jac@variational))

    runs = []
    for points in (512,1024):
        dt = 2/frequency/points
        aug = np.column_stack((initial,np.eye(2*n)))
        for j in range(points):
            t = j*dt
            k1 = derivative(t,aug)
            k2 = derivative(t+dt/2,aug+dt/2*k1)
            k3 = derivative(t+dt/2,aug+dt/2*k2)
            k4 = derivative(t+dt,aug+dt*k3)
            aug += dt/6*(k1+2*k2+2*k3+k4)
        matrix = aug[:,1:]
        values = np.linalg.eigvals(matrix)
        radius = 1e-5
        inside = np.abs(values-1)<radius
        # A contour projector keeps a nearly defective pair together.
        contour = 1+radius*np.exp(2j*np.pi*(np.arange(24)+.5)/24)
        projected = sum((z-1)*np.linalg.solve(z*np.eye(2*n)-matrix,unit) for z in contour)/len(contour)
        runs.append({"steps":points,"closure":float(np.linalg.norm(aug[:,0]-initial)/np.linalg.norm(initial)),
                     "tangent_return":float(np.linalg.norm(matrix@unit-unit)),
                     "projection_residual":float(np.linalg.norm(projected-unit)),
                     "dimension":int(inside.sum()),"selection_radius":radius,
                     "spectrum":[[float(z.real),float(z.imag)] for z in values[np.argsort(abs(values-1))]]})
    return {"method":method, "grids":runs, "passed":all(
        r["dimension"]==2 and max(r["closure"],r["tangent_return"],r["projection_residual"])<1e-6 for r in runs),
        "threshold":1e-6, "scope":"Two RK4 grid refinements on the supplied q=0 nine-mode stripe over 2T; finite-q and exact zero exponent are not evaluated."}
