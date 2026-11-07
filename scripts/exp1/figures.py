"""Figures of experiment 1's design: the case pool, the clustering and the split.

    .venv/Scripts/python scripts/exp1/figures.py        writes results/figures/*.png and *.svg

Reads experiments/exp1/cases.json, split.json and schedule.json. Nothing here depends on run
results; the result figures come from the ledger once runs exist (scripts/exp1/summarise.mjs).
Colors: train blue, test orange, the rest of the pool gray; one blue ramp for magnitude; text in
ink tokens; thin marks; a recessive grid. Twenty clusters are identified by number, never by a
twenty-hue palette.
"""
from __future__ import annotations

import json
import warnings
from pathlib import Path

warnings.filterwarnings("ignore", category=FutureWarning)

import matplotlib as mpl
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import seaborn as sns
from matplotlib.colors import LinearSegmentedColormap
from scipy.cluster.hierarchy import dendrogram, linkage
from scipy.spatial.distance import squareform
from sklearn.manifold import MDS

ROOT = Path(__file__).resolve().parents[2]
EXP = ROOT / "experiments" / "exp1"
OUT = ROOT / "results" / "figures"
OUT.mkdir(parents=True, exist_ok=True)

SLOTS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"]
BLUE_RAMP = ["#cde2fb", "#b7d3f6", "#9ec5f4", "#86b6ef", "#6da7ec", "#5598e7", "#3987e5", "#2a78d6", "#256abf", "#1c5cab", "#184f95", "#104281", "#0d366b"]
SURFACE, INK, INK2, INK3, GRID = "#fcfcfb", "#0b0b0b", "#52514e", "#8a8984", "#e8e7e3"
BLUE_CMAP = LinearSegmentedColormap.from_list("paper_blue", BLUE_RAMP)
SIDE_COLOR = {"train": SLOTS[0], "test": SLOTS[1], "not chosen": INK3, "pool": INK3}
COND_COLOR = {"train": SLOTS[0], "base": SLOTS[1], "experience": SLOTS[2]}
DIFF_COLOR = {"easy": BLUE_RAMP[3], "medium": BLUE_RAMP[7], "hard": BLUE_RAMP[11]}

sns.set_theme(style="white", font="DejaVu Sans")
mpl.rcParams.update({
    "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
    "axes.edgecolor": GRID, "axes.linewidth": 1, "grid.color": GRID, "grid.linewidth": 1,
    "axes.titlesize": 13, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "axes.labelsize": 10, "xtick.labelsize": 9, "ytick.labelsize": 9, "legend.fontsize": 9,
    "legend.frameon": False, "lines.linewidth": 2, "lines.markersize": 8,
})

cases = {c["id"]: c for c in json.loads((EXP / "cases.json").read_text(encoding="utf-8"))["cases"]}
split = json.loads((EXP / "split.json").read_text(encoding="utf-8"))
schedule = json.loads((EXP / "schedule.json").read_text(encoding="utf-8")) if (EXP / "schedule.json").exists() else None

ids: list[str] = split["similarity"]["ids"]
S = np.array(split["similarity"]["hybrid"], dtype=float)
SEM = np.array(split["similarity"]["semantic"], dtype=float)
ENG = np.array(split["similarity"]["engineering"], dtype=float)
HARD = np.array(split["similarity"]["hardness"], dtype=float)
D = 1 - S
np.fill_diagonal(D, 0)
cluster_of = {m: c["cluster"] for c in split["clusters"] for m in c["members"]}
side_of = {i: split["assignment"].get(i, "not chosen") for i in ids}
hardness = {i: split["hardness"][i]["score"] for i in ids}
W = split["config"]["weights"]
N = len(ids)


def header(fig, title, text, top=0.88):
    fig.suptitle(title, x=0.01, y=0.99, ha="left", va="top", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.945, text, color=INK2, fontsize=9.5, ha="left", va="top", wrap=True)
    fig.subplots_adjust(top=top)


def save(fig, name):
    fig.savefig(OUT / f"{name}.png", dpi=200, bbox_inches="tight")
    fig.savefig(OUT / f"{name}.svg", bbox_inches="tight")
    plt.close(fig)
    print("wrote", name)


def legend_outside(ax, handles, labels, title=None, ncol=1):
    ax.legend(handles, labels, title=title, loc="upper left", bbox_to_anchor=(1.01, 1), ncol=ncol, title_fontsize=9, handletextpad=0.6, borderaxespad=0)


# ---------------------------------------------------------------- 1. the cluster map

