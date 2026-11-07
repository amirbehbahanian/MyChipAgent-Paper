# MyChipAgent-Paper

The public companion repo for a scholarly paper: the experiments and the Windows build of the
Pallas14 IDE they ran on. The IDE's source lives in a private repo (`MyChipAgent`, one folder
up on Amir's machine); this repo never holds it.

## Decisions, and why

- **Two repos.** The source repo stays private. This one is public and holds only what a
  reader needs to check the paper: the run files, the reports, the produced files, the figure
  scripts and the installer's hash.
- **The installer is a GitHub Release asset, not a git file.** It is about 700 MB; git's limit
  is 100 MB per file. `installer/` is ignored and holds local copies only.
- **Two builds from one source commit.** The research build offers both vendor sign-ins and
  is what Amir runs the experiments through, on his own sign-ins. The public build keeps the
  Codex (ChatGPT) sign-in and drops the Claude one, because Anthropic has not approved
  third-party sign-in; Claude works by API key there. Nothing else differs. The README says so,
  so readers know the numbers came from a build that differs only in sign-in buttons.
- **Experiments run headless on the installed app**, with `Pallas14.exe --run <run.json>`.
  The run goes through the window's own backend, so the prompt, the live tools and the saved
  conversation are the same as a person typing in the window. Each experiment has its own
  workspace folder beside its run file.
- **Every number in the paper traces to a report file** in this repo. Agent runs vary, so each
  experiment is run more than once and the figure script reads all of them.

## Where things live

| Path | What |
|---|---|
| `experiments/<name>/run.json` | The prompt and settings sent to the IDE |
| `experiments/<name>/<name>.report.json` | What the IDE wrote back: tool calls, time, cost, reply, files |
| `experiments/<name>/workspace/` | The tools' input and output folders for that run (big solver files ignored) |
| `scripts/` | Checksums, the scrub check, later the figure scripts |
| `installer/` | Local copies of the installers (ignored) |

## Rules

- **Never commit** keys, sign-in files, the IDE's conversation files, or anything from
  `%APPDATA%\pallas14-ide\`. Run `node scripts/scrub.mjs` before every commit; it fails if the
  user name or email appears in the experiment folders.
- **Commit only when Amir asks in that message.** No Co-Authored-By line.
- **Plain English, short sentences, executive bullets** in every file a person reads. No em
  dashes. Expand an acronym the first time or drop it.
- **Do not edit a report file by hand.** Rerun the experiment instead.
