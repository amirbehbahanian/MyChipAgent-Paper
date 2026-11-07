# The prompts of experiment 1

Every run's prompt is built from these pieces by `scripts/exp1/make-runs.mjs`. The pieces are
fixed before the first run; `schedule.json` records the SHA256 of every assembled prompt. The
case's own request is the exact text from the prompt bank, without its Reference line, and is
introduced by the line "The request:".

Order of the pieces: the preamble; for the experience condition its added paragraph; the
request; for the train condition its added paragraph.

## Preamble, every condition

You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `<slug>` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.

## Experience adds, after the preamble

Before your first KiCAD call, read the rules in your Experience section and the write-ups of earlier runs that look like this request, and follow them.

## Train adds, at the end

When the board is done, or when you cannot finish, record this run in the experience repo through the experience tools: the write-up under runs/, the ledger row in RUNS.md, and every rule you learned in PITFALLS.md. Choose the outcome word honestly: success, success (re-scoped), partial or failure.
