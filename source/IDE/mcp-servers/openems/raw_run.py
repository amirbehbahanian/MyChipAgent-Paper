"""The expert tier of the openEMS server (phase 4′′′d): the person's own openEMS
Python script, run unchanged on the IDE's Python in the run's folder:

    python.exe raw_run.py <run_dir> <script.py> <budget.json>

What is arranged around the script, and nothing inside it:
  - the temporary folder is redirected into the run folder before `tempfile`
    is imported, so a script that builds its path from `tempfile.gettempdir()`
    (as the solver's own tutorials do) lands its files here;
  - the plotting backend has no window and `plt.show()` saves every figure
    as a PNG instead of blocking;
  - the solver's own viewer (AppCSXCAD) is not launched; a call to it is
    logged and skipped;
  - `openEMS.Run` is wrapped: the solver's own setup runs first to count the
    cells and the time step, the estimate is printed, and a run over the
    budget is refused before it starts (exit 3), exactly as the structured run
    does;
  - after the script returns, what it left behind is read back by the solver's
    own readers: every port object (S-parameters against the first driven
    port, the impedance), every far-field result, every HDF5 dump, the probe
    files, the figures, and the plain numbers and small arrays in the script's
    namespace. Nothing is interpreted.

Sentinels: RAW_RUN_STAGE, RAW_RUN_ESTIMATE, RAW_RUN_REFUSED (exit 3), RAW_RUN_OK, RAW_RUN_ERROR.
"""

import hashlib
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

RUN_DIR = Path(sys.argv[1]).resolve()
SCRIPT = Path(sys.argv[2]).resolve()
BUDGET = json.load(open(sys.argv[3], "r", encoding="utf-8")) if len(sys.argv) > 3 and os.path.exists(sys.argv[3]) else {}
RAW_DIR = RUN_DIR / "raw"
TMP_DIR = RAW_DIR / "tmp"
RAW_DIR.mkdir(parents=True, exist_ok=True)
TMP_DIR.mkdir(parents=True, exist_ok=True)
for k in ("TMPDIR", "TEMP", "TMP"):
    os.environ[k] = str(TMP_DIR)
os.environ.setdefault("MPLBACKEND", "Agg")

from run_ems import Tee, add_dll_dir, thin  # noqa: E402

add_dll_dir()
import tempfile  # noqa: E402

tempfile.tempdir = str(TMP_DIR)


def say(kind, payload=""):
    sys.stdout.write("RAW_RUN_%s %s\n" % (kind, payload if isinstance(payload, str) else json.dumps(payload)))
    sys.stdout.flush()


# ---------------------------------------------------------------- the arrangements around the script

FIGURES = []


def install_shims():
    import matplotlib

    matplotlib.use("Agg", force=True)
    import matplotlib.pyplot as plt

    def save_all(*a, **k):
        for num in plt.get_fignums():
            fig = plt.figure(num)
            name = fig.get_label() or ("figure_%d" % num)
            fn = RAW_DIR / ("%s.png" % "".join(c if c.isalnum() or c in "-_" else "_" for c in name))
            try:
                fig.savefig(fn, dpi=110)
                FIGURES.append(str(fn))
            except Exception as exc:
                say("STAGE", "figure %s could not be saved: %s" % (name, exc))

    plt.show = save_all
    try:
        import pylab

        pylab.show = save_all
    except Exception:
        pass
    import CSXCAD

    CSXCAD.AppCSXCAD_BIN = "rem"  # a Windows no-op; the viewer is never launched
    real_system = os.system

    def guarded_system(cmd):
        if "AppCSXCAD" in str(cmd) or str(cmd).startswith("rem"):
            say("STAGE", "viewer call skipped: %s" % str(cmd)[:120])
            return 0
        return real_system(cmd)

    os.system = guarded_system
    # The budget guard on the solver's Run. The solver class is a compiled extension type whose methods cannot be
    # replaced, so the package's `openEMS` name is rebound to a thin subclass; a script's `from openEMS import openEMS`
    # or `openEMS.openEMS(...)` then gets the guarded class and everything else is the solver's own.
    import openEMS as _pkg

    Solver = _pkg.openEMS
    real_run = Solver.Run

    def guarded_run(self, sim_path, *a, **kw):
        if kw.get("setup_only"):
            return real_run(self, sim_path, *a, **kw)
        say("STAGE", "estimate")
        from openEMS import automesh

        grid = self.GetCSX().GetGrid()
        lines = [grid.GetLines(n) for n in range(3)]
        cells = 1
        for l in lines:
            cells *= max(1, len(l) - 1)
        try:
            dt = float(automesh.mesh_estimate_cfl_timestep(grid))
        except Exception:
            dt = None
        max_steps = int(BUDGET.get("max_steps_assumed", 30000))
        speed = float(BUDGET.get("mcells_per_s", 15.0))
        seconds = cells * max_steps / (speed * 1e6)
        est = {"cells": int(cells), "lines": [len(l) for l in lines], "dt_s": dt, "max_steps_assumed": max_steps, "seconds_worst": round(seconds, 1), "mcells_per_s_assumed": speed, "budget_s": float(BUDGET.get("budget_s", 900)), "cell_cap": float(BUDGET.get("cell_cap", 4e6)), "note": "the script's own step limit is not readable from the solver object, so the worst case assumes max_steps_assumed"}
        say("ESTIMATE", est)
        if cells > est["cell_cap"] or seconds > est["budget_s"]:
            say("REFUSED", {"reason": "cells" if cells > est["cell_cap"] else "time", **est})
            sys.exit(3)
        say("STAGE", "solve")
        kw.setdefault("verbose", 1)
        with Tee(str(RUN_DIR / "solver.log")):
            return real_run(self, sim_path, *a, **kw)

    class GuardedOpenEMS(Solver):
        """The solver, with its Run guarded by the time budget; nothing else differs."""

        def Run(self, sim_path, *a, **kw):
            return guarded_run(self, sim_path, *a, **kw)

    GuardedOpenEMS.__name__ = "openEMS"
    _pkg.openEMS = GuardedOpenEMS


