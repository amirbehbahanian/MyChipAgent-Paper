# Results

Everything here is made by a script from files in `experiments/`. Nothing is drawn or typed by
hand, so a figure can always be traced to its data and remade.

## Figures of the design (before any run)

Made by `scripts/exp1/figures.py` from `experiments/exp1/cases.json`, `split.json` and
`schedule.json`. Each figure is saved as PNG (200 dpi) and SVG in `figures/`.

| File | Shows |
|---|---|
| `fig1-cluster-map` | The 142 eligible prompts on one map (multidimensional scaling of the hybrid distance); the 15 chosen pairs joined by lines; the 20 clusters numbered |
| `fig2-similarity-heatmap` | The hybrid similarity between every two prompts, ordered by cluster, the chosen cases marked along the edges |
| `fig3-dendrogram` | The average-linkage tree of the 142 prompts and the cut that gives 20 clusters; train and test names in color |
| `fig4-pair-components` | For each of the 15 pairs, how much of its similarity comes from the semantic, engineering and hardness parts |
| `fig5-balance` | Difficulty tags of the pool, train and test; the hardness score of each chosen case per side |
| `fig6-features` | Six engineering features of the chosen cases, train against test |
| `fig7-hardness-features` | The six hardness features read from the prompts, pool against the chosen cases |
| `fig8-component-correlation` | The three similarity components against each other over all 10,011 pairs of prompts |
| `fig9-schedule` | The 45 runs in order, colored by condition |

To remake them:

```
.venv\Scripts\python scripts\exp1\figures.py
```

The environment is made once with `python -m venv .venv` and
`.venv\Scripts\pip install pandas seaborn matplotlib scipy scikit-learn`.

## The reviews

Made before the paper, by reading every record again, independently of the runners and checkers
that wrote them. Each script writes a JSON file; the Markdown beside it is the verdict and the
table for a reader.

| File | What it holds | Made by |
|---|---|---|
| `exp1-review.md`, `exp1-review.json` | All 45 runs of experiment 1: hashes of prompt, trace and experience folder, cost against the trace, the board checker run again, the result recomputed. No issue found | `node scripts/review/exp1-review.mjs` |
| `exp2-review.md`, `exp2-review.json` | The 16 tasks of experiment 2, each rule re-derived from the tools' own result files. 12 of 16 pass; agrees with the checker on all 16 | `node scripts/review/exp2-review.mjs` |
| `exp1-summary.md`, `exp1-runs.csv`, `exp2-summary.md`, `exp2-runs.csv` | The ledgers summarised | `node scripts/exp1/summarise.mjs`, `node scripts/exp2/summarise.mjs` |
| `exp1-repeat-summary.md` | Experiment 1 test runs over both passes: per pass and pooled, with the planned Wilcoxon test | `node scripts/exp1/summarise-repeat.mjs` |
| `exp1-loops.md`, `exp1-loops.csv` | Exploratory, not in the plan: repeated identical tool calls, tool calls and errors per test run, paired by case | `node scripts/exp1/loops.mjs` |
| `exp1-failure-fdr.md` | Exploratory: each kind of failure tested by board, with Benjamini-Hochberg adjusted q values | `node scripts/exp1/failure-fdr.mjs` |

## Figures of the results

PNG at 300 dpi and SVG with live text, in `figures/`. Same palette and type as the design figures:
training blue, without experience orange, with experience green; pass green, fail red, fixed blue.

| File | Shows | Made from |
|---|---|---|
| `e1-1-paired-outcomes` | The 15 test cases over both passes, checks passed with and without experience, full runs filled; the pooled Wilcoxon test in the caption | ledger |
| `e1-2-by-condition` | Full boards, checks passed, minutes and dollars per run for training, without and with experience | ledger |
| `e1-3-library-growth` | Rules and characters in the experience library after each training run, and each run's outcome | `experiments/exp1/library/after-T*` |
| `e1-4-failure-kinds` | Which mandatory checks the partial boards failed, per condition, as a share of runs | ledger |
| `e1-5-cost-paired` | Minutes and dollars with against without experience, case by case, mean of both passes | ledger |
| `fig0-prompt-bank` | The 161 requests by category and difficulty, with the 19 excluded | `experiments/exp1/cases.json` |
| `e1-6-rules-cited` | The library rules cited by the runs with experience, with the control (none in the runs without) | traces |
| `e2-7-multi-tool` | Tool calls per program in each multi-program task; the C1 run call by call with its stage markers | traces |
| `e2-8-c1-flow` | The files that passed between the five programs in C1, with each program's simulated result | C1 result files |
| `paper/crop-*.png` | Panels cut from the board renders and IDE screenshots for the paper (`scripts/figures/crops.py`) | renders, screenshots |

