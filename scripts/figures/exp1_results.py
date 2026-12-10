"""Figures of experiment 1's results, from the ledger, the check files and the library snapshots.

    .venv/Scripts/python scripts/figures/exp1_results.py     writes results/figures/e1-*.png (300 dpi) and *.svg

The design figures (fig1 to fig9) come from scripts/exp1/figures.py and are not touched here.
Colors as there: train blue, without experience orange, with experience green.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.lines import Line2D

ROOT = Path(__file__).resolve().parents[2]
EXP = ROOT / "experiments" / "exp1"
OUT = ROOT / "results" / "figures"
OUT.mkdir(parents=True, exist_ok=True)
SLOTS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"]
SURFACE, INK, INK2, INK3, GRID = "#fcfcfb", "#0b0b0b", "#52514e", "#8a8984", "#e8e7e3"
C = {"train": SLOTS[0], "base": SLOTS[1], "experience": SLOTS[2]}
NAME = {"train": "training", "base": "without experience", "experience": "with experience"}
TICK = {"train": "training", "base": "without\nexperience", "experience": "with\nexperience"}
mpl.rcParams.update({
    "font.family": "DejaVu Sans", "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2, "axes.edgecolor": GRID,
    "axes.linewidth": 1, "grid.color": GRID, "grid.linewidth": 0.8, "axes.titlesize": 11, "axes.titleweight": "bold",
    "axes.titlelocation": "left", "axes.labelsize": 10, "xtick.labelsize": 9, "ytick.labelsize": 9, "legend.fontsize": 8.5,
    "legend.frameon": False, "axes.spines.top": False, "axes.spines.right": False, "svg.fonttype": "none",
})


def header(fig, title, text, top=0.86):
    fig.suptitle(title, x=0.01, y=0.995, ha="left", va="top", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.94, text, color=INK2, fontsize=9.5, ha="left", va="top", wrap=True)
    fig.subplots_adjust(top=top)


def save(fig, name):
    fig.savefig(OUT / f"{name}.png", dpi=300, bbox_inches="tight")
    fig.savefig(OUT / f"{name}.svg", bbox_inches="tight")
    plt.close(fig)
    print("wrote", name)


rows = [json.loads(l) for l in (EXP / "ledger.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
test = [r for r in rows if r["condition"] != "train"]
cases = sorted({r["case"] for r in test})
frac = lambda r: r["checks_passed"] / r["checks_total"]
is_repeat = lambda r: re.search(r"-\d+$", r["run"]) is not None
# runs[case][condition] = [pass 1 run, pass 2 run, ...], in pass order
runs = {c: {k: sorted([r for r in test if r["case"] == c and r["condition"] == k], key=lambda r: (is_repeat(r), r["run"])) for k in ("base", "experience")} for c in cases}
NPASS = min(len(v) for c in cases for v in runs[c].values())
full_share = lambda rs: sum(r["outcome"] == "full" for r in rs) / len(rs)
check_share = lambda rs: sum(frac(r) for r in rs) / len(rs)


def exact_wilcoxon(d):
    """Exact Wilcoxon signed-rank on paired differences, mid-ranks for ties; returns (n, W+, two-sided p)."""
    nz = [x for x in d if abs(x) > 1e-12]; n = len(nz); a = [abs(x) for x in nz]
    order = sorted(range(n), key=lambda i: a[i]); rk = [0.0] * n; i = 0
    while i < n:
        j = i
        while j + 1 < n and abs(a[order[j + 1]] - a[order[i]]) < 1e-12: j += 1
        for k in range(i, j + 1): rk[order[k]] = (i + j) / 2 + 1
        i = j + 1
    w = sum(rk[i] for i in range(n) if nz[i] > 0); ge = le = 0
    for m in range(2 ** n):
        s = sum(rk[i] for i in range(n) if m >> i & 1)
        ge += s >= w - 1e-9; le += s <= w + 1e-9
    return n, w, min(1.0, 2 * min(ge, le) / 2 ** n)


def checks(run):
    return json.loads((EXP / "runs" / run / "check.json").read_text(encoding="utf-8"))


# ------------------------------------------------------------------ e1-1 the paired result
def fig_pairs():
    es = {c: full_share(runs[c]["experience"]) for c in cases}; bs = {c: full_share(runs[c]["base"]) for c in cases}
    order = sorted(cases, key=lambda c: (es[c] - bs[c], es[c], check_share(runs[c]["experience"]) - check_share(runs[c]["base"])), reverse=True)
    fig, ax = plt.subplots(figsize=(10.5, 8.2))
    offs = {"experience": [-0.27, -0.11], "base": [0.11, 0.27]}
    for y, c in enumerate(order):
        allv = [frac(r) * 100 for k in ("experience", "base") for r in runs[c][k]]
        ax.plot([min(allv), max(allv)], [y, y], color=GRID, lw=3, zorder=1)
        for k in ("experience", "base"):
            for p, r in enumerate(runs[c][k]):
                full = r["outcome"] == "full"
                ax.scatter([frac(r) * 100], [y + offs[k][p]], s=70, zorder=3, marker="o" if p == 0 else "D",
                           color=C[k] if full else SURFACE, edgecolor=C[k], linewidth=1.8)
        d = es[c] - bs[c]
        tag = f"full: with {sum(r['outcome'] == 'full' for r in runs[c]['experience'])}/{NPASS}, without {sum(r['outcome'] == 'full' for r in runs[c]['base'])}/{NPASS}"
        ax.text(101.5, y, tag, va="center", fontsize=8.5, color=C["experience"] if d > 0 else (C["base"] if d < 0 else INK2), fontweight="bold" if d else "normal")
    ax.set_yticks(range(len(order)), order)
    ax.invert_yaxis()
    ax.set_xlim(50, 100.8)
    ax.set_xlabel("acceptance checks passed, percent")
    ax.grid(axis="x")
    ax.tick_params(axis="y", length=0)
    hs = [Line2D([], [], marker="o", ls="", color=C["experience"], markersize=8, label="with experience, full"),
          Line2D([], [], marker="o", ls="", markerfacecolor=SURFACE, markeredgecolor=C["experience"], markeredgewidth=2, markersize=8, label="with experience, partial"),
          Line2D([], [], marker="o", ls="", color=C["base"], markersize=8, label="without, full"),
          Line2D([], [], marker="o", ls="", markerfacecolor=SURFACE, markeredgecolor=C["base"], markeredgewidth=2, markersize=8, label="without, partial"),
          Line2D([], [], marker="o", ls="", color=INK3, markersize=7, label="circle: pass 1"),
          Line2D([], [], marker="D", ls="", color=INK3, markersize=6, label="diamond: pass 2")]
    ax.legend(handles=hs, loc="upper center", bbox_to_anchor=(0.45, -0.07), ncol=3)
    n, w, p = exact_wilcoxon([es[c] - bs[c] for c in cases])
    ef = sum(r["outcome"] == "full" for c in cases for r in runs[c]["experience"]); bf = sum(r["outcome"] == "full" for c in cases for r in runs[c]["base"])
    better = sum(es[c] > bs[c] for c in cases); worse = sum(es[c] < bs[c] for c in cases)
    header(fig, f"Experiment 1: the same 15 unseen boards, with and without the experience library, {NPASS} passes",
           f"Filled: every mandatory check passed (full). Upper pair of marks with experience, lower pair without. With experience {ef} of {15 * NPASS} runs full, "
           f"without {bf} of {15 * NPASS}. The share of full runs was higher with experience in {better} cases and lower in {worse} "
           f"(exact Wilcoxon signed-rank, W+ = {w:g}, two-sided p = {p:.3f}).", top=0.88)
    save(fig, "e1-1-paired-outcomes")


# ------------------------------------------------------------------ e1-2 the summary per condition
def fig_summary():
    conds = ["train", "base", "experience"]
    full = [sum(r["outcome"] == "full" for r in rows if r["condition"] == c) for c in conds]
    cp = [sum(r["checks_passed"] for r in rows if r["condition"] == c) / sum(r["checks_total"] for r in rows if r["condition"] == c) * 100 for c in conds]
    mins = [[r["run_ms"] / 60000 for r in rows if r["condition"] == c] for c in conds]
    usd = [[r["usd"] for r in rows if r["condition"] == c and r["usd"] is not None] for c in conds]
    timeouts = [r["run"] for r in rows if r["usd"] is None]
    nrun = [sum(r["condition"] == c for r in rows) for c in conds]
    rate = [100 * f / n for f, n in zip(full, nrun)]
    fig, axs = plt.subplots(1, 4, figsize=(13, 3.8))
    for ax, vals, title, labels, lo in [(axs[0], rate, "full boards, % of runs", [f"{f} of {n}" for f, n in zip(full, nrun)], 0),
                                        (axs[1], cp, "checks passed, %", [f"{v:.1f} %" for v in cp], 70)]:
        ax.bar(range(3), vals, color=[C[c] for c in conds], width=0.62)
        for i, v in enumerate(vals):
            ax.text(i, v + 1.5, labels[i], ha="center", va="bottom", fontsize=9.5, fontweight="bold")
        ax.set_xticks(range(3), [TICK[c] for c in conds], fontsize=8.5)
        ax.set_title(title); ax.set_ylim(lo, 100 if lo else 70); ax.grid(axis="y")
    for ax, data, title in [(axs[2], mins, "minutes per run"), (axs[3], usd, "dollars per run (reported)")]:
        for i, d in enumerate(data):
            x = np.random.default_rng(i).normal(i, 0.07, len(d))
            ax.scatter(x, d, s=22, color=C[conds[i]], alpha=0.75, edgecolor="none")
            ax.plot([i - 0.25, i + 0.25], [np.median(d)] * 2, color=INK, lw=2)
            ax.text(i + 0.28, np.median(d), f"{np.median(d):.0f}" if "min" in title else f"${np.median(d):.2f}", va="center", fontsize=8.5)
        ax.set_xticks(range(3), [TICK[c] for c in conds], fontsize=8.5); ax.set_title(title); ax.grid(axis="y")
    header(fig, "Experiment 1 by condition: outcome, checks, time and cost",
           f"{len(rows)} runs on one laptop, Opus 5.5 through the installed IDE: 15 training runs, and the 30 test runs twice. Black bars mark the median. "
           f"{len(timeouts)} runs hit the 90-minute clock ({', '.join(timeouts)}) and reported no cost; they are left out of the dollar panel.", top=0.78)
    fig.subplots_adjust(wspace=0.32)
    save(fig, "e1-2-by-condition")


# ------------------------------------------------------------------ e1-3 the library grown in training
def fig_library():
    tr = [r for r in rows if r["condition"] == "train"]
    rules, chars = [], []
    for r in tr:
        p = EXP / "library" / f"after-{r['run']}" / "kicad" / "PITFALLS.md"
        t = p.read_text(encoding="utf-8") if p.exists() else ""
        rules.append(len(re.findall(r"^\*\*R\d+\*\*", t, re.M)))
        chars.append(len(t))
    fig, ax = plt.subplots(figsize=(10, 4.2))
    x = np.arange(len(tr))
    ax.bar(x, rules, color=C["train"], alpha=0.25, width=0.7, label="rules in PITFALLS.md after the run")
    for i, r in enumerate(tr):
        full = r["outcome"] == "full"
        ax.scatter([i], [rules[i]], s=70, zorder=3, color=C["train"] if full else SURFACE, edgecolor=C["train"], linewidth=2)
        ax.text(i, rules[i] + 1.2, str(rules[i]), ha="center", fontsize=8.5)
    ax2 = ax.twinx()
    ax2.plot(x, np.array(chars) / 1000, color=INK3, lw=1.5, marker="s", ms=3, label="characters, thousands")
    for lim, lab in [(24, "0.1.0 prompt cut, 24k"), (100, None)]:
        if lim < max(chars) / 1000 * 1.3:
            ax2.axhline(lim, color=INK3, lw=0.8, ls=(0, (3, 3)))
            ax2.text(-0.4, lim + 0.6, lab, ha="left", fontsize=8, color=INK3)
    ax2.set_ylabel("library size, thousand characters"); ax2.spines["right"].set_visible(True); ax2.set_ylim(0, max(chars) / 1000 * 1.25)
    ax.set_xticks(x, [f"{r['run']}" for r in tr]); ax.set_ylabel("rules"); ax.set_ylim(0, max(rules) * 1.25); ax.grid(axis="y")
    hs = [Line2D([], [], marker="o", ls="", color=C["train"], label="training run full"), Line2D([], [], marker="o", ls="", markerfacecolor=SURFACE, markeredgecolor=C["train"], markeredgewidth=2, label="training run partial"), Line2D([], [], color=INK3, marker="s", ms=3, label="library characters")]
    ax.legend(handles=hs, loc="upper left")
    header(fig, "Experiment 1, training: the experience library the agent wrote for itself",
           "After each of the 15 training boards the agent recorded what it learned. The frozen library (53 rules, hash a0efe12cf4bf) "
           "is what the 15 runs with experience read. The test runs ran on 0.1.2, which carries the whole library in the prompt.", top=0.8)
    save(fig, "e1-3-library-growth")


# ------------------------------------------------------------------ e1-4 what failed
def fig_failures():
    kinds = [("drc_no_unconnected", "unconnected pads"), ("drc_no_violations", "DRC violations"), ("erc_no_errors", "ERC errors"),
             ("export_gerbers", "missing gerbers"), ("export_drill", "missing drill file"), ("export_schematic_pdf", "missing schematic PDF"), ("spec_outline_max_mm", "board outline too large")]
    conds = ["train", "base", "experience"]
    nrun = {c: sum(r["condition"] == c for r in rows) for c in conds}
    cnt = {c: [100 * sum(1 for r in rows if r["condition"] == c and k in (r["mandatory_failed"] or [])) / nrun[c] for k, _ in kinds] for c in conds}
    raw = {c: [sum(1 for r in rows if r["condition"] == c and k in (r["mandatory_failed"] or [])) for k, _ in kinds] for c in conds}
    noexp = [r["run"] for r in rows if {"export_gerbers", "export_drill", "export_schematic_pdf"} & set(r["mandatory_failed"] or [])]
    fig, ax = plt.subplots(figsize=(9.5, 4.4))
    y = np.arange(len(kinds)); h = 0.26
    for i, c in enumerate(conds):
        ax.barh(y + (i - 1) * h, cnt[c], height=h, color=C[c], label=f"{NAME[c]} ({nrun[c]} runs)")
        for j, v in enumerate(cnt[c]):
            if v:
                ax.text(v + 0.6, y[j] + (i - 1) * h, f"{raw[c][j]}", va="center", fontsize=8)
    ax.set_yticks(y, [l for _, l in kinds]); ax.invert_yaxis(); ax.set_xlabel("percent of runs failing this mandatory check"); ax.grid(axis="x"); ax.legend(loc="lower right")
    ax.tick_params(axis="y", length=0)
    header(fig, "Experiment 1: why the partial boards were partial",
           "Each bar is the share of runs in which a mandatory check failed, with the count at its end; a run can fail several. Unconnected pads and design-rule "
           f"violations dominate. The IDE's own design-rule check does not report unconnected pads, so the agent checks them by hand. Runs missing an export: {', '.join(noexp)}.", top=0.8)
    save(fig, "e1-4-failure-kinds")


# ------------------------------------------------------------------ e1-5 the price of experience
def fig_cost():
    fig, axs = plt.subplots(1, 2, figsize=(10.5, 4.6))
    for ax, key, lab, f in [(axs[0], "run_ms", "minutes", lambda v: v / 60000), (axs[1], "usd", "dollars (reported)", lambda v: v)]:
        mean_of = lambda rs: None if any(r[key] is None for r in rs) else sum(f(r[key]) for r in rs) / len(rs)
        pts = [(mean_of(runs[c]["base"]), mean_of(runs[c]["experience"]), c) for c in cases if mean_of(runs[c]["base"]) is not None and mean_of(runs[c]["experience"]) is not None]
        m = max(max(a, b) for a, b, _ in pts) * 1.08
        ax.plot([0, m], [0, m], color=INK3, lw=0.8, ls=(0, (3, 3)))
        for a, b, c in pts:
            share = full_share(runs[c]["experience"])
            ax.scatter([a], [b], s=55, color=C["experience"] if share == 1 else (mpl.colors.to_hex(np.array(mpl.colors.to_rgb(C["experience"])) * 0.45 + 0.55) if share else SURFACE), edgecolor=C["experience"], linewidth=1.6, zorder=3)
        ax.set_xlim(0, m); ax.set_ylim(0, m); ax.set_aspect("equal")
        ax.set_xlabel(f"without experience, {lab}"); ax.set_ylabel(f"with experience, {lab}"); ax.grid()
        ax.text(m * 0.04, m * 0.93, "above the line: experience took more", fontsize=8, color=INK3)
    med = {k: np.median([r["run_ms"] / 60000 for c in cases for r in runs[c][k]]) for k in ("experience", "base")}
    left = [c for c in cases if any(r["usd"] is None for k in ("experience", "base") for r in runs[c][k])]
    header(fig, f"Experiment 1: what the experience cost, case by case (mean of {NPASS} passes)",
           f"Each dot is one test case. Fill: solid when every run with experience was full, light when some were, hollow when none. "
           f"Median minutes per run: {med['experience']:.0f} with experience, {med['base']:.0f} without. "
           f"Left out of the dollar panel (a run timed out without a cost): {', '.join(left)}.", top=0.8)
    fig.subplots_adjust(wspace=0.3)
    save(fig, "e1-5-cost-paired")


if __name__ == "__main__":
    fig_pairs()
    fig_summary()
    fig_library()
    fig_failures()
    fig_cost()
