"""Figures of experiment 2's results, from the tools' own output files and the review.

    .venv/Scripts/python scripts/figures/exp2_figures.py     writes results/figures/e2-*.png (300 dpi) and *.svg

Reads experiments/exp2/ledger.jsonl, results/exp2-review.json and the run folders' raw solver
output (ngspice .raw, openEMS .sparams.json and .field.json, Elmer .thermal.json). Same palette
and type as experiment 1's figures (scripts/exp1/figures.py).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.lines import Line2D

ROOT = Path(__file__).resolve().parents[2]
EXP = ROOT / "experiments" / "exp2"
RUNS = EXP / "runs"
import sys
# --paper: the same figures without the title and caption text drawn in the image, for the paper,
# whose LaTeX captions carry that text. Written to results/figures/paper/.
PAPER = "--paper" in sys.argv
OUT = ROOT / "results" / "figures" / ("paper" if PAPER else "")
OUT.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(Path(__file__).resolve().parent))
import theme  # the IDE's colours on a light page; shared by every figure script
theme.PAPER = "--paper" in sys.argv

SLOTS = theme.SLOTS
SURFACE, INK, INK2, INK3, GRID = theme.SURFACE, theme.INK, theme.INK2, theme.INK3, theme.GRID
PASS, FAIL, FIXED = theme.PASS, theme.FAIL, theme.FIXED
HEAT = theme.HEAT

theme.apply()
mpl.rcParams.update({
    "font.family": "DejaVu Sans",
    "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
    "axes.edgecolor": GRID, "axes.linewidth": 1, "grid.color": GRID, "grid.linewidth": 0.8,
    "axes.titlesize": 11, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "axes.labelsize": 10, "xtick.labelsize": 9, "ytick.labelsize": 9, "legend.fontsize": 8.5,
    "legend.frameon": False, "lines.linewidth": 1.8, "axes.spines.top": False, "axes.spines.right": False,
    "svg.fonttype": "none",
})


def header(fig, title, text, top=0.86):
    if PAPER:
        return
    fig.suptitle(title, x=0.01, y=0.995, ha="left", va="top", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.94, text, color=INK2, fontsize=9.5, ha="left", va="top", wrap=True)
    fig.subplots_adjust(top=top)


def save(fig, name):
    theme.finish(fig, OUT, name, PAPER)


def jload(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


ledger = [json.loads(l) for l in (EXP / "ledger.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
review = {t["task"]: t for t in jload(ROOT / "results" / "exp2-review.json")["tasks"]}


def read_raw(path):
    """An ngspice binary .raw: the variable names and one array per variable (complex for AC)."""
    data = Path(path).read_bytes()
    if b"Values:" in data:  # the ASCII form: "Values:" then per point an index and one value per line
        head, body = data.decode("latin-1").split("Values:", 1)
        hl = head.splitlines()
        nvar = int(next(l for l in hl if l.startswith("No. Variables")).split(":")[1])
        cplx = "complex" in next(l for l in hl if l.startswith("Flags")).lower()
        vi = hl.index("Variables:")
        names = [hl[vi + 1 + k].split()[1] for k in range(nvar)]
        toks = body.split()
        vals, k = [], 0
        while k < len(toks):
            k += 1  # the point index
            row = []
            for _ in range(nvar):
                t = toks[k]; k += 1
                if cplx:
                    re_, im_ = t.split(",")
                    row.append(complex(float(re_), float(im_)))
                else:
                    row.append(float(t))
            vals.append(row)
        arr = np.array(vals)
        return {n: arr[:, j] for j, n in enumerate(names)}
    i = data.index(b"Binary:\n") + len(b"Binary:\n")
    head = data[:i].decode("latin-1").splitlines()
    nvar = int(next(l for l in head if l.startswith("No. Variables")).split(":")[1])
    npts = int(next(l for l in head if l.startswith("No. Points")).split(":")[1])
    cplx = "complex" in next(l for l in head if l.startswith("Flags")).lower()
    vi = head.index("Variables:")
    names = [head[vi + 1 + k].split()[1] for k in range(nvar)]
    arr = np.frombuffer(data[i:], dtype="<f8", count=npts * nvar * (2 if cplx else 1))
    if cplx:
        arr = arr.reshape(npts, nvar, 2)
        arr = arr[..., 0] + 1j * arr[..., 1]
    else:
        arr = arr.reshape(npts, nvar)
    return {n: arr[:, k] for k, n in enumerate(names)}


# ------------------------------------------------------------------ e2-1 the task matrix
def fig_matrix():
    tools = ["kicad", "ngspice", "freecad", "openems", "elmer"]
    names = {"kicad": "KiCAD", "ngspice": "ngspice", "freecad": "FreeCAD", "openems": "openEMS", "elmer": "Elmer"}
    order = ["A1", "A2", "A3", "A4", "A5", "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "C1", "C2"]
    by = {}
    for r in ledger:
        if r["outcome"] == "machine" or (r["run"] in ("A4", "A4r2")):
            continue  # machine failures: sign-in lapse (A4), Elmer not detected at start-up (A4r2)
        by.setdefault(r["run"].split("r")[0] if r["run"][-2:-1] == "r" else r["run"], []).append(r)
    fig, ax = plt.subplots(figsize=theme.size((8.6, 7.2), (7.8, 6.2)))
    for y, t in enumerate(order):
        rs = by[t]
        first, last = rs[0], rs[-1]
        for x, tool in enumerate(tools):
            if tool in last["tools"]:
                ax.add_patch(plt.Rectangle((x - 0.42, y - 0.36), 0.84, 0.72, color=GRID, zorder=1))
        ok = last["outcome"] == "pass"
        fixed = len(rs) > 1 and first["outcome"] != "pass" and ok
        col = FIXED if fixed else (PASS if ok else FAIL)
        xs = [tools.index(tl) for tl in last["tools"]]
        ax.plot([min(xs), max(xs)], [y, y], color=col, lw=2.2, zorder=2, alpha=0.85)
        ax.scatter(xs, [y] * len(xs), s=110, color=col, zorder=3, edgecolor=SURFACE, linewidth=1.2)
        label = "pass" if ok else "fail"
        if fixed:
            label = "pass on 0.1.3 (failed on 0.1.2)"
        elif len(rs) > 1:
            label = "fail on 0.1.2 and 0.1.3"
        why = {"A5": "dipole resonance 8.2 % (limit 5 %)", "B6": "no −3 dB S21 crossing", "B9": "absorption +54 %, Elmer balance 0.90", "C2": "called a read-only openEMS tool"}.get(t, "")
        ax.text(len(tools) - 0.35, y, f"{label}{'  ·  ' + why if why else ''}", va="center", fontsize=8.5, color=col if not ok else INK2)
    ax.set_xticks(range(len(tools)), [names[t] for t in tools])
    ax.set_yticks(range(len(order)), [f"{t}" for t in order])
    ax.set_xlim(-0.6, len(tools) + 3.6)
    ax.set_ylim(len(order) - 0.4, -0.6)
    ax.xaxis.tick_top()
    ax.tick_params(length=0)
    for s in ax.spines.values():
        s.set_visible(False)
    for yb, lab in [(-0.5, "Part A: one tool"), (4.5, "Part B: tool pairs and triples"), (13.5, "Part C: every tool")]:
        ax.axhline(yb, color=INK3, lw=0.6, ls=(0, (2, 3)))
    handles = [Line2D([], [], marker="o", ls="-", color=c, label=l, markersize=8) for c, l in [(PASS, "pass"), (FIXED, "pass after the 0.1.3 fixes"), (FAIL, "fail")]]
    ax.legend(handles=handles, loc="upper center", bbox_to_anchor=(0.36, -0.01), ncol=3)
    header(fig, "Experiment 2: each tool and each hand-off, against its pre-registered rule",
           "One row per task; dots mark the tools the task drives, the line the files handed between them. 12 of 16 pass. "
           "Machine failures (a lapsed sign-in, a start-up probe) are left out; their reruns are shown.", top=0.86)
    save(fig, "e2-1-task-matrix")


# ------------------------------------------------------------------ e2-2 accuracy against the closed forms
def fig_accuracy():
    R = {k: {f["rule"]: f for f in v["findings"]} for k, v in review.items()}
    a4 = jload(RUNS / "A4r3/workspace/elmer/output/ref-detailed/reference-check-3d.json")["cases"]
    a4s = jload(RUNS / "A4r3/workspace/elmer/output/ref-structural-static/reference-check-structural.json")["cases"]
    a5 = {c["kind"]: c for c in jload(RUNS / "A5/workspace/openems/output/reference-check-field/reference-check-field.json")["cases"]}
    a2 = jload(RUNS / "A2/workspace/ngspice/output/rc-filter/result.json")
    bw = next(m["value"] for m in a2["ngspice_measurements"] + a2["measurements"] if "3db" in m["name"].lower())
    e_bw = math.sqrt(math.sqrt(2) - 1) / (2 * math.pi * 1e3 * 1e-7)
    b1 = next(m["value"] for m in jload(RUNS / "B1/workspace/ngspice/output/regulator-b1-op-src/result.json")["measurements"] if "5v" in (m["name"] + m["how"]).lower())
    def z0(p):
        m = jload(p)
        ref = m["line"]["microstrip_reference"]
        u = ref["w_mm"] / ref["h_mm"]; er = ref["er"]
        a = 1 + math.log((u**4 + (u / 52) ** 2) / (u**4 + 0.432)) / 49 + math.log(1 + (u / 18.1) ** 3) / 18.7
        b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
        ee = (er + 1) / 2 + (er - 1) / 2 * (1 + 10 / u) ** (-a * b)
        f = 6 + (2 * math.pi - 6) * math.exp(-((30.666 / u) ** 0.7528))
        zc = 376.73 / (2 * math.pi) * math.log(f / u + math.sqrt(1 + (2 / u) ** 2)) / math.sqrt(ee)
        return abs(m["line"]["z0_ohm"]["median"] - zc) / zc * 100
    b5 = jload(RUNS / "B5r1/workspace/elmer/output/sphere-b5/sphere-b5.thermal3d.json")
    bb = b5["bodies"][0]; V = bb["volume_mm3"] * 1e-9; Rr = (3 * V / 4 / math.pi) ** (1 / 3); e5 = bb["watts"] / V * Rr**2 / 6 / bb["k_W_mK"]
    b5err = abs((bb["t_max"] - bb["t_min"]) - e5) / e5 * 100
    b9 = jload(RUNS / "B9r1/workspace/openems/output/sphere-b9-sar/sphere-b9-sar.field.json")["sar"]["absorbed_W"]
    w = 2 * math.pi * 3e8; ei = 0.5 / (w * 8.8541878128e-12); e9 = 0.25 * 9 / (42**2 + ei**2) * 4 / 3 * math.pi * 0.005**3
    b9t = jload(RUNS / "B9r1/workspace/elmer/output/sphere-b9-thermal-fine/sphere-b9-thermal-fine.thermal3d.json")["result"]["check"]["ratio"]
    bal = lambda run, rel: abs(jload(RUNS / run / rel)["result"]["check"]["ratio"] - 1) * 100
    items = [
        ("A2", "ngspice", "buffered RC bandwidth vs √(√2−1)/2πRC", abs(bw - e_bw) / e_bw * 100, 2, None),
        ("A4", "Elmer", "heated sphere, 2 mm mesh", next(c["error_pct"] for c in a4 if c["kind"] == "sphere" and c["mesh_mm"] == 2), 2, None),
        ("A4", "Elmer", "heated sphere, 1 mm mesh", next(c["error_pct"] for c in a4 if c["kind"] == "sphere" and c["mesh_mm"] == 1), 2, None),
        ("A4", "Elmer", "cantilever tip and reaction", next(c["error_pct"] for c in a4s if c["kind"] == "static"), 2, None),
        ("A5", "openEMS", "coaxial line impedance", a5["coax"]["error_pct"], 3, None),
        ("A5", "openEMS", "half-wave dipole directivity", a5["dipole"]["errors_pct"]["directivity"], 5, None),
        ("A5", "openEMS", "half-wave dipole resonance", a5["dipole"]["errors_pct"]["resonance"], 5, None),
        ("B1", "KiCAD → ngspice", "5 V rail, operating point", abs(b1 - 5) / 5 * 100, 1, None),
        ("B3", "KiCAD → openEMS", "TX trace Z0 vs Hammerstad–Jensen", z0(RUNS / "B3/workspace/openems/output/b3-tx-long/b3-tx-long.sparams.json"), 15, None),
        ("C1", "KiCAD → openEMS", "TX trace Z0 vs Hammerstad–Jensen", z0(RUNS / "C1/workspace/openems/output/regulator-c1/regulator-c1.sparams.json"), 15, None),
        ("B4", "KiCAD → Elmer", "board energy balance", bal("B4", "workspace/elmer/output/regulator-b4-thermal/regulator-b4-thermal.thermal.json"), 2, None),
        ("B7", "+FreeCAD → Elmer", "board in enclosure, energy balance", bal("B7", "workspace/elmer/output/regulator-b7-thermal/regulator-b7-thermal.thermal.json"), 2, None),
        ("B5", "FreeCAD → Elmer", "sphere centre-minus-surface rise", b5err, 5, 25),
        ("B5", "FreeCAD → Elmer", "sphere energy balance", abs(b5["result"]["check"]["ratio"] - 1) * 100, 2, None),
        ("B9", "FreeCAD → openEMS", "absorbed power vs quasi-static sphere", abs(b9 - e9) / e9 * 100, 5, None),
        ("B9", "openEMS → Elmer", "heated by the field run, energy balance", abs(b9t - 1) * 100, 2, None),
    ]
    floor = 1e-3
    fig, ax = plt.subplots(figsize=theme.size((9.2, 7.4), (4.4, 6.0)))
    for y, (task, tool, what, err, lim, unc) in enumerate(items):
        ok = err <= lim
        col = PASS if ok else FAIL
        v = max(err, floor)
        ax.plot([lim, lim], [y - 0.32, y + 0.32], color=INK, lw=1.4, zorder=2)
        ax.plot([floor, v], [y, y], color=col, lw=1.0, alpha=0.35, zorder=1)
        ax.scatter([v], [y], s=60, color=col, zorder=3, edgecolor=SURFACE, linewidth=1)
        if unc:
            ax.errorbar([v], [y], xerr=[[min(unc, v - floor)], [unc]], fmt="none", ecolor=col, elinewidth=1, capsize=2.5, zorder=2)
        lab = f"{err:.3g} %" if err >= floor else f"< {floor} %"
        ax.text(max(v + (unc or 0), lim) * 1.35, y, lab, va="center", fontsize=8.5, color=col)
    ax.set_yticks(range(len(items)), [f"{t}  {tool}: {w}" for t, tool, w, *_ in items], fontsize=8.5)
    ax.invert_yaxis()
    ax.set_xscale("log")
    ax.set_xlim(floor * 0.7, 400)
    ax.set_xlabel("error against the closed form or the balance, percent (log scale)")
    ax.grid(axis="x", which="major")
    ax.tick_params(axis="y", length=0)
    handles = [Line2D([], [], marker="o", ls="", color=PASS, label="within the pre-registered limit"), Line2D([], [], marker="o", ls="", color=FAIL, label="outside it"), Line2D([], [], marker="|", ls="", color=INK, markersize=12, label="limit")]
    ax.legend(handles=handles, loc="upper center", bbox_to_anchor=(0.5, -0.09), ncol=3)
    header(fig, "Experiment 2: how close each tool came to the textbook answer",
           "Each number is the solver's own, read from its result file; the closed forms are worked out from the task's constants. "
           "B5's error bar is the tool's 0.01 °C rounding on a 0.02 K rise. Last runs on 0.1.3 for A4, B5 and B9.", top=0.87)
    save(fig, "e2-2-accuracy")


# ------------------------------------------------------------------ e2-3 ngspice: the filter
def fig_filter():
    d = RUNS / "A2/workspace/ngspice/output/rc-filter"
    ac, tr = read_raw(d / "ac.raw"), read_raw(d / "tran.raw")
    f = np.real(ac["frequency"])
    out = [k for k in ac if k.lower() == "v(out)"][0]
    vin = [k for k in ac if k.lower() == "v(in)"][0]
    g = 20 * np.log10(np.abs(ac[out] / ac[vin]))
    R, C = 1e3, 1e-7
    fc1 = 1 / (2 * math.pi * R * C)
    gt = 20 * np.log10(1 / (1 + (f / fc1) ** 2))
    f3 = math.sqrt(math.sqrt(2) - 1) * fc1
    meas = jload(d / "result.json")
    bw = next(m["value"] for m in meas["ngspice_measurements"] + meas["measurements"] if "3db" in m["name"].lower())
    fig, (a, b) = plt.subplots(1, 2, figsize=theme.size((11, 4.2), (7.2, 3.2)), gridspec_kw={"width_ratios": [1.35, 1]})
    a.semilogx(f, gt, color=INK3, lw=4, alpha=0.35, label="closed form, two buffered poles")
    a.semilogx(f, g, color=SLOTS[0], label="ngspice AC analysis, v(out)/v(in)")
    a.axhline(-3.0103, color=INK3, lw=0.8, ls=(0, (3, 3)))
    a.axvline(f3, color=INK3, lw=0.8, ls=(0, (3, 3)))
    a.scatter([bw], [-3.0103], color=SLOTS[1], zorder=5, s=40, label=f"measured −3 dB: {bw:.2f} Hz (closed form {f3:.2f} Hz)")
    a.set_xlim(10, 1e6); a.set_ylim(-100, 3)
    a.set_xlabel("frequency, Hz"); a.set_ylabel("gain, dB"); a.set_title("AC response"); a.grid(which="both", alpha=0.6); a.legend(loc="lower left")
    t = np.real(tr["time"]); vo = np.real(tr[[k for k in tr if k.lower() == "v(out)"][0]]); vi = np.real(tr[[k for k in tr if k.lower() == "v(in)"][0]])
    tau = R * C
    b.plot(t * 1e3, vi, color=INK3, lw=1.2, label="v(in), 1 V step")
    b.plot(t * 1e3, vo, color=SLOTS[0], label="v(out)")
    b.plot(t * 1e3, 1 - np.exp(-t / tau) * (1 + t / tau), color=INK3, lw=4, alpha=0.3, label="closed form 1 − e^(−t/τ)(1 + t/τ)")
    rt = next((m for m in meas["ngspice_measurements"] + meas["measurements"] if "rise" in m["name"].lower()), None)
    b.set_xlabel("time, ms"); b.set_ylabel("volts"); b.set_title("Step response" + (f"  (10–90 % rise {rt['value'] * 1e3:.3f} ms)" if rt else "")); b.set_xlim(0, 2); b.grid(alpha=0.6); b.legend(loc="lower right")
    header(fig, "A2, ngspice alone: a two-stage RC filter with a buffer between the stages",
           "R = 1 kΩ, C = 100 nF per stage. The agent wrote the netlist and asked ngspice for both analyses and the measurements; "
           "the curves are read from ngspice's own raw output.", top=0.8)
    fig.subplots_adjust(wspace=0.25)
    save(fig, "e2-3-ngspice-filter")


# ------------------------------------------------------------------ e2-4 openEMS: the board trace
def fig_trace():
    fig, axs = plt.subplots(1, 2, figsize=theme.size((11, 4.3), (7.2, 3.2)))
    for run, p, col in [("B3", RUNS / "B3/workspace/openems/output/b3-tx-long/b3-tx-long.sparams.json", SLOTS[0]), ("C1", RUNS / "C1/workspace/openems/output/regulator-c1/regulator-c1.sparams.json", SLOTS[1])]:
        m = jload(p)
        f = np.array(m["frequencies_Hz"]) / 1e9
        s = m["s"]
        axs[0].plot(f[: len(s["S21"]["mag_dB"])], s["S21"]["mag_dB"], color=col, label=f"{run} S21")
        axs[0].plot(f[: len(s["S11"]["mag_dB"])], s["S11"]["mag_dB"], color=col, ls=(0, (4, 2)), label=f"{run} S11")
        zv = m["line"].get("z0_vs_f")
        if zv:
            axs[1].plot(np.array(zv["f_Hz"] if "f_Hz" in zv else zv.get("frequencies_Hz", f * 1e9)) / 1e9, zv["ohm"] if "ohm" in zv else zv.get("values"), color=col, label=f"{run} Z0 from the solver")
        lo, hi = m["line"]["z0_ohm"]["band_Hz"]
        axs[1].axvspan(lo / 1e9, hi / 1e9, color=col, alpha=0.08)
        axs[1].axhline(m["line"]["z0_ohm"]["median"], color=col, lw=1, ls=(0, (2, 2)))
    ref = jload(RUNS / "B3/workspace/openems/output/b3-tx-long/b3-tx-long.sparams.json")["line"]["microstrip_reference"]
    axs[1].axhline(134.7, color=INK, lw=1.2, label="closed form 134.7 Ω (Hammerstad–Jensen, zero thickness)")
    axs[1].axhline(ref["z0_ohm"], color=INK3, lw=1.2, ls=(0, (5, 2)), label=f"tool's reference {ref['z0_ohm']:.1f} Ω (with copper thickness)")
    axs[0].set_xlabel("frequency, GHz"); axs[0].set_ylabel("dB"); axs[0].set_title("S-parameters of the TX trace"); axs[0].grid(alpha=0.6); axs[0].legend(ncol=2, loc="lower right")
    axs[1].set_xlabel("frequency, GHz"); axs[1].set_ylabel("ohms"); axs[1].set_title("Characteristic impedance"); axs[1].grid(alpha=0.6); axs[1].legend(fontsize=7.5, loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=1); axs[1].set_ylim(60, 220)
    header(fig, "B3 and C1, KiCAD → openEMS: the 0.25 mm UART trace over the bottom ground pour",
           "The board the agent routed is cut out around the trace and solved by openEMS through gerber2ems. Shaded: the band the tool "
           "takes the median impedance over (dashed). Both runs are within the 15 % limit; the power check closes in both.", top=0.8)
    fig.subplots_adjust(wspace=0.25)
    save(fig, "e2-4-openems-trace")


# ------------------------------------------------------------------ e2-7 how the multi-tool runs went
FREECAD_VENDOR = {"execute_code", "create_document", "create_object", "edit_object", "delete_object", "get_objects",
                  "get_object", "get_view", "insert_part_from_library", "get_parts_list", "list_documents", "save_document"}
PLAN_TOOLS = {"set_plan", "set_stage", "TodoWrite"}


def program_of(name):
    """The program a tool call drives, or None for the plan and experience tools."""
    if name in PLAN_TOOLS or name.startswith("experience_"):
        return None
    for p in ("ngspice", "openems", "elmer", "freecad"):
        if name.startswith(p + "_"):
            return p
    if name in FREECAD_VENDOR:
        return "freecad"
    return "kicad"


def trace_events(run):
    return [json.loads(l) for l in (RUNS / run / "trace.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]


def fig_multitool():
    progs = ["kicad", "ngspice", "freecad", "openems", "elmer"]
    latest = {"B5": "B5r1", "B8": "B8r1", "B9": "B9r1"}
    tasks = ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "C1", "C2"]
    led = {r["run"]: r for r in ledger}
    fig, (a, b) = plt.subplots(2, 1, figsize=theme.size((10, 7.6), (6.8, 6.6)), gridspec_kw={"height_ratios": [1.6, 1]})
    # (a) tool calls per program, per task
    for i, task in enumerate(tasks):
        run = latest.get(task, task)
        calls = [program_of(e["call"]["name"]) for e in trace_events(run) if e["type"] == "tool_call"]
        left = 0
        for pg in progs:
            n = sum(c == pg for c in calls)
            if n:
                a.barh(i, n, left=left, color=theme.PROGRAM[pg], height=0.64, edgecolor=SURFACE, linewidth=0.8)
                left += n
        ok = review[task]["review_pass"]
        a.text(left + 1.5, i, f"{led[run]['run_ms'] / 60000:.1f} min" + ("" if ok else "  · fail"), va="center", fontsize=8,
               color=INK2 if ok else theme.FAIL)
    a.set_yticks(range(len(tasks)), [latest.get(t, t) for t in tasks]); a.invert_yaxis(); a.tick_params(axis="y", length=0)
    a.set_xlabel("tool calls, by program (plan and stage calls left out)"); a.grid(axis="x"); a.set_xlim(0, 112)
    a.set_title("(a) Tool calls in each multi-program task", loc="left")
    a.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=theme.PROGRAM[pg]) for pg in progs],
             labels=[theme.PROGRAM_NAME[pg] for pg in progs], ncol=5, loc="upper center", bbox_to_anchor=(0.5, -0.16), handlelength=1.2)
    # (b) C1, call by call, with the agent's own stage markers
    ev = trace_events("C1"); k = 0; stage_at = []
    for e in ev:
        if e["type"] != "tool_call":
            continue
        nm = e["call"]["name"]
        if nm == "set_stage" and e["call"]["input"].get("status") == "running":
            stage_at.append((k, e["call"]["input"]["id"]))
        pg = program_of(nm)
        if pg:
            b.add_patch(plt.Rectangle((k, 0), 0.9, 1, color=theme.PROGRAM[pg], lw=0)); k += 1
    # Stage labels on stacked levels: each goes on the lowest level whose last label has ended,
    # with a dashed leader down to the strip, so no two labels can overlap.
    per_char = 1.15 * k / 81  # label width in call units, measured at this figure's width
    level_end, levels = [], []
    for x, sid in stage_at:
        w = per_char * len(sid) + 1.2
        lv = next((i for i, e in enumerate(level_end) if e <= x), len(level_end))
        if lv == len(level_end):
            level_end.append(0)
        level_end[lv] = x + w; levels.append(lv)
    for (x, sid), lv in zip(stage_at, levels):
        y = 1.18 + 0.36 * lv
        b.plot([x, x], [0, y - 0.04], color=INK3, lw=0.7, ls=(0, (2, 2)), zorder=1)
        b.text(x + 0.25, y, sid, fontsize=7.5, color=INK2, va="center", ha="left", zorder=3,
               bbox=dict(boxstyle="square,pad=0.15", fc=SURFACE, ec="none"))  # hides any leader behind it
    b.set_xlim(0, k); b.set_ylim(0, 1.18 + 0.36 * max(levels) + 0.25); b.set_yticks([])
    for s in ("left",):
        b.spines[s].set_visible(False)
    b.set_xlabel("tool call number in C1 (the agent's stage markers dashed)")
    b.set_title("(b) The C1 run through all five programs, call by call", loc="left", pad=4)
    header(fig, "Experiment 2: how the runs across programs went",
           "Each bar is one task's run, split by the program each tool call drove. KiCad work dominates every task that builds a board; "
           "the hand-offs to ngspice, FreeCAD, openEMS and Elmer take a few calls each.", top=0.86)
    fig.subplots_adjust(hspace=0.55 if PAPER else 0.5)
    save(fig, "e2-7-multi-tool")


# ------------------------------------------------------------------ e2-8 C1: the files between the programs
def fig_c1_flow():
    """The C1 run as the files that passed between programs, each program with its simulated result.
    The edges are the hand-offs the system prompt defines and the C1 trace shows; the numbers are
    from the run's result files. Laid out on a grid so no arrow crosses a box."""
    from matplotlib.patches import FancyBboxPatch
    fig, ax = plt.subplots(figsize=theme.size((10, 4.8), (6.8, 3.6)))
    ax.set_xlim(0, 13.4); ax.set_ylim(0, 6); ax.axis("off")
    W, H = 2.7, 1.25
    box = {  # centre x, centre y, title, result
        "kicad": (1.45, 3.0, "KiCad", "schematic, board\n0 DRC violations"),
        "ngspice": (6.7, 5.15, "ngspice", "5 V rail: 4.9999 V"),
        "freecad": (6.7, 3.0, "FreeCAD", "box 48 x 38 x 19.5 mm\nfit check: 2.0 mm"),
        "openems": (6.7, 0.75, "openEMS", "trace Z0: 118.5 ohm"),
        "elmer": (11.95, 3.0, "Elmer", "U1: 138.7 °C\nbalance 1.00"),
    }
    for k, (x, y, title, res) in box.items():
        ax.add_patch(FancyBboxPatch((x - W / 2, y - H / 2), W, H, boxstyle="round,pad=0.02,rounding_size=0.12",
                                    fc=SURFACE, ec=theme.PROGRAM[k], lw=1.6, zorder=2))
        ax.text(x, y + 0.3, title, ha="center", va="center", fontsize=9, fontweight="bold", color=theme.PROGRAM[k], zorder=3)
        ax.text(x, y - 0.2, res, ha="center", va="center", fontsize=6.2, color=INK2, zorder=3, linespacing=1.15)
    L, R = lambda k: box[k][0] - W / 2, lambda k: box[k][0] + W / 2
    T, B = lambda k: box[k][1] + H / 2, lambda k: box[k][1] - H / 2
    style = dict(arrowstyle="-|>", color=INK3, lw=1.1, shrinkA=0, shrinkB=1)
    def label(x, y, s):
        ax.text(x, y, s, ha="center", va="center", fontsize=6.8, color=INK2, zorder=4, bbox=dict(boxstyle="round,pad=0.12", fc=SURFACE, ec="none"))
    xk = R("kicad")
    # KiCad schematic -> ngspice (elbow: up, then right)
    ax.plot([xk - 0.5, xk - 0.5], [T("kicad"), box["ngspice"][1]], color=INK3, lw=1.1, zorder=1)
    ax.annotate("", xy=(L("ngspice"), box["ngspice"][1]), xytext=(xk - 0.5, box["ngspice"][1]), arrowprops=style, zorder=1)
    label((xk - 0.5 + L("ngspice")) / 2 + 0.2, box["ngspice"][1] + 0.42, "netlist from\nthe schematic")
    # KiCad board -> FreeCAD
    ax.annotate("", xy=(L("freecad"), 3.0), xytext=(xk, 3.0), arrowprops=style, zorder=1)
    label((xk + L("freecad")) / 2, 3.42, "board as\nSTEP")
    # KiCad board -> openEMS (elbow: down, then right)
    ax.plot([xk - 0.5, xk - 0.5], [B("kicad"), box["openems"][1]], color=INK3, lw=1.1, zorder=1)
    ax.annotate("", xy=(L("openems"), box["openems"][1]), xytext=(xk - 0.5, box["openems"][1]), arrowprops=style, zorder=1)
    label((xk - 0.5 + L("openems")) / 2 + 0.2, box["openems"][1] + 0.42, "board file\n(.kicad_pcb)")
    # KiCad board -> Elmer, through the channel between FreeCAD and openEMS
    ych = (B("freecad") + T("openems")) / 2
    ax.plot([xk - 0.5, box["elmer"][0]], [ych, ych], color=INK3, lw=1.1, zorder=1)
    ax.annotate("", xy=(box["elmer"][0], B("elmer")), xytext=(box["elmer"][0], ych), arrowprops=style, zorder=1)
    label((R("openems") + box["elmer"][0]) / 2, ych, "board file (.kicad_pcb)")
    # FreeCAD enclosure -> Elmer
    ax.annotate("", xy=(L("elmer"), 3.0), xytext=(R("freecad"), 3.0), arrowprops=style, zorder=1)
    label((R("freecad") + L("elmer")) / 2, 3.42, "enclosure\nSTEP")
    header(fig, "C1: the files that passed between the five programs",
           "Every arrow is a file one program wrote and the next one read; no person copied or converted a file. Results are simulated.", top=0.86)
    save(fig, "e2-8-c1-flow")