def fig_cluster_map():
    mds = MDS(n_components=2, dissimilarity="precomputed", random_state=20261107, n_init=8, normalized_stress="auto")
    xy = mds.fit_transform(D)
    pos = {i: xy[k] for k, i in enumerate(ids)}
    fig, ax = plt.subplots(figsize=(13, 10))
    for p in split["pairs"]:
        a, b = pos[p["train"]], pos[p["test"]]
        ax.plot([a[0], b[0]], [a[1], b[1]], color=INK3, lw=1.2, alpha=0.8, zorder=1)
    rest = [k for k, i in enumerate(ids) if side_of[i] == "not chosen"]
    ax.scatter(xy[rest, 0], xy[rest, 1], s=28, facecolors=SURFACE, edgecolors=INK3, linewidths=1.1, zorder=2)
    for side, mk in [("train", "o"), ("test", "s")]:
        sel = [k for k, i in enumerate(ids) if side_of[i] == side]
        ax.scatter(xy[sel, 0], xy[sel, 1], s=110, marker=mk, color=SIDE_COLOR[side], edgecolors=SURFACE, linewidths=2, zorder=3)
        for k in sel:
            ax.annotate(ids[k], xy[k], xytext=(6, 4 if side == "train" else -11), textcoords="offset points", fontsize=7.5, color=INK2, zorder=4)
    for c in split["clusters"]:
        pts = np.array([pos[m] for m in c["members"]])
        cx, cy = pts.mean(axis=0)
        ax.text(cx, cy, str(c["cluster"]), ha="center", va="center", fontsize=15, fontweight="bold", color=INK3, alpha=0.45, zorder=0)
    ax.set_xticks([]); ax.set_yticks([]); sns.despine(ax=ax, left=True, bottom=True)
    hs = [plt.Line2D([], [], marker="o", ls="", color=SIDE_COLOR["train"], ms=9), plt.Line2D([], [], marker="s", ls="", color=SIDE_COLOR["test"], ms=9), plt.Line2D([], [], marker="o", ls="", mfc=SURFACE, mec=INK3, ms=6)]
    legend_outside(ax, hs, ["train (15)", "test (15)", f"rest of the pool ({len(rest)})"])
    header(fig, f"The {N} eligible prompts on one map, with the 15 chosen pairs", f"Multidimensional scaling of 1 minus the hybrid similarity ({W['semantic']} semantic, {W['engineering']} engineering, {W['hardness']} hardness). A line joins the two cases of a pair. The large gray numbers sit at the centre of each of the {len(split['clusters'])} clusters.", top=0.9)
    save(fig, "fig1-cluster-map")


# ---------------------------------------------------------------- 2. the similarity heatmap

def fig_heatmap():
    order = sorted(ids, key=lambda i: (cluster_of[i], -hardness[i]))
    idx = [ids.index(i) for i in order]
    M = S[np.ix_(idx, idx)]
    fig, ax = plt.subplots(figsize=(12.5, 11))
    sns.heatmap(M, ax=ax, cmap=BLUE_CMAP, vmin=0.2, vmax=1, square=True, xticklabels=False, yticklabels=False, cbar_kws={"shrink": 0.5, "label": "hybrid similarity", "pad": 0.02}, linewidths=0)
    sizes = [sum(1 for i in order if cluster_of[i] == c["cluster"]) for c in split["clusters"]]
    bounds = np.cumsum(sizes)
    for b in bounds[:-1]:
        ax.axhline(b, color=SURFACE, lw=1.6); ax.axvline(b, color=SURFACE, lw=1.6)
    starts = np.concatenate([[0], bounds[:-1]])
    for c, s, e in zip(split["clusters"], starts, bounds):
        if e - s >= 2:
            ax.text((s + e) / 2, -1.2, str(c["cluster"]), ha="center", va="bottom", fontsize=8, color=INK2)
            ax.text(-1.2, (s + e) / 2, str(c["cluster"]), ha="right", va="center", fontsize=8, color=INK2)
    # Mark the chosen cases along the edges.
    for k, i in enumerate(order):
        if side_of[i] != "not chosen":
            ax.plot([N + 0.8], [k + 0.5], marker="o" if side_of[i] == "train" else "s", color=SIDE_COLOR[side_of[i]], ms=4, clip_on=False)
            ax.plot([k + 0.5], [N + 0.8], marker="o" if side_of[i] == "train" else "s", color=SIDE_COLOR[side_of[i]], ms=4, clip_on=False)
    header(fig, f"Hybrid similarity between every two of the {N} prompts, ordered by cluster", "Darker is more alike. White lines separate the clusters; the numbers name them. The small marks along the right and bottom edges are the chosen cases: circle train, square test.", top=0.9)
    save(fig, "fig2-similarity-heatmap")


