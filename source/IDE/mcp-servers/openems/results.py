"""What a general field run wrote, read back through openEMS's own readers
(phase 4′′′): the ports (its port classes), the far field (its near-to-far-field
transform), the probes (its UI reader), the field dumps and the absorption
rate (its HDF5 reader and its SAR calculator). The output is one
`field_result.json` plus the inputs of the field model (`glb_input.json`, the
far-field pattern and the preview), which field.mjs turns into GLB files.

Nothing is calculated in the solver's place (Amir's rule, 2026-11-06: no
physics or maths in the server). What is read is reported as it comes; the
only additions are the key figures of a curve (its extremes and end points),
the magnitude and dB scale of a field for the picture, and the power sanity
check phase 5 already carried.
"""

import json
import math
import os
import re
from pathlib import Path

from run_ems import thin  # noqa: E402

AXES = "xyz"


def axis_index(a):
    if isinstance(a, int):
        return a
    return AXES.index(str(a).lower())


def _finite(v):
    try:
        return float(v) if math.isfinite(float(v)) else None
    except Exception:
        return None


def key_of_s(f, mag_db):
    import numpy as np

    m = np.asarray(mag_db)
    k = int(np.argmin(m))
    return {"min_dB": _finite(m.min()), "max_dB": _finite(m.max()), "at_start_dB": _finite(m[0]), "at_stop_dB": _finite(m[-1]), "min_at_Hz": _finite(f[k])}


def key_of_z(f, zabs):
    import numpy as np

    z = np.asarray(zabs)
    return {"median_ohm": _finite(np.median(z)), "at_start_ohm": _finite(z[0]), "at_stop_ohm": _finite(z[-1]), "min_ohm": _finite(z.min()), "max_ohm": _finite(z.max()), "min_at_Hz": _finite(f[int(np.argmin(z))]), "max_at_Hz": _finite(f[int(np.argmax(z))])}


def collect_shielding(spec, probes, run_dir, notes):
    """A shielding run beside its reference run (the same source with no shield): each probe's magnitude in both, as the solver read them; the ratio is the agent's to state."""
    ref = spec.get("shielding_reference")
    if not ref:
        return None
    if not os.path.exists(ref):
        notes.append("the reference run %s has no result file; the probes are reported alone" % ref)
        return None
    try:
        other = json.load(open(ref, "r", encoding="utf-8"))
    except Exception as exc:
        notes.append("the reference run could not be read: %s" % exc)
        return None
    by_name = {p["name"]: p for p in other.get("probes") or []}
    out = []
    for p in probes:
        q = by_name.get(p["name"])
        if not q:
            continue
        out.append({"probe": p["name"], "kind": p["kind"], "unit": p["unit"], "f_Hz": p["f_Hz"], "with_shield": p["mag"], "reference": q["mag"], "with_shield_peak": p["max"], "reference_peak": q["max"]})
    if not out:
        notes.append("no probe of this run has a namesake in the reference run, so there is nothing to set beside")
        return None
    return {"reference_run": ref, "source": "both magnitudes are the solver's own probe readings; the attenuation between them is the agent's to state", "probes": out}


def parse_solver_log(log):
    """What the solver said about settling and speed (the same lines run_ems.summarise reads)."""
    out = {}
    m = re.findall(r"Max\. number of timesteps was reached before the end-criteria of ([-\d.]+dB) was reached", log)
    if m:
        out["convergence"] = {"settled": False, "note": "the solver hit its step limit before the field energy decayed by %s; the result is approximate, more so at the band's edges. Raise max_steps and run again." % m[0]}
    else:
        out["convergence"] = {"settled": True, "note": "the field energy decayed to the solver's end criterion before the step limit"}
    speed = re.findall(r"Speed:\s*([\d.]+)\s*MCells/s", log)
    steps = re.findall(r"Time for (\d+) iterations with ([\d.]+) cells\s*:\s*([\d.]+) sec", log)
    if steps:
        out["solver"] = {"iterations": int(steps[-1][0]), "cells": float(steps[-1][1]), "seconds": float(steps[-1][2]), "mcells_per_s": float(speed[-1]) if speed else None}
    else:
        out["solver"] = None
    return out


# ---------------------------------------------------------------- ports


