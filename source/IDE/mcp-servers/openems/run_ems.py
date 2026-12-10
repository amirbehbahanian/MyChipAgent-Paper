"""The solver-side half of the IDE's openEMS pipeline (phase 5), run by the
IDE's own openEMS server on the IDE's own Python (the one the openEMS wheels
and gerber2ems are installed in):

    python.exe run_ems.py <run_dir> <name> [--steps geometry,simulate,postprocess]

`<run_dir>` holds `simulation.json` and `fab/` as board_rf.py left them:
gerbers, the plated drill file, `stackup.json`, `<name>-pos.csv` and one PNG
per copper layer. gerber2ems does everything else, with one seam replaced:
its gerbv step (which has no Windows build) is replaced by the PNGs KiCAD's
Python rasterised. Nothing else in gerber2ems is changed.

Afterwards the results (`ems/results/Port_N_data.csv`, `ems/simulation/SxN.csv`)
are read back into one `<name>.sparams.json` beside them: S-parameters in dB
and degrees, the impedance seen at each excited port, the trace delays, the
numbers an engineer quotes, and what the solver said about convergence.

Environment:
  PALLAS_OPENEMS_DIR   the unpacked openEMS folder (its DLLs are loaded from there)
  PALLAS_PORT_KIND     "lumped" (the default the server sets) or "msl" for gerber2ems's
                       own microstrip ports, which hold only on thin dielectrics
"""

import json
import logging
import math
import os
import re
import shutil
import sys
import time
from pathlib import Path


def add_dll_dir():
    d = os.environ.get("PALLAS_OPENEMS_DIR")
    if d and os.path.isdir(d):
        os.add_dll_directory(d)
        os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")


def png_step(run_dir: Path, log):
    """Stand-in for gerber2ems.importer.process_gbrs_to_pngs: the PNGs are already in fab/."""
    from gerber2ems.constants import GEOMETRY_DIR

    GEOMETRY_DIR.mkdir(parents=True, exist_ok=True)
    pngs = sorted((run_dir / "fab").glob("*_Cu.png"))
    if not pngs:
        raise SystemExit("no copper PNGs in fab/: run board_rf.py slice first")
    for p in pngs:
        shutil.copyfile(p, GEOMETRY_DIR / p.name)
    log.info("copper rasters from KiCAD: %s", ", ".join(p.name for p in pngs))


def install_virtual_port_shim():
    """gerber2ems reads the solved port files back through "virtual" ports it adds to the
    simulation after the solve, with the same port numbers as the real ones. openEMS 0.37
    refuses a second probe with an existing name (measured 2026-10-12: 'port 0: a probe named
    "port_ut_0A" already exists'), which 0.0.35 allowed. The virtual ports only need matching
    file names, not the solved structure, so they are created on an empty structure instead.
    """
    import CSXCAD
    import openEMS
    from gerber2ems.constants import BASE_UNIT, UNIT_MULTIPLIER
    from gerber2ems.simulation import Simulation

    def add_virtual_ports(self):
        from gerber2ems.config import Config

        cfg = Config()
        self.csx = CSXCAD.ContinuousStructure()
        self.grid = self.csx.GetGrid()
        self.grid.SetDeltaUnit(BASE_UNIT / UNIT_MULTIPLIER)
        self.fdtd = openEMS.openEMS(NrTS=1)
        self.fdtd.SetCSX(self.csx)
        for port_config in cfg.ports:
            self.add_virtual_port(port_config)

    Simulation.add_virtual_ports = add_virtual_ports

    if os.environ.get("PALLAS_PORT_KIND", "lumped") == "lumped":
        install_lumped_ports()