# ---------------------------------------------------------------- 3. the dendrogram

def fig_dendrogram():
    Z = linkage(squareform(D, checks=False), method="average")
    fig, ax = plt.subplots(figsize=(11, 26))
    labels = [f"{i}  [{cluster_of[i]}]" for i in ids]
    back = dict(zip(labels, ids))
    dendrogram(Z, labels=labels, orientation="left", ax=ax, color_threshold=0, above_threshold_color=INK3, leaf_font_size=7)
    for t in ax.get_ymajorticklabels():
        i = back[t.get_text()]; side = side_of[i]
        t.set_color(SIDE_COLOR[side] if side != "not chosen" else INK3)
        t.set_fontweight("bold" if side != "not chosen" else "normal")
    k = split["config"]["clusters"]
    cut = (Z[-k, 2] + Z[-k + 1, 2]) / 2
    ax.axvline(cut, color=INK2, lw=1, ls=(0, (4, 4)))
    ax.text(cut, ax.get_ylim()[0], f" cut at {k}: {len(split['clusters'])} clusters once singletons joined their neighbours", color=INK2, fontsize=9, va="bottom")
    ax.set_xlabel("distance (1 minus hybrid similarity)")
    sns.despine(ax=ax, left=True)
    header(fig, f"Average-linkage tree of the {N} prompts", "Blue names are train cases, orange names are test cases, gray names were not chosen. The number in brackets is the case's cluster.", top=0.94)
    save(fig, "fig3-dendrogram")


# ---------------------------------------------------------------- 4. what makes each pair similar

def fig_pair_components():
    rows = []
    for p in split["pairs"]:
        a, b = ids.index(p["train"]), ids.index(p["test"])
        rows.append({"pair": f"{p['train']}  ·  {p['test']}", "semantic": W["semantic"] * SEM[a, b], "engineering": W["engineering"] * ENG[a, b], "hardness": W["hardness"] * HARD[a, b], "total": S[a, b], "difficulty": cases[p["train"]]["difficulty"]})
    df = pd.DataFrame(rows).sort_values("total", ascending=True)
    fig, ax = plt.subplots(figsize=(12, 7.5))
    left = np.zeros(len(df))
    y = np.arange(len(df))
    for comp, col in zip(["semantic", "engineering", "hardness"], SLOTS[:3]):
        ax.barh(y, df[comp], left=left, color=col, height=0.62, edgecolor=SURFACE, linewidth=2, label=f"{comp} (weight {W[comp]})")
        left += df[comp].to_numpy()
    for yi, tot, d in zip(y, df["total"], df["difficulty"]):
        ax.text(tot + 0.01, yi, f"{tot:.2f}  {d}", va="center", fontsize=8.5, color=INK2)
    ax.set_yticks(y, df["pair"], fontsize=9)
    ax.set_xlim(0, 1.08); ax.set_xlabel("weighted contribution to the hybrid similarity")
    ax.xaxis.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax, left=True)
    ax.legend(loc="lower right")
    header(fig, "What makes each train and test pair similar", "Each bar is one pair (train · test). The three segments are the weighted components; the number is the hybrid similarity and the word is the pair's difficulty tag. Pairs at 0.9 or more were skipped as twins.", top=0.9)
    save(fig, "fig4-pair-components")


# ---------------------------------------------------------------- 5. the balance of the split

