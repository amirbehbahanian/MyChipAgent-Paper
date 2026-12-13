# MyChipAgent, paper edition

The experiments behind the paper, and the Windows build of the Pallas14 IDE they were run on.

- **The IDE** is a desktop app whose agent drives real engineering software through its own
  MCP servers: KiCAD (circuit boards), FreeCAD (enclosures), ngspice (circuits), Elmer (heat,
  structure, flow) and openEMS (signal integrity and fields). The app installs those tools
  itself on first use.
- **The experiments** are one folder each under `experiments/`. Each holds the run file that
  was sent to the IDE, the report the IDE wrote back (tool calls, time, cost, the agent's
  reply) and the files the tools produced.
- **The source code** of the IDE is in `source/`: the app under `source/IDE/`, and the KiCAD and
  FreeCAD MCP servers it bundles (both MIT, with their licences) under `source/mcps/`. It is
  version 0.1.3, the private repo's commit `1b00929`. Build it from `source/IDE/` with
  `npm ci --legacy-peer-deps` (two SDKs ask for different versions of `zod`; plain `npm ci`
  stops on that), then `PALLAS_BUILD=public npm run dist`. Checked on 2026-12-12 with Node 22.
- **The installer** is on this repo's Releases page, not in git. It is about 700 MB because it
  bundles the two agent binaries (Claude Code and Codex).

## Install

