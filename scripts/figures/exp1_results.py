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
pair = {c: {r["condition"]: r for r in test if r["case"] == c} for c in cases}
frac = lambda r: r["checks_passed"] / r["checks_total"]


def checks(run):
    return json.loads((EXP / "runs" / run / "check.json").read_text(encoding="utf-8"))


# ------------------------------------------------------------------ e1-1 the paired result
def fig_pairs():
    order = sorted(cases, key=lambda c: (-(pair[c]["experience"]["outcome"] == "full") + (pair[c]["base"]["outcome"] == "full") * 0.5, frac(pair[c]["experience"]) - frac(pair[c]["base"])), reverse=False)
    order = sorted(cases, key=lambda c: ((pair[c]["experience"]["outcome"] == "full") * 2 + (pair[c]["base"]["outcome"] == "full"), frac(pair[c]["experience"]) - frac(pair[c]["base"])), reverse=True)
    fig, ax = plt.subplots(figsize=(9.5, 7.2))
    for y, c in enumerate(order):
        e, b = pair[c]["experience"], pair[c]["base"]
        ax.plot([frac(b) * 100, frac(e) * 100], [y, y], color=GRID, lw=3, zorder=1)
        for r, cond, dy in [(b, "base", 0.14), (e, "experience", -0.14)]:
            full = r["outcome"] == "full"
            ax.scatter([frac(r) * 100], [y + dy], s=120, zorder=3, color=C[cond] if full else SURFACE, edgecolor=C[cond], linewidth=2)
        tag = "only with experience full" if e["outcome"] == "full" and b["outcome"] != "full" else ("both full" if e["outcome"] == "full" else ("neither full" if b["outcome"] != "full" else "only without full"))
        ax.text(101.5, y, f"{e['run']} / {b['run']}   {tag}", va="center", fontsize=8.5, color=C["experience"] if tag.startswith("only with") else INK2)
    ax.set_yticks(range(len(order)), order)
    ax.invert_yaxis()
    ax.set_xlim(50, 100.8)
    ax.set_xlabel("acceptance checks passed, percent")
    ax.grid(axis="x")
    ax.tick_params(axis="y", length=0)
    hs = [Line2D([], [], marker="o", ls="", color=C["experience"], markersize=9, label="with experience, full"),
          Line2D([], [], marker="o", ls="", markerfacecolor=SURFACE, markeredgecolor=C["experience"], markeredgewidth=2, markersize=9, label="with experience, partial"),
          Line2D([], [], marker="o", ls="", color=C["base"], markersize=9, label="without, full"),
          Line2D([], [], marker="o", ls="", markerfacecolor=SURFACE, markeredgecolor=C["base"], markeredgewidth=2, markersize=9, label="without, partial")]
    ax.legend(handles=hs, loc="upper center", bbox_to_anchor=(0.45, -0.08), ncol=4)
    header(fig, "Experiment 1: the same 15 unseen boards, with and without the experience library",
           "Filled: every mandatory check passed (full); upper dot with experience, lower without. With experience 8 of 15 full, without 3 of 15; in 5 cases only the run with "
           "experience was full and in none only the run without (exact sign test, one-sided p = 0.031, two-sided p = 0.0625).", top=0.87)
    save(fig, "e1-1-paired-outcomes")