def install_lumped_ports():
    """Lumped ports instead of gerber2ems's microstrip ports. A microstrip port estimates its
    own reference impedance from field probes a short way down the line, which works on the
    thin dielectrics it was written for (0.12 mm prepregs) and fails on a 1.5 mm two-layer
    board (measured 2026-10-12: reflected plus transmitted power 1.2 to 1.3 times the input,
    whatever the mesh or the port length). A lumped port is a resistor of the port impedance
    between the trace end and the reference plane: no estimate, S-parameters referenced to
    that resistor, and a feed that behaves like a real connector pin. gerber2ems has an unused
    resistive-port function with a wrong box for rotated ports, so the box is built here.
    """
    import math

    from gerber2ems.config import Config
    from gerber2ems.simulation import Simulation

    def lumped_box(self, port_config):
        cfg = Config()
        x, y = port_config.position
        rot = int(port_config.direction) % 360
        w = port_config.width
        z0 = self.get_metal_layer_offset(port_config.layer)
        z1 = self.get_metal_layer_offset(port_config.plane)
        if rot in (90, 270):
            start = [round(x), round(y - w / 2), round(z0)]
            stop = [round(x), round(y + w / 2), round(z1)]
        else:
            start = [round(x - w / 2), round(y), round(z0)]
            stop = [round(x + w / 2), round(y), round(z1)]
        return start, stop

    def add_ports(self):
        cfg = Config()
        self.ports = []
        for index, port_config in enumerate(cfg.ports):
            if port_config.position is None or port_config.direction is None:
                continue
            start, stop = lumped_box(self, port_config)
            # A zero-thickness element must sit on mesh lines or the solver never sees it (measured 2026-10-12: no energy at all).
            for axis, i in (("x", 0), ("y", 1), ("z", 2)):
                self.grid.AddLine(axis, start[i])
                self.grid.AddLine(axis, stop[i])
            port = self.fdtd.AddLumpedPort(index, port_config.impedance, start, stop, "z", excite=1, priority=100)
            self.ports.append(port)

    def add_virtual_ports(self):
        import CSXCAD
        import openEMS
        from gerber2ems.constants import BASE_UNIT, UNIT_MULTIPLIER

        cfg = Config()
        self.csx = CSXCAD.ContinuousStructure()
        self.grid = self.csx.GetGrid()
        self.grid.SetDeltaUnit(BASE_UNIT / UNIT_MULTIPLIER)
        self.fdtd = openEMS.openEMS(NrTS=1)
        self.fdtd.SetCSX(self.csx)
        for i in range(11):
            self.grid.AddLine("x", i)
            self.grid.AddLine("y", i)
        self.grid.AddLine("z", 0)
        self.grid.AddLine("z", 10)
        for index, port_config in enumerate(cfg.ports):
            port = self.fdtd.AddLumpedPort(index, port_config.impedance, [0, 0, 0], [10, 10, 10], "z", excite=0, priority=100)
            self.ports.append(port)

    Simulation.add_ports = add_ports
    Simulation.add_virtual_ports = add_virtual_ports


EXTRAS = {}
NF2FF_BOXES = {}


def install_extras_shim(extras):
    """Phase 4′′′c: the trace run's walls and a far-field box, applied to gerber2ems's own simulation object just
    before it runs the solver (its code is not changed): `walls` are the six boundary conditions in the solver's own
    words, `far_field` asks for the solver's near-to-far-field recording box around the slice."""
    from gerber2ems.simulation import Simulation

    EXTRAS.update(extras or {})
    real_run = Simulation.run

    def run(self, excited_port_number):
        walls = EXTRAS.get("walls")
        if walls:
            self.fdtd.SetBoundaryCond(list(walls))
        if EXTRAS.get("far_field"):
            NF2FF_BOXES[int(excited_port_number)] = self.fdtd.CreateNF2FFBox()
        return real_run(self, excited_port_number)

    Simulation.run = run


