"""The figures' shared look: the Pallas14 IDE's colours, on a light background for print.

The IDE (app/renderer/src/styles/workbench.css in the private repo) is dark navy with indigo,
green, amber and red accents. The figures keep those accents, deepened a little so they read on
white, and use the IDE's navy for text. Every figure script imports this module.

    finish(fig, out, name, paper)   saves PNG, SVG and PDF; with paper=True the PNG is 600 dpi.
    size(normal, paper)             the figure size: paper figures are drawn close to the
                                    paper's 6.5 inch text width, so 9 pt text prints near 8 pt.
"""
from __future__ import annotations

from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.text import Text

# --- the IDE's colours, for a light page -----------------------------------------------------
INDIGO = "#6366f1"   # IDE --indigo-hi
GREEN = "#16a34a"    # IDE --green #4ade80, deepened so text in it reads on white
AMBER = "#f59e0b"    # IDE --amber #fbbf24, deepened for white
RED = "#ef4444"      # IDE --red #f87171, deepened for white
GOLD = "#c9a64d"     # IDE --folder
VIOLET = "#8b5cf6"
SKY = "#38bdf8"
PINK = "#ec4899"

SURFACE = "#fafbfd"  # a pale tint of the IDE's navy
INK = "#0c1017"      # IDE --panel
INK2 = "#3d4a5c"     # between the IDE's ink and its dim grey
INK3 = "#7a8797"     # IDE --dim
GRID = "#e3e7ee"

# One colour rule for every figure, built on the IDE's indigo:
#   deep indigo  with experience, and pass            (the IDE's --indigo)
#   slate grey   without experience, the baseline
#   light indigo training, and pass after the 0.1.3 fixes
#   red          fail, and only fail
EXPERIENCE = "#4f46e5"   # IDE --indigo
BASELINE = "#64748b"     # slate, dark enough for text on white
TRAINING = "#818cf8"     # a lighter step of the IDE's indigo
COND = {"train": TRAINING, "base": BASELINE, "experience": EXPERIENCE}
PASS, FAIL, FIXED = EXPERIENCE, RED, TRAINING
# Slots for plain series (curves, two runs side by side): the same colours, in the same order.
SLOTS = [EXPERIENCE, BASELINE, TRAINING, GOLD, PINK, "#15803d", VIOLET, RED]

# The five programs, where a figure has to tell them apart (experiment 2's tool use). These are
# categories, not outcomes, so they borrow the IDE's other accents and never use red.
PROGRAM = {"kicad": EXPERIENCE, "ngspice": GOLD, "freecad": BASELINE, "openems": SKY, "elmer": AMBER}
PROGRAM_NAME = {"kicad": "KiCad", "ngspice": "ngspice", "freecad": "FreeCAD", "openems": "openEMS", "elmer": "Elmer"}

# Sequential ramp for similarity maps: pale to the IDE's deep indigo.
BLUE_RAMP = ["#f1f2fe", "#c7cafc", "#9aa0f8", "#6366f1", "#4f46e5", "#312e81"]
BLUE_CMAP = LinearSegmentedColormap.from_list("ide_indigo", BLUE_RAMP)
# Diverging-to-hot ramp for temperatures: indigo through pale to amber and red.
HEAT = LinearSegmentedColormap.from_list("ide_heat", ["#1e1b4b", "#4f46e5", "#a5b4fc", "#fef3c7", "#f59e0b", "#ef4444", "#991b1b"])

PAPER = False  # set by each script from its --paper flag


def size(normal, paper):
    return paper if PAPER else normal


def apply():
    mpl.rcParams.update({
        "font.family": "DejaVu Sans",
        "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
        "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
        "axes.edgecolor": GRID, "axes.linewidth": 1, "grid.color": GRID, "grid.linewidth": 0.8,
        "axes.titlesize": 11, "axes.titleweight": "bold", "axes.titlelocation": "left",
        "axes.labelsize": 10, "xtick.labelsize": 9, "ytick.labelsize": 9, "legend.fontsize": 8.5,
        "legend.frameon": False, "lines.linewidth": 1.8, "axes.spines.top": False, "axes.spines.right": False,
        "svg.fonttype": "none", "pdf.fonttype": 42,
    })


def finish(fig, out: Path, name: str, paper: bool, dpi: int = 300):
    fig.savefig(out / f"{name}.png", dpi=600 if paper else dpi, bbox_inches="tight")
    fig.savefig(out / f"{name}.svg", bbox_inches="tight")
    fig.savefig(out / f"{name}.pdf", bbox_inches="tight")
    plt.close(fig)
    print("wrote", name)