def collect_ports(spec, sims, f, notes):
    """S-parameters, impedances and accepted power from the port classes, one column per driven port."""
    import numpy as np

    ports = spec["ports"]
    s = {}
    z = {}
    key = {}
    p_acc = {}
    z_ref = {}
    for nr, sim in sims.items():
        b = sim["build"]
        d = sim["dir"]
        objs = b.port_objs
        if not nr:
            # A solve driven by the plane wave alone: the ports (if any) are read back as receivers, with no S-parameters.
            for p in ports:
                q = objs[int(p["nr"])]
                try:
                    q.CalcPort(d, f)
                    zn = "Z%d" % int(p["nr"])
                    with np.errstate(divide="ignore", invalid="ignore"):
                        zin = np.asarray(q.uf_tot) / np.asarray(q.if_tot)
                    z[zn] = {"port": int(p["nr"]), "abs_ohm": thin(np.abs(zin)), "arg_deg": thin(np.degrees(np.angle(zin))), "re_ohm": thin(np.real(zin)), "im_ohm": thin(np.imag(zin)), "received_V": thin(np.abs(np.asarray(q.uf_tot)))}
                except Exception as exc:
                    notes.append("port %d could not be read back as a receiver: %s" % (int(p["nr"]), exc))
            continue
        for p in ports:
            q = objs[int(p["nr"])]
            kw = {}
            if p.get("ref_impedance") is not None:
                kw["ref_impedance"] = float(p["ref_impedance"])
            try:
                q.CalcPort(d, f, **kw)
            except Exception as exc:
                notes.append("port %d could not be read back in the solve driven by port %d: %s" % (int(p["nr"]), nr, exc))
        src = objs[nr]
        uf_inc = np.asarray(src.uf_inc)
        for p in ports:
            j = int(p["nr"])
            q = objs[j]
            if not hasattr(q, "uf_ref"):
                continue
            with np.errstate(divide="ignore", invalid="ignore"):
                sij = np.asarray(q.uf_ref) / uf_inc
            name = "S%d%d" % (j, nr)
            mag = 20 * np.log10(np.abs(sij) + 1e-300)
            s[name] = {"from_port": nr, "to_port": j, "mag_dB": thin(mag), "phase_deg": thin(np.degrees(np.angle(sij)))}
            key[name] = key_of_s(f, mag)
        with np.errstate(divide="ignore", invalid="ignore"):
            zin = np.asarray(src.uf_tot) / np.asarray(src.if_tot)
        zn = "Z%d" % nr
        z[zn] = {"port": nr, "abs_ohm": thin(np.abs(zin)), "arg_deg": thin(np.degrees(np.angle(zin))), "re_ohm": thin(np.real(zin)), "im_ohm": thin(np.imag(zin))}
        key[zn] = key_of_z(f, np.abs(zin))
        p_acc[zn] = thin(np.asarray(src.P_acc))
        zr = getattr(src, "Z_ref", None)
        if zr is not None:
            zr = np.asarray(zr, dtype=complex)
            kind = next((p["kind"] for p in ports if int(p["nr"]) == nr), "lumped")
            source = {
                "lumped": "the port's resistor (a lumped port's reference is the value given)",
                "curve": "the port's resistor (a curve port's reference is the value given)",
                "rect_wg": "the mode's analytic wave impedance η0 / √(1 − (fc/f)²) from the port's own cutoff, not a measurement (the port class's own)",
                "circ_wg": "the mode's analytic wave impedance from the port's own cutoff, not a measurement (the port class's own)",
            }.get(kind, "the port's own reference impedance, extracted by the port class from its voltage and current probes")
            finite = np.abs(zr[np.isfinite(zr)]) if zr.size > 1 else np.abs(zr)
            z_ref[zn] = {"kind": kind, "median_ohm": _finite(np.median(finite)) if np.size(finite) else None, "values": thin(np.abs(zr)) if zr.size > 1 else None, "source": source}
    return s, z, key, p_acc, z_ref


def power_check(spec, s, f):
    import numpy as np

    out = {}
    worst, worst_f = 0.0, None
    driven = sorted({v["from_port"] for v in s.values()})
    n = len(f)
    lo, hi = int(n * 0.1), int(n * 0.9)
    fthin = np.asarray(thin(f))
    for i in driven:
        total = np.zeros(len(fthin))
        for v in s.values():
            if v["from_port"] != i:
                continue
            total += 10 ** (np.asarray(v["mag_dB"]) / 10)
        tl, th = int(len(fthin) * 0.1), int(len(fthin) * 0.9)
        k = int(np.argmax(total[tl:th])) + tl
        out["port_%d" % i] = {"max_power_sum": float(total[k]), "at_Hz": float(fthin[k]), "median_power_sum": float(np.median(total[tl:th]))}
        if total[k] > worst:
            worst, worst_f = float(total[k]), float(fthin[k])
    if not out:
        return None
    ok = worst <= 1.05
    note = "power check passed: reflected plus transmitted power stays within %.2f of the power put in (1.0 is perfect; the rest radiated or was absorbed)" % worst if ok else "power check FAILED: reflected plus transmitted power reaches %.2f times the power put in at %.3g GHz, which no passive structure can do; the ports did not resolve the wave (a port in the near field of a discontinuity, too coarse a mesh at the port, or a port kind that does not fit the line). The S-parameters are not to be trusted; fix the ports and run again." % (worst, worst_f / 1e9)
    return {"ok": ok, "worst_power_sum": worst, "at_Hz": worst_f, "ports": out, "note": note}