def far_field_from_extras(run_dir: Path, cfg_json, out):
    """After the solve: the solver's own far field at the asked frequencies, from the recording box of the driven port's run."""
    ff = EXTRAS.get("far_field")
    if not ff or not NF2FF_BOXES:
        return None
    import numpy as np
    from gerber2ems.constants import SIMULATION_DIR

    idx = sorted(NF2FF_BOXES)[0]
    box = NF2FF_BOXES[idx]
    sim_dir = str(SIMULATION_DIR / str(idx))
    f0 = (cfg_json["frequency"]["start"] + cfg_json["frequency"]["stop"]) / 2
    freqs = [float(v) for v in (ff.get("frequencies_Hz") or [f0])]
    theta = list(np.arange(-180.0, 180.0, 2.0))
    phi = [0.0, 90.0]
    try:
        res = box.CalcNF2FF(sim_dir, freqs, theta, phi, center=[0, 0, 0], read_cached=False, outfile="nf2ff_trace.h5")
    except Exception as exc:
        out["notes"].append("the far field could not be read: %s" % exc)
        return None
    far = {"source": "openEMS nf2ff (the solver's own near-to-far-field transform) around the slice", "frequencies_Hz": freqs, "theta_deg": theta, "phi_deg": phi, "Dmax_dBi": [], "Dmax": [], "Prad_W": [], "cuts": [], "note": "the radiated power of the slice at each frequency, with the port driving it; Dmax and Prad are the transform's own"}
    for i, fi in enumerate(freqs):
        dmax = float(res.Dmax[i])
        far["Dmax"].append(dmax)
        far["Dmax_dBi"].append(10 * math.log10(dmax) if dmax > 0 else None)
        far["Prad_W"].append(float(res.Prad[i]))
        en = np.asarray(res.E_norm[i])
        emax = float(np.max(en)) if en.size else 0.0
        for j, ph in enumerate(phi):
            col = en[:, j] if en.ndim == 2 else en
            with np.errstate(divide="ignore"):
                dbi = 20 * np.log10(np.maximum(col, 1e-30) / max(emax, 1e-30)) + 10 * math.log10(max(dmax, 1e-30))
            far["cuts"].append({"f_Hz": fi, "phi_deg": ph, "dBi": [float(v) for v in dbi]})
    out["files"]["nf2ff_trace.h5"] = os.path.join(sim_dir, "nf2ff_trace.h5")
    return far


def thin(values, n=400):
    if len(values) <= n:
        return [float(v) for v in values]
    step = (len(values) - 1) / float(n - 1)
    return [float(values[int(round(i * step))]) for i in range(n)]


def read_csv(path):
    import numpy as np

    with open(path, "r", encoding="utf-8") as f:
        header = [h.strip() for h in f.readline().strip().split(",")]
    data = np.loadtxt(path, delimiter=",", skiprows=1)
    if data.ndim == 1:
        data = data.reshape(1, -1)
    return header, data


def slice_facts(run_dir: Path):
    """What board_rf.py recorded about the slice: port positions (region frame, mm) and the trace geometry."""
    f = run_dir / "slice.json"
    if not f.exists():
        return {}
    d = json.load(open(f, "r", encoding="utf-8"))
    out = {"_port_positions": [(p["x"], p["y"]) for p in d.get("ports", [])], "slice": {k: d.get(k) for k in ("region_mm", "region_size_mm", "pixel_um", "copper_layers", "copper_coverage", "port_checks", "stackup_source", "notes")}}
    st = d.get("stackup") or {}
    layers = st.get("layers") if isinstance(st, dict) else None
    if layers is None:
        try:
            layers = json.load(open(run_dir / "fab" / "stackup.json", "r", encoding="utf-8"))["layers"]
        except Exception:
            layers = []
    ports = d.get("ports", [])
    if ports:
        li, pi = int(ports[0].get("layer", 0)), int(ports[0].get("plane", 1))
        metals = [l for l in layers if l.get("type") == "copper"]
        diel = [l for l in layers if l.get("type") in ("core", "prepreg")]
        lo, hi = sorted((li, pi))
        h = sum(float(l.get("thickness") or 0) for l in diel[lo:hi]) if hi <= len(diel) else None
        er = None
        if hi <= len(diel) and diel[lo:hi]:
            er = sum(float(l.get("epsilon") or 4.5) for l in diel[lo:hi]) / (hi - lo)
        t = float(metals[li].get("thickness") or 0.035) if li < len(metals) else 0.035
        out["_geometry"] = {"w_mm": float(ports[0].get("width_um", 250)) / 1000.0, "h_mm": h, "er": er, "t_mm": t}
    return out