- Download `Pallas14-Setup-<version>-public.exe` from the Releases page.
- Check it: `Get-FileHash <file> -Algorithm SHA256` must match the hash in the release notes.
- Run it. Windows shows a SmartScreen warning because the installer is not code-signed. Choose
  "More info", then "Run anyway". It installs per user under
  `%LOCALAPPDATA%\Programs\Pallas14\`.
- Open Pallas14, go to Settings and enter an Anthropic API key, or sign in with ChatGPT for
  the Codex side. The first board run installs KiCAD; the other tools install when first asked for.

## Run an experiment

Every experiment is one JSON file. The installed app runs it headless and writes the report
beside it:

```
"%LOCALAPPDATA%\Programs\Pallas14\Pallas14.exe" --run experiments\00-smoke\run.json
```

- The run file has `name`, `prompt`, and optionally `provider` (`anthropic` or `openai`),
  `model`, `workspace` (relative to the run file) and `timeout_s`.
- The report is `<name>.report.json` beside the run file, and the same JSON goes to stdout.
- Exit codes: 0 the run ended on its own, 1 it failed, 2 the time ran out.
- The conversation is saved in the app, so it can be opened in the window afterwards.
- Agent runs vary from one run to the next. The paper's numbers come from more than one run
  of each experiment. The format of the run file and the report is in `experiments/README.md`.

## The experiments

- **Experiment 1** asks whether the IDE's experience repo helps. 30 KiCAD boards are chosen
  from a bank of 161 board prompts by clustering and split 15 and 15 with the same mix. The agent builds the 15
  training boards with experience saving on, so the library grows. It then builds the 15 test
  boards twice: once from an empty library and once with the frozen library. An acceptance
  checker runs ERC, DRC and the export checks outside the agent. The pre-registration is
  [`docs/plan-experiment-1.md`](docs/plan-experiment-1.md); the split is
  [`experiments/exp1/split.md`](experiments/exp1/split.md); the ledger with every run's
  outcome, tokens and dollars is [`experiments/exp1/ledger.md`](experiments/exp1/ledger.md).
- **Experiment 2** shows each MCP server working alone against a known answer, then the useful
  subsets of tools handing files to each other, then one whole run. The tasks and their pass
  rules are in [`docs/plan-experiment-2.md`](docs/plan-experiment-2.md).
- Progress and how to continue the runs: [`docs/progress.md`](docs/progress.md). The scripts
  need Node 22: `npm install`, then `node scripts/status.mjs`.

## Which build the paper used

- The experiments were run on the **research build**, which offers both vendor sign-ins
  (Claude and ChatGPT).
- The release carries the **public build**, which offers the ChatGPT sign-in and takes
  Anthropic by API key only, because Anthropic has not approved third-party sign-in for this
  app. The two builds come from the same source commit and differ in nothing else.
- Source commit, build tag and installer hash are in the release notes and below.

Three versions were used. Experiment 1's training runs ran on 0.1.0; its test runs, and
everything after, run on 0.1.2. The only differences: 0.1.2 carries up to 100,000 characters
of experience rules in the system prompt instead of 24,000, and has its own app icon
(`docs/plan-experiment-1.md`, "Changes after the first run"). A 0.1.1 with a 32,000 cut was
built and installed the same evening and replaced before any run; it is listed for completeness.
Experiment 2 ran on 0.1.2; four of its tasks were rerun on 0.1.3, which fixes four tool defects
those runs found and nothing else (`docs/plan-experiment-2.md`, "Changes after the first run").

| Item | 0.1.0 (training) | 0.1.1 (not used) | 0.1.2 (test runs) | 0.1.3 (experiment 2 reruns) |
|---|---|---|---|---|
| Built | 2026-11-07 | 2026-11-28 | 2026-11-28 | 2026-12-09 |
| Rules cut in the prompt | 24,000 characters | 32,000 | 100,000 | 100,000 |
| Source repo commit (the private `MyChipAgent` repo; 0.1.3 is copied in `source/`) | `6ff453d` | `ed683c1` | `f11aa90` | `1b00929` |
| Public installer SHA256 | `7f5181971bbbeddf3ab930b3c6681298d33a63cccb1de2b9e08230648fca1020` (329,660,299 bytes) | `5f7d4200146d52de2869f9b5240064a0991ef6ff232d048b2e909db7c7e22c02` | `f29a29143931c3d80070129b97134f4f9cae6572807f1472bf2cbedba35812e9` (330,080,634 bytes) | `a72e9b49f9bb1d8ef7046b21492fdabe7e73666aec1e2f9132657d326950354a` (330,081,508 bytes) |
| Research installer SHA256 | `d0edeae1ba66dc9be469cefa884cd40cd1dec514e87aa5cc56f8544b8c1adb53` (329,660,332 bytes) | `7b1b45b16d0b21b94f027208015f12d42f41d4e770d80b8d49f38f368d341474` | `011ebe12100e38de4e248fdf313ce06364691da7f94ddd1eb2f5b618569a6510` (330,080,619 bytes) | `12d9078733d469b4b84fca63f85ca74ef397c04fac74ef3cdb0eea96340cf890` (330,081,558 bytes) |
| Installed research `Pallas14.exe` SHA256 | `8bd371687df9ea36312a0d5a347d5ac05379e6652c8c8ff4f132e1d6fedc3e00` | `eaf60f131243d110e259133aaa6bf259172a23b2571689aa658b492a01fdf7dc` | `fe0a15165f98bc1d2e1a125e92d58ddcdd67987214925f16e5dd4ea4d8049d1c` | `cc05896b3559b338cebd0089cd06c92ac83339cf3efe48572f66f462af7c23de` |

The installers were built from each commit's code; the commit's docs gained the hash table
after the build.

## What the installer bundles, and under what terms

- The KiCAD MCP server (mixelpixx, MIT) and the FreeCAD MCP server (neka-nat, MIT), as copies.
- The Claude Agent SDK and its Claude Code binary, under Anthropic's own terms
  (https://code.claude.com/docs/en/legal-and-compliance).
- The Codex SDK and the Codex CLI (OpenAI, Apache-2.0).
- The IDE's own servers and app code (Pallas14).
- KiCAD, FreeCAD, ngspice, Elmer, Gmsh and openEMS are **not** in the installer. The app
  downloads each one from its own project's release page when first needed.

## Licence

Everything in this repo is under the MIT licence (see `LICENSE`): the run files, reports and
scripts, and the IDE's source code in `source/`. Pallas14 is open source.

- The KiCAD MCP server (mixelpixx) and the FreeCAD MCP server (neka-nat) under `source/mcps/`
  keep their own MIT licences, in their folders.