# ---------------------------------------------------------------- the far field


def collect_far_field(spec, sims, f, s, key, p_acc, run_dir, notes):
    import numpy as np

    nf = spec.get("nf2ff")
    if not nf:
        return None, None
    nr = sorted(sims)[0]
    sim = sims[nr]
    b = sim["build"]
    if b.nf2ff is None:
        return None, None
    freqs = [float(v) for v in (nf.get("frequencies") or [])]
    resonance = None
    s11 = s.get("S%d%d" % (nr, nr))
    if s11:
        mag = np.asarray(s11["mag_dB"])
        ft = np.asarray(thin(f))
        k = int(np.argmin(mag))
        if mag[k] < -6:
            resonance = float(ft[k])
    if not freqs:
        freqs = [resonance if resonance else float(spec["frequency"]["f0_Hz"])]
        notes.append("far field evaluated at %s (%s); give nf2ff.frequencies to choose" % (", ".join("%.4g GHz" % (v / 1e9) for v in freqs), "the best match of S11" if resonance else "the pulse centre, since S11 showed no match below -6 dB"))
    theta = [float(v) for v in (nf.get("theta_deg") or np.arange(-180.0, 180.0, 2.0))]
    phi = [float(v) for v in (nf.get("phi_deg") or [0.0, 90.0])]
    center = [float(v) * 1e-3 for v in (nf.get("center") or [0, 0, 0])]
    res = b.nf2ff.CalcNF2FF(sim["dir"], freqs, theta, phi, center=center, read_cached=False, outfile="nf2ff_cuts.h5")
    out = {"source": "openEMS nf2ff (the solver's own near-to-far-field transform)", "frequencies_Hz": freqs, "theta_deg": theta, "phi_deg": phi, "Dmax_dBi": [], "Dmax": [], "Prad_W": [], "P_acc_W": [], "cuts": [], "s11_min_Hz": resonance}
    zn = "Z%d" % nr
    pacc_f = np.asarray(p_acc.get(zn) or [])
    ft = np.asarray(thin(f))
    for i, fi in enumerate(freqs):
        dmax = float(res.Dmax[i])
        prad = float(res.Prad[i])
        # The port's accepted power at the nearest readout frequency, as the port class left it.
        pa = float(pacc_f[int(np.argmin(np.abs(ft - fi)))]) if pacc_f.size else None
        out["Dmax"].append(dmax)
        out["Dmax_dBi"].append(10 * math.log10(dmax) if dmax > 0 else None)
        out["Prad_W"].append(prad)
        out["P_acc_W"].append(pa)
        en = np.asarray(res.E_norm[i])
        emax = float(np.max(en)) if en.size else 0.0
        for j, ph in enumerate(phi):
            col = en[:, j] if en.ndim == 2 else en
            with np.errstate(divide="ignore"):
                dbi = 20 * np.log10(np.maximum(col, 1e-30) / max(emax, 1e-30)) + 10 * math.log10(max(dmax, 1e-30))
            out["cuts"].append({"f_Hz": fi, "phi_deg": ph, "dBi": [float(v) for v in dbi]})
    out["note"] = "Dmax (directivity) and Prad (radiated power) are the transform's own; P_acc is the driven port's accepted power from its port class; the cuts are the transform's field pattern on the dBi scale the solver's own tutorials use. The server works out no efficiency or gain; a ratio of these numbers is the agent's to state."
    # The 3D pattern at the first frequency, for the pattern model.
    pattern = None
    try:
        th3 = list(np.arange(0.0, 180.1, 5.0))
        ph3 = list(np.arange(0.0, 360.1, 5.0))
        r3 = b.nf2ff.CalcNF2FF(sim["dir"], [freqs[0]], th3, ph3, center=center, read_cached=False, outfile="nf2ff_pattern.h5")
        en = np.asarray(r3.E_norm[0])
        dmax = float(r3.Dmax[0])
        emax = float(np.max(en)) if en.size else 1.0
        with np.errstate(divide="ignore"):
            dbi = 20 * np.log10(np.maximum(en, 1e-30) / max(emax, 1e-30)) + 10 * math.log10(max(dmax, 1e-30))
        floor = max(float(np.max(dbi)) - 30.0, float(np.min(dbi)))
        lo, hi = spec["_bbox"] if "_bbox" in spec else ([0, 0, 0], [1, 1, 1])
        ext = max(hi[a] - lo[a] for a in range(3)) or 1.0
        cx = [(lo[a] + hi[a]) / 2 for a in range(3)]
        nodes = []
        vals = []
        nt, npch = len(th3), len(ph3)
        for i, th in enumerate(th3):
            for j, ph in enumerate(ph3):
                v = max(float(dbi[i, j]), floor)
                rr = max(0.0, (v - floor) / max(1e-9, float(np.max(dbi)) - floor)) * ext
                t, p = math.radians(th), math.radians(ph)
                nodes.append([cx[0] + rr * math.sin(t) * math.cos(p), cx[1] + rr * math.sin(t) * math.sin(p), cx[2] + rr * math.cos(t)])
                vals.append(v)
        tris = []
        for i in range(nt - 1):
            for j in range(npch - 1):
                a = i * npch + j
                bq = a + 1
                c = a + npch
                d = c + 1
                tris.append([a, c, bq, 0])
                tris.append([bq, c, d, 0])
        pattern = {"nodes": nodes, "tris": tris, "fields": [{"id": "dBi", "label": "directivity", "unit": "dBi", "values": vals, "min": float(min(vals)), "max": float(max(vals))}]}
        out["pattern_floor_dBi"] = floor
        out["pattern_Dmax_dBi"] = 10 * math.log10(max(dmax, 1e-30))
    except Exception as exc:
        notes.append("the 3D pattern model could not be built: %s" % exc)
    return out, pattern