def microstrip_reference(w_mm, h_mm, er, t_mm=0.035):
    """Hammerstad and Jensen's closed-form microstrip: Z0 in ohm and the effective permittivity."""
    u = w_mm / h_mm
    # Thickness correction (Hammerstad): the strip looks a little wider.
    if t_mm > 0:
        t = t_mm / h_mm
        du = (t / math.pi) * math.log(1 + 4 * math.e / (t * (1 / math.tanh(math.sqrt(6.517 * u))) ** 2))
        u = u + du * (1 + 1 / math.cosh(math.sqrt(er - 1))) / 2
    a = 1 + math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + math.log(1 + (u / 18.1) ** 3) / 18.7
    b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
    eeff = (er + 1) / 2 + (er - 1) / 2 * (1 + 10 / u) ** (-a * b)
    f1 = 6 + (2 * math.pi - 6) * math.exp(-((30.666 / u) ** 0.7528))
    z01 = 59.95849 * math.log(f1 / u + math.sqrt(1 + (2 / u) ** 2))
    return z01 / math.sqrt(eeff), eeff


def line_parameters(run_dir: Path, cfg_json, out):
    """Z0, the effective permittivity and the delay per length of the line between two ports,
    from the complex two-port S-parameters (ABCD conversion of a symmetric line), with the
    textbook microstrip value for the same width, height and permittivity beside it."""
    import numpy as np

    ports = cfg_json.get("ports", [])
    traces = cfg_json.get("traces", [])
    if len(ports) < 2 or not traces:
        return None
    tr = traces[0]
    a, b = int(tr.get("start", 0)), int(tr.get("stop", 1))
    sim = run_dir / "ems" / "simulation"
    f = sim / f"Sx{a}.csv"
    if not f.exists():
        return None
    header, data = read_csv(f)
    try:
        fr = data[:, header.index("Frequency [MHz]")] * 1e6
        s11 = data[:, header.index(f"re(S{a}-{a})")] + 1j * data[:, header.index(f"im(S{a}-{a})")]
        s21 = data[:, header.index(f"re(S{b}-{a})")] + 1j * data[:, header.index(f"im(S{b}-{a})")]
    except ValueError:
        return None
    zref = float(ports[a].get("impedance", 50))
    # A reciprocal, symmetric line: Z0^2 = Zref^2 ((1+S11)^2 - S21^2) / ((1-S11)^2 - S21^2).
    num = (1 + s11) ** 2 - s21 ** 2
    den = (1 - s11) ** 2 - s21 ** 2
    with np.errstate(divide="ignore", invalid="ignore"):
        z0 = zref * np.sqrt(num / den)
        z0 = np.where(np.real(z0) < 0, -z0, z0)
        # e^(-gamma l) = S21 / (1 - S11 * Gamma) with Gamma = (Z0 - Zref)/(Z0 + Zref).
        gamma_r = (z0 - zref) / (z0 + zref)
        e_gl = s21 / (1 - s11 * gamma_r)
        phase = -np.unwrap(np.angle(e_gl))
    length_m = None
    pos = out.get("_port_positions")
    if pos and len(pos) >= 2:
        (x1, y1), (x2, y2) = pos[a], pos[b]
        length_m = math.hypot(x2 - x1, y2 - y1) * 1e-3
    # The usable band: where the line is at least a tenth of a wavelength long and S21 is not in a notch.
    good = np.isfinite(np.real(z0)) & (np.abs(s21) > 0.05) & (np.abs(den) > 1e-3)
    if length_m:
        beta = phase / length_m
        with np.errstate(divide="ignore", invalid="ignore"):
            eeff = (beta * 299792458.0 / (2 * np.pi * fr)) ** 2
            delay_ps_per_mm = beta / (2 * np.pi * fr) * 1e12 / 1e3
        good = good & (phase > 0.3)
    else:
        eeff = delay_ps_per_mm = None
    if not np.any(good):
        return {"note": "no usable band to extract the line parameters (the line is electrically too short or S21 is in a notch everywhere)"}
    z0g = np.real(z0[good])
    fg = fr[good]
    # The formula assumes a uniform line; it holds in the lowest usable octave, before the
    # first notch or resonance of whatever else sits between the ports. That octave is the
    # number quoted; the whole curve is kept so a reader can see where it stops holding.
    f_lo = fg[0]
    octave = good.copy()
    octave[good] = fg <= 2 * f_lo
    zo = np.real(z0[octave])
    q1, q3 = np.percentile(zo, [25, 75])
    res = {
        "method": "two-port S-parameters of the line between the ports, as a symmetric uniform transmission line",
        "z0_ohm": {"median": float(np.median(zo)), "spread_ohm": float(q3 - q1), "band_Hz": [float(fr[octave][0]), float(fr[octave][-1])], "whole_band_min": float(z0g.min()), "whole_band_max": float(z0g.max())},
        "z0_vs_f": {"f_Hz": thin(fg, 120), "ohm": thin(z0g, 120)},
        "reference_impedance_ohm": zref,
        "note": "Z0, the effective permittivity and the delay are read in the lowest usable octave of the band; above it the line between the ports is no longer electrically simple and the curve in z0_vs_f shows where the formula stops holding",
    }
    if length_m:
        res["length_mm"] = length_m * 1e3
        eg, dg = eeff[octave], delay_ps_per_mm[octave]
        res["eps_eff"] = {"median": float(np.median(eg)), "min": float(eg.min()), "max": float(eg.max())}
        res["delay_ps_per_mm"] = {"median": float(np.median(dg)), "min": float(dg.min()), "max": float(dg.max())}
    geom = out.get("_geometry")
    if geom and geom.get("w_mm") and geom.get("h_mm") and geom.get("er"):
        zt, et = microstrip_reference(geom["w_mm"], geom["h_mm"], geom["er"], geom.get("t_mm", 0.035))
        res["microstrip_reference"] = {"z0_ohm": zt, "eps_eff": et, "w_mm": geom["w_mm"], "h_mm": geom["h_mm"], "er": geom["er"], "formula": "Hammerstad and Jensen, lossless, infinite ground plane"}
        res["z0_vs_reference_pct"] = (res["z0_ohm"]["median"] / zt - 1) * 100
        if length_m:
            res["eps_eff_vs_reference_pct"] = (res["eps_eff"]["median"] / et - 1) * 100
    return res