def fig_balance():
    rows = []
    for side, members in [("pool", ids), ("train", [p["train"] for p in split["pairs"]]), ("test", [p["test"] for p in split["pairs"]])]:
        for i in members:
            rows.append({"side": side, "difficulty": cases[i]["difficulty"], "hardness": hardness[i], "case": i})
    df = pd.DataFrame(rows)
    counts = df.groupby(["side", "difficulty"]).size().reset_index(name="n")
    sizes = df.groupby("side").size()
    counts["share"] = counts.apply(lambda r: r.n / sizes[r.side] * 100, axis=1)
    fig, axes = plt.subplots(1, 2, figsize=(12.5, 5), gridspec_kw={"width_ratios": [1.1, 1]})
    fig.subplots_adjust(top=0.82, wspace=0.35)
    ax = axes[0]
    sns.barplot(counts, x="difficulty", y="share", hue="side", order=["easy", "medium", "hard"], hue_order=["pool", "train", "test"], palette=SIDE_COLOR, ax=ax, width=0.66, edgecolor=SURFACE, linewidth=2)
    for c, side in zip(ax.containers, ["pool", "train", "test"]):
        ax.bar_label(c, labels=[f"{int(round(v * sizes[side] / 100))}" for v in c.datavalues], padding=2, fontsize=8.5, color=INK2)
    ax.set_ylabel("share of the side (%)"); ax.set_xlabel("")
    ax.yaxis.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax, left=True)
    ax.legend(title=None, loc="upper right")
    ax.set_title("Difficulty tags: pool, train and test")
    ax = axes[1]
    sub = df[df.side != "pool"]
    sns.stripplot(sub, x="side", y="hardness", hue="side", order=["train", "test"], palette=SIDE_COLOR, ax=ax, size=8, jitter=0.18, alpha=0.9, edgecolor=SURFACE, linewidth=1.5, legend=False)
    means = sub.groupby("side")["hardness"].mean()
    for k, side in enumerate(["train", "test"]):
        ax.hlines(means[side], k - 0.3, k + 0.3, color=INK, lw=2)
        ax.text(k + 0.33, means[side], f"mean {means[side]:.2f}", va="center", fontsize=9, color=INK2)
    pool_mean = df[df.side == "pool"]["hardness"].mean()
    ax.axhline(pool_mean, color=INK3, lw=1, ls=(0, (4, 4)))
    ax.text(-0.45, pool_mean, f"pool {pool_mean:.2f}", va="bottom", ha="left", fontsize=8.5, color=INK3)
    ax.set_ylabel("hardness score (0 easy, 1 hard)"); ax.set_xlabel("")
    ax.yaxis.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax, left=True)
    ax.set_title("Hardness score per chosen case")
    fig.suptitle("Train and test share the pool's mix of difficulty", x=0.01, ha="left", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.9, f"Left: the count of each tag is written on the bar (pool {sizes['pool']}, train and test 15 each). Right: one dot per chosen case, the black line is the side's mean, the dashed line the pool's. The hardness score is the mean of six scaled features read from the prompt.", color=INK2, fontsize=9.5)
    save(fig, "fig5-balance")


# ---------------------------------------------------------------- 6. engineering features per side

def fig_features():
    feats = [("role", "Role"), ("power_source", "Power source"), ("current_class", "Current class"), ("compute_class", "Compute class"), ("mcu_family", "Microcontroller family"), ("size_hint", "Size hint")]
    rows = []
    for p in split["pairs"]:
        for side in ["train", "test"]:
            e = cases[p[side]]["engineering"]
            for f, _ in feats: rows.append({"side": side, "feature": f, "level": e[f]})
    df = pd.DataFrame(rows)
    fig, axes = plt.subplots(2, 3, figsize=(14, 8.5))
    fig.subplots_adjust(top=0.86, hspace=0.5, wspace=0.6)
    for ax, (f, title) in zip(axes.ravel(), feats):
        sub = df[df.feature == f].groupby(["level", "side"]).size().reset_index(name="n")
        order = sub.groupby("level")["n"].sum().sort_values(ascending=False).index.tolist()
        sns.barplot(sub, y="level", x="n", hue="side", order=order, hue_order=["train", "test"], palette=SIDE_COLOR, ax=ax, width=0.7, edgecolor=SURFACE, linewidth=1.5, legend=(f == "role"))
        ax.set_title(title, fontsize=11); ax.set_xlabel("cases"); ax.set_ylabel("")
        ax.set_xticks(range(0, int(sub.n.max()) + 2, 2)); ax.xaxis.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax, left=True)
        if f == "role": ax.legend(title=None, loc="lower right")
    fig.suptitle("Engineering features of the chosen cases, train against test", x=0.01, ha="left", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.92, "Features were read from the prompt text alone before any run; 'unknown' means the prompt does not say. Fifteen cases on each side.", color=INK2, fontsize=9.5)
    save(fig, "fig6-features")


# ---------------------------------------------------------------- 7. the hardness features