# ------------------------------------------------------------------ e2-5 openEMS: the waveguide
def fig_waveguide():
    fig, ax = plt.subplots(figsize=theme.size((8.5, 4.2), (6.8, 3.6)))
    for name, col, lab, lw, z in [("wr90-b6-zref", SLOTS[1], "the agent's second run (fixed reference impedance; power check failed)", 1.6, 2), ("wr90-b6", SLOTS[0], "main run (TE10 ports with the guide's own mode impedance); undefined below cutoff", 3.2, 3)]:
        m = jload(RUNS / f"B6/workspace/openems/output/{name}/{name}.field.json")
        f = np.array(m["frequencies_Hz"]) / 1e9
        s = np.array([np.nan if v is None else v for v in m["s"]["S21"]["mag_dB"]], dtype=float)
        ax.plot(f[: len(s)], s, color=col, label=lab, lw=lw, zorder=z)
    ax.axvline(6.557, color=INK, lw=1.2, ls=(0, (3, 3)))
    ax.text(6.62, -6.5, "TE10 cutoff\nc/2a = 6.557 GHz", fontsize=8.5, color=INK, va="top")
    ax.axhline(-3, color=INK3, lw=0.8)
    ax.set_xlabel("frequency, GHz"); ax.set_ylabel("S21, dB"); ax.set_ylim(-30, 2); ax.set_xlim(4, 10); ax.grid(alpha=0.6); ax.legend(loc="lower right")
    header(fig, "B6, FreeCAD → openEMS: a WR-90 section built in FreeCAD, solved in openEMS",
           "In the main run S21 is undefined below cutoff (the mode impedance is imaginary there) and −0.1 dB just above it, so there "
           "is no −3 dB crossing to read: the task fails its rule though the edge sits at 6.55 GHz.", top=0.78)
    save(fig, "e2-5-openems-waveguide")


