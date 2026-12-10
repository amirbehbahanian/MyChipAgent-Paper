"""A general openEMS field run (phase 4′′′), run by the IDE's openEMS server on
the IDE's own Python:

    python.exe field_run.py <run_dir> [--estimate-only]

`<run_dir>/field_spec.json` is the whole job as field.mjs wrote it: the bodies
with their materials, the ports (every kind openEMS has), a plane wave, the six
walls, the pulse, the mesh settings, the probes, the field dumps, the far-field
box, the absorption readout, the solver's settings and the time budget. This
script builds the structure, builds the mesh, runs the solver's own setup to
count the cells and the time step, states the estimate, refuses when it is over
the budget, solves once per driven port, and hands the result files to
results.py, which writes `field_result.json` and the inputs of the field model.

Every number is the solver's: ports through its own port classes, the far
field through its near-to-far-field transform, the absorption rate through its
own calculator. Nothing is computed in their place.

Sentinels on stdout, one per line, for the server:
  FIELD_RUN_STAGE <stage>
  FIELD_RUN_ESTIMATE <json>
  FIELD_RUN_REFUSED <json>      (exit 3)
  FIELD_RUN_OK <json>           (exit 0)
  FIELD_RUN_ERROR <stage>: <msg> (exit 1)

Environment: PALLAS_OPENEMS_DIR (the DLLs), MPLBACKEND=Agg.
"""

import json
import math
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from run_ems import Tee, add_dll_dir  # noqa: E402

AXES = "xyz"


def stage(name):
    sys.stdout.write("FIELD_RUN_STAGE %s\n" % name)
    sys.stdout.flush()


def axis_index(a):
    if isinstance(a, int):
        return a
    return AXES.index(str(a).lower())


# ---------------------------------------------------------------- the build