def fig_hardness():
    names = {"difficulty": "difficulty tag", "interfaces": "interfaces named", "demands": "special demands", "current": "current class", "compute": "compute class", "words": "prompt length"}
    rows = []
    for i in ids:
        f = split["hardness"][i]["features"]
        for k, v in f.items():
            rows.append({"case": i, "feature": names[k], "value": v, "side": side_of[i] if side_of[i] != "not chosen" else "pool"})
    df = pd.DataFrame(rows)
    fig, axes = plt.subplots(1, 6, figsize=(15, 4.8), sharey=True)
    fig.subplots_adjust(top=0.8, wspace=0.15)
    for ax, (k, title) in zip(axes, names.items()):
        sub = df[df.feature == title]
        sns.stripplot(sub[sub.side == "pool"], x="side", y="value", ax=ax, color=INK3, size=4, alpha=0.5, jitter=0.25, order=["pool", "train", "test"])
        sns.stripplot(sub[sub.side != "pool"], x="side", y="value", hue="side", ax=ax, palette=SIDE_COLOR, size=7, jitter=0.2, edgecolor=SURFACE, linewidth=1, order=["pool", "train", "test"], legend=False)
        for j, side in enumerate(["pool", "train", "test"]):
            m = sub[sub.side == side]["value"].mean()
            ax.hlines(m, j - 0.3, j + 0.3, color=INK, lw=1.8)
        ax.set_title(title, fontsize=10.5); ax.set_xlabel(""); ax.set_ylabel("scaled 0 to 1" if ax is axes[0] else "")
        ax.yaxis.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax, left=True)
    fig.suptitle("The six hardness features, pool against the chosen cases", x=0.01, ha="left", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.9, f"Each feature is scaled to 0 to 1 over the {N} eligible prompts; the black line is the mean. Gray dots are the whole pool, blue the train cases, orange the test cases. These six, averaged, are the hardness score.", color=INK2, fontsize=9.5)
    save(fig, "fig7-hardness-features")


# ---------------------------------------------------------------- 8. are the three components saying the same thing?

def fig_components():
    iu = np.triu_indices(N, k=1)
    df = pd.DataFrame({"semantic": SEM[iu], "engineering": ENG[iu], "hardness": HARD[iu]})
    pairs = [("semantic", "engineering"), ("semantic", "hardness"), ("engineering", "hardness")]
    fig, axes = plt.subplots(1, 3, figsize=(14, 4.6))
    fig.subplots_adjust(top=0.8, wspace=0.3)
    for ax, (x, y) in zip(axes, pairs):
        sns.scatterplot(df, x=x, y=y, ax=ax, s=9, color=SLOTS[0], alpha=0.25, edgecolor="none")
        r = df[x].corr(df[y])
        ax.text(0.03, 0.95, f"r = {r:.2f}", transform=ax.transAxes, fontsize=10, color=INK2, va="top")
        ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.set_aspect("equal")
        ax.grid(True); ax.set_axisbelow(True); sns.despine(ax=ax)
    fig.suptitle("The three similarities measure different things", x=0.01, ha="left", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.88, f"One dot per pair of prompts, {len(df):,} pairs. Low correlation means the hybrid score is not three copies of one measure.", color=INK2, fontsize=9.5)
    save(fig, "fig8-component-correlation")


# ---------------------------------------------------------------- 9. the run schedule

def fig_schedule():
    if schedule is None:
        print("skip fig9: no schedule yet"); return
    runs = schedule["runs"]
    fig, ax = plt.subplots(figsize=(15, 3.2))
    fig.subplots_adjust(top=0.72)
    for k, r in enumerate(runs):
        ax.add_patch(plt.Rectangle((k, 0), 0.92, 1, color=COND_COLOR[r["condition"]]))
        ax.text(k + 0.46, 1.08, r["id"], ha="center", va="bottom", fontsize=7, rotation=90, color=INK2)
        ax.text(k + 0.46, -0.08, cases[r["case"]]["difficulty"][0].upper(), ha="center", va="top", fontsize=7, color=INK2)
    ax.set_xlim(0, len(runs)); ax.set_ylim(-0.5, 1.9); ax.axis("off")
    hs = [plt.Rectangle((0, 0), 1, 1, color=COND_COLOR[c]) for c in ["train", "base", "experience"]]
    ax.legend(hs, ["train (library grows)", "base (empty library)", "experience (frozen library)"], loc="upper left", bbox_to_anchor=(0, -0.12), ncol=3)
    fig.suptitle(f"The {len(runs)} runs in order", x=0.01, ha="left", fontsize=13, fontweight="bold")
    fig.text(0.01, 0.86, "Training first, then base and experience interleaved: the two runs of a test case go back to back, alternating which comes first. The letter under each run is its difficulty tag.", color=INK2, fontsize=9.5)
    save(fig, "fig9-schedule")


if __name__ == "__main__":
    fig_cluster_map()
    fig_heatmap()
    fig_dendrogram()
    fig_pair_components()
    fig_balance()
    fig_features()
    fig_hardness()
    fig_components()
    fig_schedule()
    print("done:", OUT)