# ---------------------------------------------------------------- probes


def collect_probes(spec, sims, f, notes):
    import numpy as np
    from openEMS.ports import UI_data

    out = []
    for p in spec.get("probes") or []:
        for nr, sim in sims.items():
            fn = os.path.join(sim["dir"], p["name"])
            if not os.path.exists(fn):
                notes.append("probe %s wrote no file in the solve driven by port %d" % (p["name"], nr))
                continue
            try:
                ui = UI_data(p["name"], sim["dir"], f)
            except Exception as exc:
                notes.append("probe %s could not be read: %s" % (p["name"], exc))
                continue
            t = np.asarray(ui.ui_time[0])
            v = np.asarray(ui.ui_val[0])
            fv = np.asarray(ui.ui_f_val[0])
            k = int(np.argmax(np.abs(v))) if v.size else 0
            unit = {"voltage": "V", "current": "A", "E": "V/m", "H": "A/m"}.get(p.get("kind", "E"), "")
            out.append({"name": p["name"], "kind": p.get("kind", "E"), "unit": unit, "driven_by": nr, "t_s": thin(t), "values": thin(v), "f_Hz": thin(f), "mag": thin(np.abs(fv)), "phase_deg": thin(np.degrees(np.angle(fv))), "max": _finite(np.abs(v[k])) if v.size else None, "at_s": _finite(t[k]) if t.size else None})
    return out


# ---------------------------------------------------------------- dumps and the field model