# ---------------------------------------------------------------- the readback


def jsonable(v, depth=0):
    import numpy as np

    if isinstance(v, (bool, int, float, str)) or v is None:
        return v if not isinstance(v, float) or np.isfinite(v) else None
    if isinstance(v, complex):
        return {"re": v.real, "im": v.imag}
    if isinstance(v, np.generic):
        return jsonable(v.item(), depth)
    if isinstance(v, np.ndarray):
        if v.size > 1_000_000 or v.ndim > 2:
            return {"shape": list(v.shape), "dtype": str(v.dtype)}
        if np.iscomplexobj(v):
            mag = np.abs(v)
            return {"shape": list(v.shape), "abs_thinned": thin(mag.ravel()), "max": float(np.nanmax(mag)) if mag.size else None}
        flat = v.astype(float).ravel()
        if not flat.size:
            return {"shape": list(v.shape)}
        return {"shape": list(v.shape), "thinned": thin(flat), "min": float(np.nanmin(flat)), "max": float(np.nanmax(flat)), "argmin": int(np.nanargmin(flat)), "argmax": int(np.nanargmax(flat))}
    if isinstance(v, (list, tuple)) and depth < 2 and len(v) <= 64:
        return [jsonable(x, depth + 1) for x in v]
    if isinstance(v, dict) and depth < 2 and len(v) <= 64:
        return {str(k): jsonable(x, depth + 1) for k, x in v.items()}
    return None