def summarise(run_dir: Path, name: str, cfg_json, timings, solver_log: str):
    import numpy as np

    results = run_dir / "ems" / "results"
    extra = slice_facts(run_dir)
    sim = run_dir / "ems" / "simulation"
    ports = cfg_json.get("ports", [])
    traces = cfg_json.get("traces", [])
    out = {
        "ok": True,
        "name": name,
        "ports": [{"index": i, "name": p.get("name", f"SP{i+1}"), "excite": bool(p.get("excite")), "impedance": p.get("impedance", 50), "layer": p.get("layer", 0), "plane": p.get("plane", 1)} for i, p in enumerate(ports)],
        "frequency_Hz": {"start": cfg_json["frequency"]["start"], "stop": cfg_json["frequency"]["stop"]},
        "s": {},
        "z": {},
        "delay": {},
        "key": {},
        "files": {},
        "timings_s": timings,
        "notes": [],
    }
    out.update(extra)
    freqs = None
    for i, p in enumerate(ports):
        if not p.get("excite"):
            continue
        f = results / f"Port_{i}_data.csv"
        if not f.exists():
            out["notes"].append(f"no result file for port {i} ({f.name})")
            continue
        header, data = read_csv(f)
        fcol = header.index("Frequency [MHz]")
        fr = data[:, fcol] * 1e6
        if freqs is None:
            freqs = fr
            out["frequencies_Hz"] = thin(fr)
        for j in range(len(ports)):
            try:
                mag = data[:, header.index(f"|S{j}-{i}| [-]")]
                arg = data[:, header.index(f"Arg(S{j}-{i}) [rad]")]
            except ValueError:
                continue
            db = 20 * np.log10(np.maximum(mag, 1e-12))
            key = f"S{j+1}{i+1}"
            out["s"][key] = {"from_port": i, "to_port": j, "mag_dB": thin(db), "phase_deg": thin(np.degrees(np.unwrap(arg)))}
            band = {"min_dB": float(db.min()), "max_dB": float(db.max()), "at_start_dB": float(db[0]), "at_stop_dB": float(db[-1])}
            out["key"][key] = band
        try:
            zabs = data[:, header.index(f"|Z{i}| [Ohm]")]
            zarg = data[:, header.index(f"Arg(Z{i}) [rad]")]
            out["z"][f"Z{i+1}"] = {"port": i, "abs_ohm": thin(zabs), "arg_deg": thin(np.degrees(zarg))}
            # The impedance the line shows where the match is best (|S11| minimum) and the band's median.
            s11 = data[:, header.index(f"|S{i}-{i}| [-]")]
            k = int(np.argmin(s11))
            out["key"][f"Z{i+1}"] = {"median_ohm": float(np.median(zabs)), "at_start_ohm": float(zabs[0]), "at_stop_ohm": float(zabs[-1]), "at_best_match_ohm": float(zabs[k]), "best_match_Hz": float(fr[k]), "min_ohm": float(zabs.min()), "max_ohm": float(zabs.max())}
        except ValueError:
            pass
        for j in range(len(ports)):
            try:
                d = data[:, header.index(f"Delay {i}>{j} [s]")]
            except ValueError:
                continue
            if j == i or not np.all(np.isfinite(d)):
                continue
            out["delay"][f"{i+1}>{j+1}"] = {"from_port": i, "to_port": j, "ns": thin(d * 1e9), "median_ns": float(np.median(d) * 1e9), "min_ns": float(d.min() * 1e9), "max_ns": float(d.max() * 1e9)}
    # What the solver said about settling.
    m = re.findall(r"Max\. number of timesteps was reached before the end-criteria of ([-\d.]+dB) was reached", solver_log)
    reached = re.findall(r"energy[^\n]*?(-?\d+\.?\d*)\s*dB", solver_log, re.I)
    if m:
        out["convergence"] = {"settled": False, "note": f"the solver hit its step limit before the field energy decayed by {m[0]}; the result is approximate, more so at the top of the band. Raise max_steps (or sim_length) and run again."}
    else:
        out["convergence"] = {"settled": True, "note": "the field energy decayed to the solver's end criterion before the step limit"}
    speed = re.findall(r"Speed:\s*([\d.]+)\s*MCells/s", solver_log)
    steps = re.findall(r"Time for (\d+) iterations with ([\d.]+) cells\s*:\s*([\d.]+) sec", solver_log)
    if steps:
        out["solver"] = {"iterations": int(steps[-1][0]), "cells": float(steps[-1][1]), "seconds": float(steps[-1][2]), "mcells_per_s": float(speed[-1]) if speed else None}
    for f in sorted(results.glob("*")):
        out["files"][f.name] = str(f)
    for f in sorted(sim.glob("Sx*.csv")):
        out["files"][f.name] = str(f)
    for k, v in out["delay"].items():
        if v["median_ns"] < 0:
            out["notes"].append(f"the delay {k} is negative over most of the band (median {v['median_ns']:.3f} ns): the trace between those ports is not isolated from the rest of the copper, or the ports are not at its ends; the S21 and delay numbers cannot be trusted")
        elif v["min_ns"] < 0:
            out["notes"].append(f"the group delay {k} dips below zero at some frequencies (minimum {v['min_ns']:.3f} ns), which happens near a notch or resonance; read the median ({v['median_ns']:.3f} ns), not the extremes")
    line = line_parameters(run_dir, cfg_json, out)
    if line:
        out["line"] = line
    out["power_check"] = power_check(run_dir, cfg_json)
    if out["power_check"] and not out["power_check"]["ok"]:
        out["notes"].append(out["power_check"]["note"])
    far = far_field_from_extras(run_dir, cfg_json, out)
    if far:
        out["far_field"] = far
    if EXTRAS.get("walls"):
        out["walls"] = list(EXTRAS["walls"])
    return out