def collect_dumps(spec, sims, run_dir, notes):
    """Every plane dump as nodes and triangles with |field| per node, sub-sampled to the view's budget."""
    import numpy as np
    from openEMS.utilities import HDF5Dump

    dumps = spec.get("dumps") or []
    if not dumps:
        return None, {}
    nr = sorted(sims)[0]
    sim = sims[nr]
    view = spec.get("view") or {}
    max_vertices = int(view.get("max_vertices", 60000))
    nodes = []
    tris = []
    fields = {}
    files = {}
    planes = [d for d in dumps if d.get("plane") and not str(d.get("field", "E")).startswith("sar")]
    per_plane = max(400, max_vertices // max(1, len(planes)))
    field_ids = []
    for di, d in enumerate(dumps):
        fn = os.path.join(sim["dir"], d["name"] + ".h5")
        if not os.path.exists(fn):
            notes.append("dump %s wrote no file" % d["name"])
            continue
        files[d["name"]] = fn
        if not d.get("plane"):
            continue
        try:
            with HDF5Dump(fn) as dump:
                mesh = dump.GetMesh()
                lines = [np.asarray(l) / mesh.get("scaling", 1e-3) * (mesh.get("scaling", 1e-3) / 1e-3) for l in mesh["lines"]]
                lines = [np.asarray(l) * 1e3 for l in mesh["lines"]]  # metres to mm
                freqs = [float(v) for v in (d.get("frequency") or [float(spec["frequency"]["f0_Hz"])])]
                fld = dump.GetFieldAtFrequency(freqs[0]) if dump.IsFD() else dump.GetFieldAtIndex(t_idx=dump.GetNumTimesteps() - 1)
                fld = np.asarray(fld)
                if fld.ndim == 4:
                    mag = np.sqrt(np.sum(np.abs(fld) ** 2, axis=0))
                else:
                    mag = np.abs(fld)
                a = axis_index(d["plane"]["axis"])
                others = [k for k in range(3) if k != a]
                n1, n2 = len(lines[others[0]]), len(lines[others[1]])
                if mag.shape[a] != 1:
                    idx = int(np.argmin(np.abs(lines[a] - float(d["plane"]["at_mm"]))))
                    mag = np.take(mag, idx, axis=a)
                    at = float(lines[a][idx])
                else:
                    mag = np.squeeze(mag, axis=a)
                    at = float(lines[a][0])
                stride = max(1, int(math.ceil(math.sqrt(n1 * n2 / per_plane))))
                i1 = list(range(0, n1, stride))
                i2 = list(range(0, n2, stride))
                if i1[-1] != n1 - 1:
                    i1.append(n1 - 1)
                if i2[-1] != n2 - 1:
                    i2.append(n2 - 1)
                base = len(nodes)
                vals = []
                for ii in i1:
                    for jj in i2:
                        q = [0.0, 0.0, 0.0]
                        q[a] = at
                        q[others[0]] = float(lines[others[0]][ii])
                        q[others[1]] = float(lines[others[1]][jj])
                        nodes.append(q)
                        vals.append(float(mag[ii, jj]))
                w = len(i2)
                for r in range(len(i1) - 1):
                    for c in range(w - 1):
                        p0 = base + r * w + c
                        tris.append([p0, p0 + 1, p0 + w, di])
                        tris.append([p0 + 1, p0 + w + 1, p0 + w, di])
                fid = d["name"]
                unit = {"E": "V/m", "H": "A/m", "J": "A/m²", "rotH": "A/m²"}.get(d.get("field", "E"), "")
                fields.setdefault(fid, {"id": re.sub(r"\W+", "_", fid), "label": "%s |%s| at %.3g GHz" % (fid, d.get("field", "E"), freqs[0] / 1e9), "unit": unit, "values": [], "plane": d["plane"], "at_mm": at})
                fields[fid]["values"].extend(vals)
                fields[fid]["_range"] = (base, len(nodes))
        except Exception as exc:
            notes.append("dump %s could not be read: %s" % (d["name"], exc))
    if not nodes:
        return None, files
    # One value per node for every field: nodes of other planes get that field's minimum (the viewer colours by one field at a time).
    n = len(nodes)
    out_fields = []
    for fid, f in fields.items():
        lo, hi = f.pop("_range")
        own = f["values"]
        mn = min(own) if own else 0.0
        full = [mn] * n
        full[lo:hi] = own
        vmax = max(own) if own else 0.0
        out_fields.append({"id": f["id"], "label": f["label"], "unit": f["unit"], "values": full, "min": mn, "max": vmax})
        # A dB field beside the linear one.
        with np.errstate(divide="ignore"):
            db = [float(20 * math.log10(max(v, 1e-30) / max(vmax, 1e-30))) for v in full]
        out_fields.append({"id": f["id"] + "_dB", "label": f["label"] + " (dB re max)", "unit": "dB", "values": [max(v, -60.0) for v in db], "min": -60.0, "max": 0.0})
    return {"nodes": nodes, "tris": tris, "fields": out_fields, "planes": [{"name": fid, **{k: v for k, v in f.items() if k in ("plane", "at_mm")}} for fid, f in fields.items()]}, files


# ---------------------------------------------------------------- absorption


def collect_sar(spec, sims, f, p_acc, run_dir, notes):
    sar = spec.get("sar")
    if not sar:
        return None
    import numpy as np
    from openEMS.sar_calculation import SAR_Calculation
    from openEMS.sar_utils import readSAR

    nr = sorted(sims)[0]
    sim = sims[nr]
    src = os.path.join(sim["dir"], "SAR_raw.h5")
    if not os.path.exists(src):
        notes.append("the raw absorption dump was not written")
        return None
    mass = float(sar.get("mass_g", 10))
    method = str(sar.get("method", "IEEE_62704"))
    out_fn = os.path.join(sim["dir"], "SAR_%sg.h5" % ("%g" % mass))
    calc = SAR_Calculation(mass=mass / 1000.0, method=method) if mass > 0 else SAR_Calculation(mass=0, method="SIMPLE")
    ok = calc.CalcFromHDF5(src, out_fn)
    if not ok:
        notes.append("the solver's absorption calculator failed on the raw dump")
        return None
    s, mesh, data = readSAR(out_fn)
    s = np.asarray(s)
    k = np.unravel_index(int(np.nanargmax(s)), s.shape)
    peak = float(s[k])
    at = [float(mesh[a][k[a]]) * 1e3 for a in range(3)]
    ptotal = float(data.get("power", float("nan")))
    mkg = float(data.get("mass", float("nan")))
    f0 = float(sar["frequency"])
    zn = "Z%d" % nr
    pa = None
    if p_acc.get(zn):
        ft = np.asarray(thin(f))
        pa = float(np.asarray(p_acc[zn])[int(np.argmin(np.abs(ft - f0)))])
    out = {
        "source": "openEMS SAR_Calculation on the solver's raw absorption dump (%s, %g g averaging)" % (method, mass),
        "method": method,
        "mass_g": mass,
        "frequency_Hz": f0,
        "peak_W_kg": peak,
        "peak_at_mm": at,
        "absorbed_W": ptotal if math.isfinite(ptotal) else None,
        "exposed_mass_kg": mkg if math.isfinite(mkg) else None,
        "accepted_W": pa,
        "note": "peak, absorbed power and exposed mass are the calculator's own; accepted_W is the driven port's power from its port class; any per-watt figure is the agent's to state",
        "file": out_fn,
    }
    return out


# ---------------------------------------------------------------- the loss, for Elmer


def collect_loss(spec, sims, run_dir, notes, scale=1.0):
    """The solver's own local absorption field (W/kg, from its `sar_local` dump) written as an Elmer mesh of brick
    elements on the dump's grid with an Elmer result file of one variable, `sar`, so Elmer can map it onto a thermal
    mesh itself (Mesh2MeshSolver) and take it as its per-mass Heat Source. Nothing is converted: Elmer multiplies by
    its own material density."""
    loss = spec.get("loss")
    if not loss:
        return None
    import numpy as np
    from openEMS.utilities import HDF5Dump

    nr = sorted(sims)[0]
    fn = os.path.join(sims[nr]["dir"], loss["dump"] + ".h5")
    if not os.path.exists(fn):
        notes.append("the loss dump %s was not written" % loss["dump"])
        return None
    out_dir = run_dir / "loss"
    mesh_dir = out_dir / "mesh"
    mesh_dir.mkdir(parents=True, exist_ok=True)
    with HDF5Dump(fn) as dump:
        mesh = dump.GetMesh()
        lines = [np.asarray(l) * 1e3 for l in mesh["lines"]]  # metres to mm, the thermal mesh's unit
        f0 = float(loss["frequency"])
        field = np.asarray(dump.GetFieldAtFrequency(f0) if dump.IsFD() else dump.GetFieldAtIndex(f_idx=0))
    if field.ndim == 4:
        field = np.sqrt(np.sum(np.abs(field) ** 2, axis=0))
    field = np.abs(field) * float(scale)  # scale: 1 / |excitation spectrum|², for a plane wave of 1 V/m (see collect)
    nx, ny, nz = [len(l) for l in lines]
    if field.shape != (nx, ny, nz):
        notes.append("the loss dump's field shape %s does not match its grid %s" % (field.shape, (nx, ny, nz)))
        return None
    if nx < 2 or ny < 2 or nz < 2:
        notes.append("the loss dump covers fewer than two lines on an axis, so no volume mesh can be written from it")
        return None

    def nid(i, j, k):
        return 1 + i + nx * (j + ny * k)

    n_nodes = nx * ny * nz
    cells = [(i, j, k) for k in range(nz - 1) for j in range(ny - 1) for i in range(nx - 1)]
    n_elem = len(cells)
    # Boundary quads on the six outer faces, so Elmer reads a complete mesh.
    quads = []
    for j in range(ny - 1):
        for k in range(nz - 1):
            quads.append((nid(0, j, k), nid(0, j, k + 1), nid(0, j + 1, k + 1), nid(0, j + 1, k)))
            quads.append((nid(nx - 1, j, k), nid(nx - 1, j + 1, k), nid(nx - 1, j + 1, k + 1), nid(nx - 1, j, k + 1)))
    for i in range(nx - 1):
        for k in range(nz - 1):
            quads.append((nid(i, 0, k), nid(i + 1, 0, k), nid(i + 1, 0, k + 1), nid(i, 0, k + 1)))
            quads.append((nid(i, ny - 1, k), nid(i, ny - 1, k + 1), nid(i + 1, ny - 1, k + 1), nid(i + 1, ny - 1, k)))
    for i in range(nx - 1):
        for j in range(ny - 1):
            quads.append((nid(i, j, 0), nid(i, j + 1, 0), nid(i + 1, j + 1, 0), nid(i + 1, j, 0)))
            quads.append((nid(i, j, nz - 1), nid(i + 1, j, nz - 1), nid(i + 1, j + 1, nz - 1), nid(i, j + 1, nz - 1)))
    with open(mesh_dir / "mesh.header", "w", encoding="utf-8") as fh:
        fh.write("%d %d %d\n2\n808 %d\n404 %d\n" % (n_nodes, n_elem, len(quads), n_elem, len(quads)))
    with open(mesh_dir / "mesh.nodes", "w", encoding="utf-8") as fh:
        for k in range(nz):
            for j in range(ny):
                for i in range(nx):
                    fh.write("%d -1 %.9g %.9g %.9g\n" % (nid(i, j, k), lines[0][i], lines[1][j], lines[2][k]))
    with open(mesh_dir / "mesh.elements", "w", encoding="utf-8") as fh:
        for e, (i, j, k) in enumerate(cells, start=1):
            # Elmer's brick: the bottom face counter-clockwise, then the top face in the same order.
            fh.write("%d 1 808 %d %d %d %d %d %d %d %d\n" % (e, nid(i, j, k), nid(i + 1, j, k), nid(i + 1, j + 1, k), nid(i, j + 1, k), nid(i, j, k + 1), nid(i + 1, j, k + 1), nid(i + 1, j + 1, k + 1), nid(i, j + 1, k + 1)))
    with open(mesh_dir / "mesh.boundary", "w", encoding="utf-8") as fh:
        for b, q in enumerate(quads, start=1):
            fh.write("%d 1 0 0 404 %d %d %d %d\n" % (b, *q))
    # Elmer's ASCII result file: one variable, `sar`, one value per node, identity permutation.
    with open(mesh_dir / "loss.result", "w", encoding="utf-8") as fh:
        fh.write(" ASCII 3\n!File started at: %s\n Degrees of freedom: \nsar                      : %8d %8d   1 : heat equation\n Total DOFs:            1\n Number Of Nodes:    %8d\nTime:       1      1  1.00000000E+000\nsar\nPerm:   %10d %10d\n" % (time_stamp(), n_nodes, n_nodes, n_nodes, n_nodes, n_nodes))
        for n in range(1, n_nodes + 1):
            fh.write("%11d %11d\n" % (n, n))
        for k in range(nz):
            for j in range(ny):
                for i in range(nx):
                    fh.write("%.9e\n" % float(field[i, j, k]))
    info = {
        "variable": "sar",
        "unit": "W/kg",
        "what": "the solver's own local absorption field on its dump grid, written as an Elmer brick mesh and result file; Elmer maps it onto its own mesh (Mesh2MeshSolver) and takes it as the per-mass Heat Source, multiplying by its own density; nothing is converted here",
        "frequency_Hz": f0,
        "grid": [nx, ny, nz],
        "bbox_mm": [float(lines[0][0]), float(lines[1][0]), float(lines[2][0]), float(lines[0][-1]), float(lines[1][-1]), float(lines[2][-1])],
        "peak_W_kg": float(field.max()),
        "bodies": loss.get("bodies", []),
        "mesh_dir": str(mesh_dir),
        "result_file": "loss.result",
        "dump": fn,
    }
    json.dump(info, open(out_dir / "loss.json", "w", encoding="utf-8"), indent=1)
    return {**info, "file": str(out_dir / "loss.json")}


def time_stamp():
    import time

    return time.strftime("%Y/%m/%d %H:%M:%S")


# ---------------------------------------------------------------- the preview


def preview_model(spec):
    import geometry

    t = geometry.tessellate(spec)
    names = [b["name"] for b in spec["bodies"]]
    return {"nodes": t["nodes"], "tris": t["tris"], "fields": [{"id": "body", "label": "body", "unit": "", "values": [], "min": 0, "max": max(0, len(names) - 1)}], "bodies": names}


# ---------------------------------------------------------------- collect


def collect(spec, run_dir, sims, log, est, notes):
    import numpy as np

    import geometry

    fr = spec["frequency"]
    f = np.linspace(float(fr["start_Hz"]), float(fr["stop_Hz"]), int(fr.get("points", 801)))
    try:
        spec["_bbox"] = geometry.bbox_of(spec)
    except Exception:
        pass
    s, z, key, p_acc, z_ref = collect_ports(spec, sims, f, notes)
    pc = power_check(spec, s, f)
    far, pattern = collect_far_field(spec, sims, f, s, key, p_acc, run_dir, notes)
    probes = collect_probes(spec, sims, f, notes)
    shielding = collect_shielding(spec, probes, run_dir, notes)
    glb_input, dump_files = collect_dumps(spec, sims, run_dir, notes)
    sar = collect_sar(spec, sims, f, p_acc, run_dir, notes)
    # 0.1.3: with a plane wave and no driven port, the solver's frequency-domain dump is the field
    # for the excitation pulse, not for a wave of 1 V/m; its single-sided spectrum at the readout
    # frequency (the solver's own excitation record, et) is what divides it out. Without this the
    # absorbed power came back about 1e-17 times too small and the heat handed to Elmer with it.
    exc_norm = None
    if spec.get("plane_wave") and not p_acc and (spec.get("sar") or spec.get("loss")):
        try:
            from openEMS.utilities import DFT_time2freq

            f0n = float((spec.get("sar") or spec.get("loss"))["frequency"])
            et = np.loadtxt(os.path.join(sims[sorted(sims)[0]]["dir"], "et"), comments="%")
            amp = float(np.abs(DFT_time2freq(et[:, 0], et[:, 1], [f0n])[0]))
            if amp > 0 and math.isfinite(amp):
                exc_norm = {"frequency_Hz": f0n, "excitation_spectrum_V_m_s": amp, "power_scale": 1.0 / amp ** 2}
        except Exception as exc:
            notes.append("the excitation spectrum could not be read, so the absorption is per excitation pulse, not per 1 V/m: %s" % exc)
    if sar and exc_norm:
        for k in ("peak_W_kg", "absorbed_W"):
            if sar.get(k) is not None:
                sar[k + "_per_pulse"] = sar[k]
                sar[k] = sar[k] * exc_norm["power_scale"]
        sar["normalised_to"] = "a plane wave of 1 V/m peak at %.4g Hz: the solver's figures divided by the squared single-sided spectrum of its own excitation record (et) there, %.6g V·s/m" % (exc_norm["frequency_Hz"], exc_norm["excitation_spectrum_V_m_s"])
    loss = collect_loss(spec, sims, run_dir, notes, scale=exc_norm["power_scale"] if exc_norm else 1.0)
    if loss and sar and sar.get("absorbed_W") is not None:
        loss["absorbed_W"] = sar["absorbed_W"]
        info = {k: v for k, v in loss.items() if k != "file"}
        json.dump(info, open(loss["file"], "w", encoding="utf-8"), indent=1)
    parsed = parse_solver_log(log)
    wave = None
    if spec.get("plane_wave"):
        try:
            from openEMS.ports import UI_data

            nr = sorted(sims)[0]
            ef = UI_data("et", sims[nr]["dir"], f)
            wave = {"E_dir": spec["plane_wave"]["E_dir"], "k_dir": spec["plane_wave"]["k_dir"], "f0_Hz": spec["plane_wave"]["f0_Hz"], "incident_amplitude": thin(np.abs(np.asarray(ef.ui_f_val[0]))), "f_Hz": thin(f), "source": "the solver's own excitation record (et)"}
        except Exception as exc:
            notes.append("the plane wave's incident amplitude could not be read: %s" % exc)
    files = {}
    if glb_input:
        p = run_dir / "glb_input.json"
        json.dump(glb_input, open(p, "w", encoding="utf-8"))
        files["glb_input"] = str(p)
    if pattern:
        p = run_dir / "pattern_glb_input.json"
        json.dump(pattern, open(p, "w", encoding="utf-8"))
        files["pattern_glb_input"] = str(p)
    try:
        pv = preview_model(spec)
        p = run_dir / "preview_glb_input.json"
        json.dump(pv, open(p, "w", encoding="utf-8"))
        files["preview_glb_input"] = str(p)
    except Exception as exc:
        notes.append("the preview model could not be built: %s" % exc)
    for k, v in dump_files.items():
        files["dump_" + k] = v
    for nr, sim in sims.items():
        files["sim_p%d" % nr] = sim["dir"]
    if far:
        files["nf2ff"] = os.path.join(sims[sorted(sims)[0]]["dir"], "nf2ff_cuts.h5")
    if sar:
        files["sar"] = sar["file"]
    return {
        "ok": True,
        "ports": [{"index": int(p["nr"]), "name": "port %d" % int(p["nr"]), "label": p.get("label"), "kind": p["kind"], "excite": int(p["nr"]) in sims, "impedance": p.get("R"), "start_mm": p["start"], "stop_mm": p["stop"]} for p in spec["ports"]],
        "frequency_Hz": {"start": float(fr["start_Hz"]), "stop": float(fr["stop_Hz"])},
        "frequencies_Hz": thin(f),
        "s": s,
        "z": z,
        "z_ref": z_ref,
        "delay": {},
        "key": key,
        "power_check": pc,
        "convergence": parsed["convergence"],
        "solver": parsed["solver"],
        "estimate": est,
        "far_field": far,
        "probes": probes,
        "sar": sar,
        "wave": wave,
        "shielding": shielding,
        "loss": loss,
        "planes": glb_input["planes"] if glb_input else [],
        "files": files,
        "notes": notes,
    }