# ------------------------------------------------------------------ e2-6 Elmer: the board in free air and in its box
def fig_thermal():
    sets = [("B4", "free air", RUNS / "B4/workspace/elmer/output/regulator-b4-thermal/regulator-b4-thermal.thermal.json"),
            ("B7", "inside the FreeCAD enclosure", RUNS / "B7/workspace/elmer/output/regulator-b7-thermal/regulator-b7-thermal.thermal.json")]
    data = []
    for run, lab, p in sets:
        m = jload(p)
        r = m["rasters"]["top"]
        a = np.array(r["values"], dtype=float).reshape(r["ny"], r["nx"])
        data.append((run, lab, m, r, a))
    vmin = min(d[4].min() for d in data); vmax = max(d[4].max() for d in data)
    fig, axs = plt.subplots(1, 2, figsize=theme.size((12, 4.6), (7.4, 3.4)))
    for ax, (run, lab, m, r, a) in zip(axs, data):
        ext = [r["x0"], r["x0"] + r["nx"] * r["cell"], r["y0"] + r["ny"] * r["cell"], r["y0"]]
        im = ax.imshow(a, cmap=HEAT, vmin=vmin, vmax=vmax, extent=ext, interpolation="bilinear")
        for c in m["components"]:
            ax.add_patch(plt.Rectangle((c["x"] - c["w"] / 2, c["y"] - c["h"] / 2), c["w"], c["h"], fill=False, ec=SURFACE if c["watts"] > 0.1 else "#ffffffaa", lw=0.8))
            if c["watts"] > 0:
                ax.text(c["x"], c["y"] - c["h"] / 2 - 0.6, c["ref"], color="white", ha="center", va="bottom", fontsize=8, fontweight="bold")
        res = m["result"]
        ax.plot(res["hot_x"], res["hot_y"], marker="+", color="white", ms=10, mew=1.5)
        enc = m["environment"].get("enclosure")
        ax.set_title(f"{run}, {lab}: hottest {res['t_max']:.1f} °C on {res['hot_component']}" + (f"\nenclosure measured from {Path(enc['measured']['file']).name}" if enc and enc.get("measured") else "\n"), fontsize=10)
        ax.set_xlabel("mm"); ax.set_ylabel("mm")
        for s in ax.spines.values():
            s.set_visible(False)
    fig.subplots_adjust(right=0.88, wspace=0.18)
    cax = fig.add_axes([0.905, 0.14, 0.014, 0.6])
    cb = fig.colorbar(im, cax=cax)
    cb.set_label("top copper temperature, °C")
    header(fig, "B4 and B7, KiCAD (→ FreeCAD) → Elmer: the regulator board's top side, 0.7 W in U1 and 10 mW in D1",
           "Both boards were routed by the agent in their own runs. In B7 the enclosure FreeCAD built is measured from its STEP file and "
           "the still air inside it warms by 37.7 K. Energy balance 1.00 in both.", top=0.8)
    save(fig, "e2-6-elmer-board")


if __name__ == "__main__":
    fig_matrix()
    fig_accuracy()
    fig_filter()
    fig_trace()
    fig_waveguide()
    fig_thermal()
    fig_multitool()
    fig_c1_flow()