def power_check(run_dir: Path, cfg_json):
    """The sanity check every run carries: for each excited port, the power reflected plus the
    power reaching the other ports can never exceed the power put in (sum of |S|^2 <= 1). A
    passive structure that reads above 1 means the port could not separate the incident from
    the reflected wave, so the S-parameters are not to be trusted; measured 2026-10-12 on a
    0.25 mm trace over a 1.53 mm substrate with short microstrip ports (sum up to 1.3)."""
    import numpy as np

    ports = cfg_json.get("ports", [])
    sim = run_dir / "ems" / "simulation"
    worst = 0.0
    worst_f = None
    per_port = {}
    for i, p in enumerate(ports):
        if not p.get("excite"):
            continue
        f = sim / f"Sx{i}.csv"
        if not f.exists():
            continue
        header, data = read_csv(f)
        fr = data[:, header.index("Frequency [MHz]")] * 1e6
        total = np.zeros(len(fr))
        for j in range(len(ports)):
            try:
                re_ = data[:, header.index(f"re(S{j}-{i})")]
                im_ = data[:, header.index(f"im(S{j}-{i})")]
            except ValueError:
                continue
            total += re_ ** 2 + im_ ** 2
        # The band edges of the Gaussian pulse carry little energy; judge the middle 80 %.
        n = len(fr)
        lo, hi = int(n * 0.1), int(n * 0.9)
        k = int(np.argmax(total[lo:hi])) + lo
        per_port[f"port_{i+1}"] = {"max_power_sum": float(total[k]), "at_Hz": float(fr[k]), "median_power_sum": float(np.median(total[lo:hi]))}
        if total[k] > worst:
            worst, worst_f = float(total[k]), float(fr[k])
    if not per_port:
        return None
    ok = worst <= 1.05
    note = (
        f"power check passed: reflected plus transmitted power stays within {worst:.2f} of the power put in (1.0 is perfect)"
        if ok
        else f"power check FAILED: reflected plus transmitted power reaches {worst:.2f} times the power put in at {worst_f/1e9:.2f} GHz, which no passive board can do. The ports did not resolve the wave on this line (too short for the dielectric height, no reference plane, or a feed in the near field); the S-parameters and the impedance are not to be trusted. Lengthen the ports (3 times the dielectric height or more), widen the lead-in region, or check the reference plane, and run again."
    )
    return {"ok": ok, "worst_power_sum": worst, "at_Hz": worst_f, "ports": per_port, "note": note}