`results/figures/paper/` holds the same figures without the title and caption text drawn in the image, sized for the paper's text width, as PDF (vector), SVG and 600 dpi PNG (`--paper` on any figure script). All figures use the IDE's colours from `scripts/figures/theme.py`.
| `e2-1-task-matrix` | The 16 tasks against the five tools, pass, fail, or pass after the 0.1.3 fixes | ledger |
| `e2-2-accuracy` | Each quantitative result's error against its closed form or balance, with the pre-registered limit | `exp2-review.json` and the tools' result files |
| `e2-3-ngspice-filter` | A2: ngspice's AC and step response of the buffered RC filter against the closed form | `A2/.../ac.raw`, `tran.raw` |
| `e2-4-openems-trace` | B3 and C1: S-parameters and impedance of the routed UART trace against Hammerstad and Jensen | `*.sparams.json` |
| `e2-5-openems-waveguide` | B6: S21 of the FreeCAD-built WR-90 section and the TE10 cutoff | `*.field.json` |
| `e2-6-elmer-board` | B4 and B7: the top-copper temperature of the regulator board in free air and in its FreeCAD enclosure | `*.thermal.json` |

```
.venv\Scripts\python scripts\figures\exp1_results.py
.venv\Scripts\python scripts\figures\exp2_figures.py
```

## Board renders

`figures/boards/<exp>-<run>-iso.png` and `-top.png`, 3200 by 2200 pixels, made by KiCAD's own 3D renderer
(`kicad-cli pcb render --quality high`) from the boards in the run folders, which it only reads.
Parts with no 3D model in KiCAD's library (the ESP32 module, for one) show as their pads.

| Boards | Why these |
|---|---|
| exp2 A1, B7, C1 | The 555 blinker built by KiCAD alone; the regulator board of the pair and the whole-run tasks |
| exp1 E09 and B09 (ai-camera), E02 and B02 (gaming-keypad), E15 and B15 (cubesat-mainboard) | Three of the five cases where only the run with experience was full, each with its run without |

```
node scripts/figures/board_renders.mjs
```

## Screenshots of the IDE

`figures/ide/<exp>-<run>-<view>.png`, 3440 by 2080 pixels (the window at twice its size), made by
`node scripts/figures/ide_screenshots.mjs`. It starts the installed Pallas14 (0.1.3) with a
debugging port, points the workspace at each run's folder, replays the run's saved conversation in
the agent panel and opens the tool's own view of the result beside it. The home path is replaced by
`%USERPROFILE%` on the page before each capture, and the script refuses to save a shot that still
shows the user name. It changes nothing in the run folders (the STEP viewer's converted model is
written to the git-ignored `.pallas/converted` and removed) and puts the IDE's settings and
conversation list back afterwards.

| File | Shows |
|---|---|
| `exp2-A2-ngspice-ac` | ngspice's waveform view of the filter's AC sweep, with the agent's report |
| `exp2-A1-kicad-schematic`, `exp1-E09-kicad-schematic`, `exp1-E02-kicad-schematic` | The schematic PDF each agent exported, with its plan and report |
| `exp2-B3-openems-trace`, `exp2-C1-openems-whole-run` | openEMS's S-parameter view of the routed TX trace |
| `exp2-B4-elmer-board`, `exp2-B7-elmer-board-in-enclosure`, `exp2-C1-elmer-whole-run` | Elmer's heat map of the board, in free air and in the FreeCAD enclosure |
| `exp2-B5r1-elmer-3d-sphere` | Elmer's detailed 3D result for the FreeCAD sphere (the 3D model did not draw in the capture; the numbers did) |
| `exp2-B6-openems-waveguide-geometry` | The FreeCAD-built WR-90 section as openEMS resolved it. The field report itself crashes the IDE's view (its S21 is undefined below cutoff), an IDE defect noted for a later version |
| `exp2-B8r1-openems-board-in-enclosure`, `exp2-B9r1-openems-absorption` | openEMS field runs: the trace inside its enclosure; the plane wave on the lossy sphere |
| `exp2-C1-freecad-fit-check` | The fit-check model of the whole-run board inside its ABS enclosure |