# ------------------------------------------------------------------ e1-2 the summary per condition
def fig_summary():
    conds = ["train", "base", "experience"]
    full = [sum(r["outcome"] == "full" for r in rows if r["condition"] == c) for c in conds]
    cp = [sum(r["checks_passed"] for r in rows if r["condition"] == c) / sum(r["checks_total"] for r in rows if r["condition"] == c) * 100 for c in conds]
    mins = [[r["run_ms"] / 60000 for r in rows if r["condition"] == c] for c in conds]
    usd = [[r["usd"] for r in rows if r["condition"] == c and r["usd"] is not None] for c in conds]
    fig, axs = plt.subplots(1, 4, figsize=(13, 3.8))
    for ax, vals, title, fmt, lim in [(axs[0], full, "full boards of 15", "{:.0f}", 15), (axs[1], cp, "checks passed, %", "{:.1f} %", 100)]:
        bars = ax.bar(range(3), vals, color=[C[c] for c in conds], width=0.62)
        for i, v in enumerate(vals):
            ax.text(i, v + lim * 0.015, fmt.format(v), ha="center", va="bottom", fontsize=9.5, fontweight="bold")
        ax.set_xticks(range(3), [TICK[c] for c in conds], fontsize=8.5)
        ax.set_title(title); ax.set_ylim(0 if lim == 15 else 70, 16 if lim == 15 else 100); ax.grid(axis="y")
    for ax, data, title in [(axs[2], mins, "minutes per run"), (axs[3], usd, "dollars per run (reported)")]:
        for i, d in enumerate(data):
            x = np.random.default_rng(i).normal(i, 0.07, len(d))
            ax.scatter(x, d, s=22, color=C[conds[i]], alpha=0.75, edgecolor="none")
            ax.plot([i - 0.25, i + 0.25], [np.median(d)] * 2, color=INK, lw=2)
            ax.text(i + 0.28, np.median(d), f"{np.median(d):.0f}" if "min" in title else f"${np.median(d):.2f}", va="center", fontsize=8.5)
        ax.set_xticks(range(3), [TICK[c] for c in conds], fontsize=8.5); ax.set_title(title); ax.grid(axis="y")
    header(fig, "Experiment 1 by condition: outcome, checks, time and cost",
           "45 runs on one laptop, Opus 5.5 through the installed IDE. Black bars mark the median. Two runs hit the 90-minute clock "
           "(T14, B12) and reported no cost; they are left out of the dollar panel.", top=0.78)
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
    cnt = {c: [sum(1 for r in rows if r["condition"] == c and k in (r["mandatory_failed"] or [])) for k, _ in kinds] for c in conds}
    fig, ax = plt.subplots(figsize=(9.5, 4.4))
    y = np.arange(len(kinds)); h = 0.26
    for i, c in enumerate(conds):
        ax.barh(y + (i - 1) * h, cnt[c], height=h, color=C[c], label=NAME[c])
        for j, v in enumerate(cnt[c]):
            if v:
                ax.text(v + 0.1, y[j] + (i - 1) * h, str(v), va="center", fontsize=8)
    ax.set_yticks(y, [l for _, l in kinds]); ax.invert_yaxis(); ax.set_xlabel("runs failing this mandatory check (of 15 per condition)"); ax.grid(axis="x"); ax.legend(loc="lower right")
    ax.tick_params(axis="y", length=0)
    header(fig, "Experiment 1: why the partial boards were partial",
           "Each bar counts the runs in which a mandatory check failed; a run can fail several. Unconnected pads and design-rule "
           "violations dominate. Missing exports come from the two runs that hit the 90-minute clock (T14, B12) and two that stopped before exporting (T10 gerbers, B02 all three).", top=0.8)
    save(fig, "e1-4-failure-kinds")


# ------------------------------------------------------------------ e1-5 the price of experience
def fig_cost():
    fig, axs = plt.subplots(1, 2, figsize=(10.5, 4.6))
    for ax, key, lab, f in [(axs[0], "run_ms", "minutes", lambda v: v / 60000), (axs[1], "usd", "dollars (reported)", lambda v: v)]:
        pts = [(f(pair[c]["base"][key]), f(pair[c]["experience"][key]), c) for c in cases if pair[c]["base"][key] is not None and pair[c]["experience"][key] is not None]
        m = max(max(a, b) for a, b, _ in pts) * 1.08
        ax.plot([0, m], [0, m], color=INK3, lw=0.8, ls=(0, (3, 3)))
        for a, b, c in pts:
            full = pair[c]["experience"]["outcome"] == "full"
            ax.scatter([a], [b], s=55, color=C["experience"] if full else SURFACE, edgecolor=C["experience"], linewidth=1.6, zorder=3)
        ax.set_xlim(0, m); ax.set_ylim(0, m); ax.set_aspect("equal")
        ax.set_xlabel(f"without experience, {lab}"); ax.set_ylabel(f"with experience, {lab}"); ax.grid()
        ax.text(m * 0.04, m * 0.93, "above the line: experience took more", fontsize=8, color=INK3)
    header(fig, "Experiment 1: what the experience cost, case by case",
           "Each dot is one test case. Filled: the run with experience was full. Reading the library adds prompt and a few reads per run; "
           "median 34 against 30 minutes. B12 timed out without a cost and is left out of the dollar panel.", top=0.8)
    fig.subplots_adjust(wspace=0.3)
    save(fig, "e1-5-cost-paired")


if __name__ == "__main__":
    fig_pairs()
    fig_summary()
    fig_library()
    fig_failures()
    fig_cost()