def main():
    run_dir = Path(sys.argv[1]).resolve()
    name = sys.argv[2]
    steps = "geometry,simulate,postprocess"
    if "--steps" in sys.argv:
        steps = sys.argv[sys.argv.index("--steps") + 1]
    add_dll_dir()
    os.environ.setdefault("MPLBACKEND", "Agg")
    os.chdir(run_dir)
    if steps == "summary":
        log_path = run_dir / "ems" / "openems.log"
        solver_log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
        cfg_json = json.load(open(run_dir / "simulation.json", "r", encoding="utf-8"))
        summary = summarise(run_dir, name, cfg_json, {}, solver_log)
        write_summary(run_dir, name, summary, log_path)
        return

    import gerber2ems.importer as importer
    import gerber2ems.main as g2e_main

    log = logging.getLogger("pallas")
    importer.process_gbrs_to_pngs = lambda: png_step(run_dir, log)
    install_virtual_port_shim()
    extras_json = os.environ.get("PALLAS_EMS_EXTRAS")
    if extras_json:
        try:
            install_extras_shim(json.loads(extras_json))
        except Exception as exc:
            sys.stdout.write("RUN_EMS_ERROR extras: %s\n" % exc)
            sys.exit(1)

    argv = ["gerber2ems"]
    chosen = [s.strip() for s in steps.split(",") if s.strip()]
    if set(chosen) == {"geometry", "simulate", "postprocess"}:
        argv.append("-a")
    else:
        for s in chosen:
            argv.append({"geometry": "-g", "simulate": "-s", "postprocess": "-p"}[s])
    sys.argv = argv

    # The solver's own lines go to a log file beside the results as well as to stdout.
    ems_dir = run_dir / "ems"
    ems_dir.mkdir(exist_ok=True)
    log_path = ems_dir / "openems.log"
    timings = {}
    t0 = time.time()
    tee = Tee(log_path)
    try:
        with tee:
            g2e_main.main()
    except SystemExit as e:
        if e.code not in (0, None):
            sys.stdout.write("RUN_EMS_ERROR gerber2ems exited with %s\n" % e.code)
            sys.exit(1)
    timings["total"] = round(time.time() - t0, 1)
    solver_log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
    cfg_json = json.load(open(run_dir / "simulation.json", "r", encoding="utf-8"))
    summary = summarise(run_dir, name, cfg_json, timings, solver_log)
    write_summary(run_dir, name, summary, log_path)