def read_back(ns):
    """What the script left: port objects, far-field results, dumps, probes, figures, plain values."""
    import numpy as np

    from openEMS import nf2ff as _nf
    from openEMS import ports as _ports

    out = {"ports": {}, "far_field": [], "namespace": {}, "s": {}, "z": {}, "key": {}, "files": {}, "notes": []}
    port_objs = []
    nf_results = []
    for name, v in ns.items():
        if name.startswith("_"):
            continue
        if isinstance(v, _ports.Port):
            port_objs.append((name, v))
        elif isinstance(v, (list, tuple)) and v and all(isinstance(x, _ports.Port) for x in v):
            port_objs.extend(("%s[%d]" % (name, i), x) for i, x in enumerate(v))
        elif isinstance(v, _nf.nf2ff_results):
            nf_results.append((name, v))
        elif type(v).__module__ in ("builtins", "numpy") or isinstance(v, (np.ndarray, int, float, complex, str, list, tuple, dict)):
            j = jsonable(v)
            if j is not None and not callable(v):
                out["namespace"][name] = j
    # Ports: whatever CalcPort left on them (the script's own frequency vector); S against the first driven port.
    driven = None
    for name, p in port_objs:
        rec = {"number": int(getattr(p, "number", -1)), "excite": bool(getattr(p, "excite", 0)), "kind": type(p).__name__}
        if hasattr(p, "uf_inc"):
            rec["calc_port"] = True
            zr = getattr(p, "Z_ref", None)
            rec["z_ref"] = jsonable(np.asarray(zr)) if zr is not None else None
            if driven is None and rec["excite"]:
                driven = (name, p)
        out["ports"][name] = rec
    if driven is not None:
        dn, dp = driven
        uf_inc = np.asarray(dp.uf_inc)
        for name, p in port_objs:
            if not hasattr(p, "uf_ref"):
                continue
            with np.errstate(divide="ignore", invalid="ignore"):
                s = np.asarray(p.uf_ref) / uf_inc
                mag = 20 * np.log10(np.abs(s) + 1e-300)
            key = "S%d%d" % (int(getattr(p, "number", 0)), int(getattr(dp, "number", 0)))
            out["s"][key] = {"from_port": int(getattr(dp, "number", 0)), "to_port": int(getattr(p, "number", 0)), "mag_dB": thin(mag), "phase_deg": thin(np.degrees(np.angle(s)))}
            out["key"][key] = {"min_dB": float(np.nanmin(mag)), "max_dB": float(np.nanmax(mag)), "at_start_dB": float(mag[0]), "at_stop_dB": float(mag[-1])}
        with np.errstate(divide="ignore", invalid="ignore"):
            zin = np.asarray(dp.uf_tot) / np.asarray(dp.if_tot)
        zk = "Z%d" % int(getattr(dp, "number", 0))
        out["z"][zk] = {"port": int(getattr(dp, "number", 0)), "abs_ohm": thin(np.abs(zin)), "arg_deg": thin(np.degrees(np.angle(zin)))}
        out["key"][zk] = {"median_ohm": float(np.nanmedian(np.abs(zin))), "min_ohm": float(np.nanmin(np.abs(zin))), "max_ohm": float(np.nanmax(np.abs(zin)))}
    for name, r in nf_results:
        try:
            out["far_field"].append({"name": name, "frequencies_Hz": [float(v) for v in np.atleast_1d(r.freq)], "Dmax": [float(v) for v in np.atleast_1d(r.Dmax)], "Dmax_dBi": [float(10 * np.log10(v)) if v > 0 else None for v in np.atleast_1d(r.Dmax)], "Prad_W": [float(v) for v in np.atleast_1d(r.Prad)], "theta_deg": [float(v) for v in np.atleast_1d(r.theta)], "phi_deg": [float(v) for v in np.atleast_1d(r.phi)], "file": getattr(r, "fn", None)})
        except Exception as exc:
            out["notes"].append("far-field result %s could not be read: %s" % (name, exc))
    for p in sorted(RAW_DIR.rglob("*")):
        if p.is_file() and p.suffix.lower() in (".h5", ".csv", ".vtr", ".vtk", ".png", ".xml", ".txt", ".log", ".dat") or (p.is_file() and p.name.startswith(("port_", "et", "ht"))):
            rel = str(p.relative_to(RUN_DIR)).replace("\\", "/")
            out["files"][rel] = str(p)
    return out


# ---------------------------------------------------------------- main


def main():
    import runpy

    t0 = time.time()
    text = SCRIPT.read_text(encoding="utf-8", errors="replace")
    sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
    install_shims()
    os.chdir(RAW_DIR)
    say("STAGE", "script")
    ns = runpy.run_path(str(SCRIPT), run_name="__main__")
    say("STAGE", "readback")
    out = read_back(ns)
    out["script"] = {"file": str(SCRIPT), "sha256": sha, "lines": text.count("\n") + 1}
    out["figures"] = FIGURES
    log_path = RUN_DIR / "solver.log"
    log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
    import results

    parsed = results.parse_solver_log(log)
    out["convergence"] = parsed["convergence"] if log else {"settled": True, "note": "the script ran no solve in this process (or the solver's log was not captured)"}
    out["solver"] = parsed["solver"]
    out["timings_s"] = {"total": round(time.time() - t0, 1)}
    json.dump(results.clean(out) if hasattr(results, "clean") else out, open(RUN_DIR / "field_result.json", "w", encoding="utf-8"), default=lambda o: None)
    say("OK", {"result": "field_result.json", "figures": len(FIGURES), "ports": list(out["ports"]), "far_field": len(out["far_field"]), "solver": out["solver"]})


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        import traceback

        sys.stdout.write("RAW_RUN_ERROR %s: %s\n" % (type(exc).__name__, exc))
        sys.stdout.write(traceback.format_exc())
        sys.exit(1)