class Build:
    """One structure, one mesh, one solver object; built fresh for the estimate and for each solve."""

    def __init__(self, spec, excited, notes):
        import numpy as np
        from CSXCAD import ContinuousStructure
        from openEMS import openEMS
        from openEMS.physical_constants import C0

        import geometry

        self.spec = spec
        self.notes = notes
        self.np = np
        self.C0 = C0
        sol = spec.get("solver", {})
        kw = {"NrTS": int(sol.get("max_steps", 30000)), "EndCriteria": float(sol.get("end_criteria", 1e-4))}
        if sol.get("oversampling"):
            kw["OverSampling"] = int(sol["oversampling"])
        if sol.get("timestep_factor"):
            kw["TimeStepFactor"] = float(sol["timestep_factor"])
        if sol.get("cell_constant_material") or spec.get("sar"):
            kw["CellConstantMaterial"] = True
        if sol.get("max_time"):
            kw["MaxTime"] = float(sol["max_time"])
        if sol.get("timestep_method"):
            kw["TimeStepMethod"] = int(sol["timestep_method"])
        if sol.get("timestep_s"):
            kw["TimeStep"] = float(sol["timestep_s"])
        if sol.get("coordinate_system") in ("cylindrical", 1):
            kw["CoordSystem"] = 1
            if sol.get("multigrid"):
                kw["MultiGrid"] = [float(v) for v in sol["multigrid"]]
        self.fdtd = openEMS(**kw)
        p = spec["pulse"]
        kind = p.get("type", "gauss")
        if kind == "gauss":
            self.fdtd.SetGaussExcite(float(p["f0_Hz"]), float(p["fc_Hz"]))
        elif kind == "sinus":
            self.fdtd.SetSinusExcite(float(p["f0_Hz"]))
        elif kind == "dirac":
            self.fdtd.SetDiracExcite(float(p["f_max_Hz"]))
        elif kind == "step":
            self.fdtd.SetStepExcite(float(p["f_max_Hz"]))
        elif kind == "custom":
            self.fdtd.SetCustomExcite(str(p["expr"]), float(p["f0_Hz"]), float(p["f_max_Hz"]))
        else:
            raise ValueError("unknown pulse type %r" % kind)
        self.fdtd.SetBoundaryCond(list(spec["walls"]))
        self.csx = ContinuousStructure()
        self.fdtd.SetCSX(self.csx)
        self.grid = self.csx.GetGrid()
        self.grid.SetDeltaUnit(1e-3)
        # The background material's constants, through the structure's own setters (vacuum unless given).
        bg = spec.get("background") or {}
        if bg:
            bm = self.csx.GetBackgroundMaterial()
            for key, setter in (("epsilon", bm.SetEpsilon), ("mue", bm.SetMue), ("kappa", bm.SetKappa), ("sigma", bm.SetSigma)):
                if bg.get(key) is not None:
                    setter(float(bg[key]))
        self.props = geometry.add_materials(self.csx, spec, notes)
        self.prims = geometry.add_bodies(self.csx, spec, self.props, notes)
        self.ports = []
        self.port_objs = {}
        self.excited = excited
        self.lumped = []
        self.nf2ff = None
        # The mesh in two passes around the parts: the structure's own lines and a fine pass first (the
        # line, coax and waveguide ports snap their planes to existing lines, so those must be there
        # before the ports are made), then the parts, then the box and the coarse pass over the air.
        self.mesh_setup()
        self.seed_lines()
        self.add_lumped()
        self.add_ports()
        self.add_plane_wave()
        self.finish_mesh()
        self.add_probes()
        self.add_dumps()
        if spec.get("nf2ff"):
            self.nf2ff = self.fdtd.CreateNF2FFBox()
        self.api_calls()

    def api_calls(self):
        """Anything else the software's own API can set: {on, method, args, kwargs} called verbatim on the solver, the structure, its grid, the background material or the far-field box, in order, last."""
        objs = {"fdtd": self.fdtd, "csx": self.csx, "grid": self.grid, "nf2ff": self.nf2ff, "background": self.csx.GetBackgroundMaterial()}
        for c in self.spec.get("api_calls") or []:
            on = str(c.get("on", "fdtd"))
            target = objs.get(on)
            if target is None:
                raise ValueError("api_calls: on must be fdtd, csx, grid, background or nf2ff (nf2ff only when a far-field box exists)")
            name = str(c["method"])
            if name.startswith("_") or not hasattr(target, name):
                raise ValueError("api_calls: %s has no method %s" % (on, name))
            args = c.get("args") or []
            kwargs = c.get("kwargs") or {}
            getattr(target, name)(*args, **kwargs)
            self.notes.append("api call applied: %s.%s(%s)" % (on, name, ", ".join([repr(a) for a in args] + ["%s=%r" % kv for kv in kwargs.items()])))

    # ---- parts

    def add_lumped(self):
        for le in self.spec.get("lumped") or []:
            kw = {"ny": axis_index(le.get("ny", "z")), "caps": bool(le.get("caps", True))}
            for k in ("R", "L", "C"):
                if le.get(k) is not None:
                    kw[k] = float(le[k])
            if le.get("series"):
                kw["LEtype"] = 1
            p = self.csx.AddLumpedElement(le["name"], **kw)
            p.AddBox(le["start"], le["stop"], priority=int(le.get("priority", 50)))
            self.lumped.append(le["name"])

    def add_ports(self):
        f = self.fdtd
        for p in self.spec["ports"]:
            nr = int(p["nr"])
            exc = 1 if nr in self.excited else 0
            kind = p["kind"]
            pr = int(p.get("priority", 5))
            start, stop = p["start"], p["stop"]
            if kind == "lumped":
                port = f.AddLumpedPort(nr, float(p.get("R", 50)), start, stop, axis_index(p["p_dir"]), excite=exc, priority=pr, edges2grid="xyz")
            elif kind == "curve":
                port = f.AddCurvePort(nr, float(p.get("R", 50)), start, stop, excite=exc, priority=pr)
            elif kind == "msl":
                port = f.AddMSLPort(nr, self.props[p["metal"]], start, stop, axis_index(p["prop_dir"]), axis_index(p["exc_dir"]), excite=exc, priority=pr, **self._shift_kw(p))
            elif kind == "stripline":
                port = f.AddStripLinePort(nr, self.props[p["metal"]], start, stop, axis_index(p["prop_dir"]), axis_index(p["exc_dir"]), float(p["height_mm"]), excite=exc, priority=pr, **self._shift_kw(p))
            elif kind == "cpw":
                port = f.AddCPWPort(nr, self.props[p["metal"]], start, stop, axis_index(p["prop_dir"]), axis_index(p["exc_dir"]), float(p["gap_width_mm"]), excite=exc, priority=pr, **self._shift_kw(p))
            elif kind == "rect_wg":
                # a and b in metres, as the waveguide tutorial passes a*unit.
                port = f.AddRectWaveGuidePort(nr, start, stop, axis_index(p["p_dir"]), float(p["a_mm"]) * 1e-3, float(p["b_mm"]) * 1e-3, str(p.get("mode", "TE10")), excite=exc, priority=pr)
            elif kind == "circ_wg":
                port = f.AddCircWaveGuidePort(nr, start, stop, axis_index(p["p_dir"]), float(p["radius_mm"]) * 1e-3, str(p.get("mode", "TE11")), pol_ang=float(p.get("pol_ang_deg", 0.0)), excite=exc, priority=pr)
            elif kind == "coax":
                mat = self.props.get(p["dielectric"]) if p.get("dielectric") else None
                port = f.AddCoaxialPort(nr, self.props[p["metal"]], mat, start, stop, axis_index(p["prop_dir"]), float(p["r_i_mm"]), float(p["r_o_mm"]), float(p["r_os_mm"]), excite=exc, priority=pr, **self._shift_kw(p))
            else:
                raise ValueError("port %d: unknown kind %r" % (nr, kind))
            self.ports.append(port)
            self.port_objs[nr] = port

    def _shift_kw(self, p):
        kw = {}
        if p.get("feed_shift_mm") is not None:
            kw["FeedShift"] = float(p["feed_shift_mm"])
        if p.get("meas_plane_shift_mm") is not None:
            kw["MeasPlaneShift"] = float(p["meas_plane_shift_mm"])
        return kw

    def add_plane_wave(self):
        pw = self.spec.get("plane_wave")
        if not pw:
            return
        exc = self.csx.AddExcitation("plane_wave", exc_type=10, exc_val=[float(v) for v in pw["E_dir"]])
        exc.SetPropagationDir([float(v) for v in pw["k_dir"]])
        exc.SetFrequency(float(pw["f0_Hz"]))
        box = pw["box"]
        exc.AddBox(box["start"], box["stop"])

    # ---- the mesh

    def mesh_setup(self):
        spec = self.spec
        m = spec["mesh"]
        f_stop = float(spec["frequency"]["stop_Hz"])
        N = float(m.get("cells_per_wavelength", 20))
        self.ratio = float(m.get("ratio", 1.4))
        res_air = self.C0 / f_stop / 1e-3 / N
        if m.get("max_res_mm"):
            res_air = min(res_air, float(m["max_res_mm"]))
        self.res_air = res_air
        mats = spec["materials"]

        def res_of(mid):
            mm = mats[mid]
            if mm.get("kind") in ("pec", "sheet"):
                return res_air
            n = math.sqrt(max(1.0, float(mm.get("epsilon", 1.0)) * float(mm.get("mue", 1.0))))
            return res_air / n

        self.body_res = {}
        res_fine = res_air
        for b in spec["bodies"]:
            rb = res_of(b["material"])
            if b.get("mesh_mm"):
                rb = min(rb, float(b["mesh_mm"]))
            self.body_res[b["name"]] = rb
            res_fine = min(res_fine, rb)
        self.res_fine = res_fine

    def seed_lines(self):
        """The structure's own lines: every body's bounds, the cells across dielectric slabs, the ports', probes' and planes' positions; then the fine pass."""
        np = self.np
        spec = self.spec
        g = self.grid
        mats = spec["materials"]
        for b in spec["bodies"]:
            bb = b.get("bbox")
            if not bb:
                continue
            for a in range(3):
                g.AddLine(a, float(bb[a]))
                g.AddLine(a, float(bb[a + 3]))
            kind = mats[b["material"]].get("kind")
            if kind not in ("pec", "sheet") and b.get("mesh_across", 0):
                ext = [float(bb[a + 3]) - float(bb[a]) for a in range(3)]
                a = int(np.argmin(ext))
                n_across = max(2, int(b["mesh_across"]))
                for v in np.linspace(float(bb[a]), float(bb[a + 3]), n_across + 1):
                    g.AddLine(a, float(v))
        for p in spec["ports"]:
            for a in range(3):
                g.AddLine(a, float(p["start"][a]))
                g.AddLine(a, float(p["stop"][a]))
        for le in spec.get("lumped") or []:
            for a in range(3):
                g.AddLine(a, float(le["start"][a]))
                g.AddLine(a, float(le["stop"][a]))
        for p in spec.get("probes") or []:
            for a in range(3):
                g.AddLine(a, float(p["start"][a]))
                g.AddLine(a, float(p["stop"][a]))
        for d in spec.get("dumps") or []:
            if d.get("plane"):
                g.AddLine(axis_index(d["plane"]["axis"]), float(d["plane"]["at_mm"]))
        pw = spec.get("plane_wave")
        if pw:
            for a in range(3):
                g.AddLine(a, float(pw["box"]["start"][a]))
                g.AddLine(a, float(pw["box"]["stop"][a]))
        for a in range(3):
            g.SmoothMeshLines(a, self.res_fine, self.ratio)

    def finish_mesh(self):
        """After the parts: the thirds rule at flat metal edges, the box, the expert's lines, the coarse pass over the air."""
        np = self.np
        spec = self.spec
        m = spec["mesh"]
        g = self.grid
        mats = spec["materials"]
        if m.get("metal_edge", True):
            seen = set()
            for b in spec["bodies"]:
                kind = mats[b["material"]].get("kind")
                sh = b["shape"]
                if kind not in ("pec", "sheet") or sh["kind"] != "box" or b.get("transform"):
                    continue
                prop = self.props[b["material"]]
                dirs = b.get("mesh_edges")
                if not dirs:
                    ext = [abs(float(sh["stop"][a]) - float(sh["start"][a])) for a in range(3)]
                    dirs = "".join(AXES[a] for a in range(3) if ext[a] > 0)
                if not dirs or (id(prop), dirs) in seen:
                    continue
                seen.add((id(prop), dirs))
                try:
                    self.fdtd.AddEdges2Grid(dirs=dirs, properties=prop, metal_edge_res=self.body_res[b["name"]] / 2)
                except Exception as exc:
                    self.notes.append("metal edge mesh skipped for %s: %s" % (b["name"], exc))
        box = spec["box"]
        for a in range(3):
            g.AddLine(a, float(box["start"][a]))
            g.AddLine(a, float(box["stop"][a]))
        lines = m.get("lines")
        if lines:
            for a in range(3):
                vals = lines.get(AXES[a])
                if vals:
                    for v in vals:
                        g.AddLine(a, float(v))
        for a in range(3):
            g.SmoothMeshLines(a, self.res_air, self.ratio)
        self.lines = [list(map(float, g.GetLines(a))) for a in range(3)]
        self.cells = int(np.prod([max(1, len(l) - 1) for l in self.lines]))

    # ---- readouts

    def add_probes(self):
        kinds = {"voltage": 0, "current": 1, "E": 2, "H": 3}
        for p in self.spec.get("probes") or []:
            kw = {"p_type": kinds[p.get("kind", "E")]}
            if p.get("norm_dir") is not None:
                kw["norm_dir"] = axis_index(p["norm_dir"])
            if p.get("frequency"):
                kw["frequency"] = [float(v) for v in p["frequency"]]
            if p.get("weight") is not None:
                kw["weight"] = float(p["weight"])
            pr = self.csx.AddProbe(p["name"], **kw)
            pr.AddBox(p["start"], p["stop"])

    def add_dumps(self):
        types = {"E": 10, "H": 11, "J": 12, "rotH": 13, "sar_local": 20, "sar_1g": 21, "sar_10g": 22, "sar_raw": 29}
        for d in self.spec.get("dumps") or []:
            fld = d.get("field", "E")
            kw = {"dump_type": types[fld], "file_type": 1, "dump_mode": 2 if fld.startswith("sar") else 1}
            freqs = d.get("frequency") or [float(self.spec["frequency"]["f0_Hz"])]
            kw["frequency"] = [float(v) for v in freqs]
            if d.get("sub_sampling"):
                kw["sub_sampling"] = [int(v) for v in d["sub_sampling"]]
            dump = self.csx.AddDump(d["name"], **kw)
            if d.get("plane"):
                pl = d["plane"]
                a = axis_index(pl["axis"])
                box = self.spec["box"]
                start = [float(v) for v in box["start"]]
                stop = [float(v) for v in box["stop"]]
                start[a] = stop[a] = float(pl["at_mm"])
                dump.AddBox(start, stop)
            else:
                dump.AddBox(d["box"]["start"], d["box"]["stop"])
        sar = self.spec.get("sar")
        if sar:
            dump = self.csx.AddDump("SAR_raw", dump_type=29, frequency=[float(sar["frequency"])], file_type=1, dump_mode=2)
            box = sar.get("box") or self.spec["box"]
            dump.AddBox(box["start"], box["stop"])

    # ---- running

    def setup_only(self, sim_dir):
        return self.fdtd.Run(sim_dir, cleanup=True, setup_only=True, verbose=0)

    def run(self, sim_dir, threads):
        kw = {"cleanup": True, "verbose": 1}
        if threads:
            kw["numThreads"] = int(threads)
        return self.fdtd.Run(sim_dir, **kw)