def write_summary(run_dir, name, summary, log_path):
    summary["log"] = str(log_path)
    for k in [k for k in summary if k.startswith("_")]:
        del summary[k]
    out = run_dir / f"{name}.sparams.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump(summary, f)
    brief = {"summary": str(out), "key": summary["key"], "line": {k: v for k, v in (summary.get("line") or {}).items() if k != "z0_vs_f"}, "power_check": {k: v for k, v in (summary.get("power_check") or {}).items() if k != "ports"}, "convergence": summary["convergence"], "solver": summary.get("solver"), "notes": summary["notes"], "timings_s": summary.get("timings_s")}
    sys.stdout.write("RUN_EMS_OK %s\n" % json.dumps(brief))


class Tee:
    """Copy everything written to fd 1 and 2 (Python and C++ alike) into a file, keeping the originals."""

    def __init__(self, path):
        self.path = path

    def __enter__(self):
        import threading

        self.old_out, self.old_err = os.dup(1), os.dup(2)
        self.r, self.w = os.pipe()
        self.file = open(self.path, "ab")
        os.dup2(self.w, 1)
        os.dup2(self.w, 2)
        self.t = threading.Thread(target=self.pump, daemon=True)
        self.t.start()
        return self

    def pump(self):
        with os.fdopen(self.r, "rb") as f:
            for line in f:
                self.file.write(line)
                self.file.flush()
                try:
                    os.write(self.old_out, line)
                except OSError:
                    pass

    def __exit__(self, *a):
        sys.stdout.flush()
        sys.stderr.flush()
        os.dup2(self.old_out, 1)
        os.dup2(self.old_err, 2)
        os.close(self.w)
        self.t.join(timeout=10)
        self.file.close()
        os.close(self.old_out)
        os.close(self.old_err)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        import traceback

        sys.stdout.write("RUN_EMS_ERROR %s: %s\n" % (type(exc).__name__, exc))
        sys.stdout.write(traceback.format_exc())
        sys.exit(1)
