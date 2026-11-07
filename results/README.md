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

## Results of the runs (once they exist)

`node scripts/exp1/summarise.mjs` writes `exp1-summary.md` and `exp1-runs.csv` from the
ledger. The result figures (outcomes per condition, paired differences, cost and time) are
added to `figures.py` when the ledger has rows.