# ---------------------------------------------------------------- the estimate


def clean(obj):
    """NaN and infinities to null, so the JSON the server reads is valid (a waveguide port's impedance is undefined below cutoff)."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    return obj


def parse_setup(log):
    cells = None
    dt = None
    m = re.findall(r"FDTD simulation size:\s*(\d+)x(\d+)x(\d+)\s*-->\s*(\d+)\s*FDTD cells", log)
    if m:
        cells = int(m[-1][3])
    m = re.findall(r"FDTD timestep is:\s*([\d.eE+-]+)\s*s", log)
    if m:
        dt = float(m[-1])
    return cells, dt


def read_speed(spec):
    f = spec.get("budget", {}).get("speed_file")
    if f and os.path.exists(f):
        try:
            d = json.load(open(f, "r", encoding="utf-8"))
            if d.get("mcells_per_s", 0) > 0:
                return float(d["mcells_per_s"]), "measured on this machine (%s)" % d.get("when", "an earlier run")
        except Exception:
            pass
    return float(spec.get("budget", {}).get("assumed_mcells_per_s", 15.0)), "assumed, no run measured on this machine yet"


def write_speed(spec, mcells_per_s):
    f = spec.get("budget", {}).get("speed_file")
    if f and mcells_per_s and mcells_per_s > 0:
        try:
            Path(f).parent.mkdir(parents=True, exist_ok=True)
            json.dump({"mcells_per_s": float(mcells_per_s), "when": time.strftime("%Y-%m-%d %H:%M")}, open(f, "w", encoding="utf-8"))
        except Exception:
            pass


# ---------------------------------------------------------------- main


def preview_only(run_dir):
    """The geometry tool: the bodies tessellated for the preview and the wavelengths, no solver."""
    import geometry
    from openEMS.physical_constants import C0

    spec = json.load(open(run_dir / "geometry_spec.json", "r", encoding="utf-8"))
    pv = geometry.tessellate(spec)
    pv["fields"] = [{"id": "body", "label": "body", "unit": "", "values": [], "min": 0, "max": max(0, len(spec["bodies"]) - 1)}]
    json.dump(pv, open(run_dir / "preview_glb_input.json", "w", encoding="utf-8"))
    json.dump(geometry.wavelength_report(spec, C0), open(run_dir / "wavelengths.json", "w", encoding="utf-8"), indent=1)
    sys.stdout.write("FIELD_RUN_OK %s\n" % json.dumps({"preview_only": True, "nodes": len(pv["nodes"]), "tris": len(pv["tris"])}))


def main():
    run_dir = Path(sys.argv[1]).resolve()
    estimate_only = "--estimate-only" in sys.argv
    add_dll_dir()
    os.environ.setdefault("MPLBACKEND", "Agg")
    os.chdir(run_dir)
    if "--preview-only" in sys.argv:
        preview_only(run_dir)
        return
    spec = json.load(open(run_dir / "field_spec.json", "r", encoding="utf-8"))
    estimate_only = estimate_only or bool(spec.get("budget", {}).get("estimate_only"))
    notes = []
    timings = {}
    t_all = time.time()
    log_path = run_dir / "solver.log"
    if log_path.exists():
        log_path.unlink()
    excite = [int(v) for v in spec.get("excite") or []]
    if not excite and spec["ports"]:
        excite = [int(spec["ports"][0]["nr"])]
    # A run with no driven port (a plane wave alone) is one solve, keyed 0.
    if not excite:
        if not spec.get("plane_wave"):
            sys.stdout.write("FIELD_RUN_ERROR inputs: nothing drives the run (no port to excite and no plane wave)\n")
            sys.exit(1)
        excite = [0]

    # 1. The structure and the mesh, then the solver's own setup for the count and the step.
    stage("geometry")
    t0 = time.time()
    first = excite[0]
    b = Build(spec, [first] if first else [], notes)
    timings["geometry"] = round(time.time() - t0, 2)
    stage("estimate")
    t0 = time.time()
    from openEMS import automesh

    max_steps = int(spec.get("solver", {}).get("max_steps", 30000))
    speed, speed_source = read_speed(spec)
    n_solves = max(1, len(excite))
    budget = spec.get("budget", {})
    budget_s = float(budget.get("budget_s", 900))
    cell_cap = float(budget.get("cell_cap", 4e6))
    # The grid's own count first: a mesh far over the cap can crash the solver's setup itself (measured 2026-11-06,
    # a 2 m dish at 10 GHz), so the refusal comes before the setup when the count alone settles it.
    cells = b.cells
    dt_cfl = float(automesh.mesh_estimate_cfl_timestep(b.grid))
    dt = dt_cfl
    seconds_worst = cells * max_steps / (speed * 1e6) * n_solves
    over = cells > cell_cap or seconds_worst > budget_s
    if not over and not estimate_only or (estimate_only and cells <= cell_cap):
        setup_dir = str(run_dir / "setup")
        with Tee(str(log_path)):
            rc = b.setup_only(setup_dir)
        log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
        if rc != 0:
            sys.stdout.write("FIELD_RUN_ERROR setup: the solver's setup failed with code %s\n" % rc)
            sys.exit(1)
        cells_log, dt_log = parse_setup(log)
        cells = cells_log or cells
        dt = dt_log or dt_cfl
        seconds_worst = cells * max_steps / (speed * 1e6) * n_solves
    est = {
        "cells": int(cells),
        "lines": [len(l) for l in b.lines],
        "dt_s": dt,
        "max_steps": max_steps,
        "solves": n_solves,
        "seconds_worst": round(seconds_worst, 1),
        "mcells_per_s_assumed": speed,
        "speed_source": speed_source,
        "budget_s": budget_s,
        "cell_cap": cell_cap,
        "res_air_mm": b.res_air,
        "res_fine_mm": b.res_fine,
        "simulated_time_worst_s": dt * max_steps,
    }
    timings["estimate"] = round(time.time() - t0, 2)
    sys.stdout.write("FIELD_RUN_ESTIMATE %s\n" % json.dumps(est))
    sys.stdout.flush()
    json.dump(est, open(run_dir / "estimate.json", "w", encoding="utf-8"), indent=1)
    if estimate_only:
        sys.stdout.write("FIELD_RUN_OK %s\n" % json.dumps({"estimate_only": True, "estimate": "estimate.json"}))
        return
    if cells > cell_cap or seconds_worst > budget_s:
        why = "cells" if cells > cell_cap else "time"
        sys.stdout.write("FIELD_RUN_REFUSED %s\n" % json.dumps({"reason": why, **est}))
        sys.exit(3)

    # 2. One solve per driven port, each on a fresh structure.
    threads = spec.get("solver", {}).get("threads")
    sims = {}
    for nr in excite:
        stage("solve port %d" % nr)
        t0 = time.time()
        bb = Build(spec, [nr] if nr else [], notes) if nr != first else b
        sim_dir = str(run_dir / ("sim_p%d" % nr if nr else "sim_wave"))
        with Tee(str(log_path)):
            bb.run(sim_dir, threads)
        timings["solve_p%d" % nr] = round(time.time() - t0, 1)
        sims[nr] = {"dir": sim_dir, "build": bb}
    log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""

    # 3. Everything the solver wrote, read back by its own readers.
    stage("results")
    t0 = time.time()
    import results

    res = clean(results.collect(spec, run_dir, sims, log, est, notes))
    timings["results"] = round(time.time() - t0, 1)
    timings["total"] = round(time.time() - t_all, 1)
    res["timings_s"] = {**res.get("timings_s", {}), **timings}
    if (res.get("solver") or {}).get("mcells_per_s"):
        write_speed(spec, res["solver"]["mcells_per_s"])
    json.dump(res, open(run_dir / "field_result.json", "w", encoding="utf-8"))
    brief = {"result": "field_result.json", "glb_input": res.get("files", {}).get("glb_input"), "pattern_glb_input": res.get("files", {}).get("pattern_glb_input"), "preview_glb_input": res.get("files", {}).get("preview_glb_input"), "key": res.get("key"), "solver": res.get("solver"), "convergence": res.get("convergence")}
    sys.stdout.write("FIELD_RUN_OK %s\n" % json.dumps(brief))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        import traceback

        sys.stdout.write("FIELD_RUN_ERROR %s: %s\n" % (type(exc).__name__, exc))
        sys.stdout.write(traceback.format_exc())
        sys.exit(1)
