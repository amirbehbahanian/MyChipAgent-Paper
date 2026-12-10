"""Panels for the paper cut from the board renders and the IDE screenshots, so the figures show the
engineering work itself. Nothing is redrawn: each panel is a crop of a file in results/figures/.

    .venv/Scripts/python scripts/figures/crops.py     writes results/figures/paper/crop-*.png

The boxes are in the source image's pixels (left, top, right, bottom). The screenshots are
3440 x 2080 (the IDE at 2x); the renders are 3168 x 2184 (kicad-cli at 3200 x 2200, trimmed).
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
FIG = ROOT / "results" / "figures"
OUT = FIG / "paper"
OUT.mkdir(parents=True, exist_ok=True)

CROPS = {
    # Experiment 1: the same cubesat request, with experience (full) and without (one DRC error).
    "crop-e15-board": ("boards/exp1-E15-top.png", (589, 27, 2582, 2158)),
    "crop-b15-board": ("boards/exp1-B15-top.png", (589, 27, 2582, 2158)),
    # Experiment 2, C1: the board, the agent's plan with each stage's result, openEMS, Elmer.
    "crop-c1-board": ("boards/exp2-C1-iso.png", (397, 383, 2850, 2184)),
    "crop-c1-plan": ("ide/exp2-C1-openems-whole-run.png", (756, 231, 1890, 826)),
    "crop-c1-openems": ("ide/exp2-C1-openems-whole-run.png", (1932, 231, 3416, 1370)),
    "crop-c1-elmer": ("ide/exp2-C1-elmer-whole-run.png", (1939, 161, 3416, 1218)),
}


def main():
    for name, (src, box) in CROPS.items():
        im = Image.open(FIG / src)
        w, h = im.size
        l, t, r, b = box
        assert 0 <= l < r <= w and 0 <= t < b <= h, (name, im.size, box)
        im.crop(box).save(OUT / f"{name}.png", dpi=(600, 600))
        print("wrote", name, (r - l, b - t))


if __name__ == "__main__":
    main()
