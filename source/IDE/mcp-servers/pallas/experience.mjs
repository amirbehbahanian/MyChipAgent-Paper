/**
 * The IDE's experience repo: one folder per tool under the IDE's own data
 * folder (`<userData>/experience/<tool>/`), the way a Python install keeps its
 * site-packages beside itself rather than in any one project. It outlives
 * workspaces: whatever the agent learned driving KiCAD or FreeCAD on this
 * machine is there for the next project.
 *
 * Each tool folder mirrors the shape of this repo's `mcps/mcp experience/kicad/`:
 *
 * - `README.md`    what the folder is for and how the files relate, written once;
 * - `RUNS.md`      the ledger, one row per recorded run;
 * - `PITFALLS.md`  the carry-forward rules, numbered R1, R2, ... in the order they were
 *                  learned, each with its evidence and a bolded rule line, merged not appended;
 * - `runs/`        one write-up per recorded run.
 *
 * The agent writes these files itself through the plan server's file tools
 * (list, read, write, edit), which are scoped to this folder. This module
 * holds what both the server and the main process need: the skeleton files,
 * safe path resolution, the listing for the tool tab, the kept-lesson rules,
 * and the section the system prompt carries.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const TOOL_RE = /^[a-z0-9_-]+$/i
const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9._ -]*(\/[A-Za-z0-9_][A-Za-z0-9._ -]*)*$/

export function toolDir(root, tool) {
  if (!TOOL_RE.test(tool)) throw new Error(`Unknown tool "${tool}".`)
  return join(root, tool)
}

function readme(tool) {
  return `# Experience with ${tool}

What the agent learned driving ${tool} on this machine, kept here so the next run, in any
project, starts from it. The agent reads \`PITFALLS.md\` and the end of \`RUNS.md\` before its
first ${tool} call.

- \`RUNS.md\` is the ledger: one row per recorded run, with what was asked, how it ended
  (\`success\`, \`success (re-scoped)\`, \`failure\`, \`partial\`) and where the write-up is.
- \`PITFALLS.md\` holds the rules, numbered R1, R2, ... in the order they were learned. Each
  rule has its evidence and one bolded line that is the rule. Rules are merged, not appended:
  a lesson that sharpens a rule edits that rule in place and keeps both pieces of evidence.
- \`runs/\` holds one write-up per recorded run, named \`NNN-<slug>-<outcome>.md\`: the prompt
  as typed, what it became, the numbered lessons, and the detailed record.

To add to it, tell the agent to record the run as a success or a failure. The agent writes the
write-up, the ledger row and the rules itself. The Keep buttons in the ${tool} tab add single
rules. Every file here is plain Markdown and can be edited by hand.
`
}

const LEDGER_HEAD = (tool) => `# Runs with ${tool}

One row per recorded run, newest last. The outcome word is what a later run reads first:
\`success\`, \`success (re-scoped)\` (built, but one asked-for thing was dropped and the note
says which), \`failure\` (did not get there; the write-up says why), or \`partial\`.

| # | Date | What was asked | Outcome | Write-up | Note |
|---|---|---|---|---|---|
`

const PITFALLS_HEAD = (tool) => `# PITFALLS: carry-forward rules for ${tool}

**Read this file before your first ${tool} tool call.** It is what survives from one run to
the next. Rules are numbered in the order they were learned; the bolded line in each entry is
the rule, the text before it is the evidence. Keep rules general: tool behaviour, ordering and
arithmetic belong here, one run's part numbers and sizes do not. Merge, do not append: when a
run sharpens a rule, edit that rule in place and keep both pieces of evidence.

There are **0 rules** below.

---

`

/** Make the tool's folder and its three files if missing; fold a workspace NOTES.md into the rules once. */
export function ensureExperience(root, tool, legacyNotes = null) {
  const dir = toolDir(root, tool)
  mkdirSync(join(dir, 'runs'), { recursive: true })
  const readmePath = join(dir, 'README.md')
  if (!existsSync(readmePath)) writeFileSync(readmePath, readme(tool))
  const ledger = join(dir, 'RUNS.md')
  if (!existsSync(ledger)) writeFileSync(ledger, LEDGER_HEAD(tool))
  const pitfalls = join(dir, 'PITFALLS.md')
  if (!existsSync(pitfalls)) {
    writeFileSync(pitfalls, PITFALLS_HEAD(tool))
    if (legacyNotes && existsSync(legacyNotes)) {
      const lines = readFileSync(legacyNotes, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*]\s+/, '').trim())
        .filter((l) => l && !l.startsWith('#'))
      if (lines.length) addRules(root, tool, lines.map((rule) => ({ evidence: 'Kept from the notes of an earlier run.', rule })))
      renameSync(legacyNotes, legacyNotes.replace(/\.md$/i, '.migrated.md'))
    }
  }
  return dir
}

/* ---------------- files, scoped to the tool's folder ---------------- */

/** Resolve a path inside the tool's folder; anything that escapes it, or is not a text file, is refused. */
export function resolveFile(root, tool, file) {
  const dir = toolDir(root, tool)
  const clean = String(file ?? '').replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!FILE_RE.test(clean) || clean.split('/').some((p) => p === '..')) throw new Error(`"${file}" is not a valid path inside ${tool}'s experience folder.`)
  if (!/\.(md|txt|json|csv)$/i.test(clean)) throw new Error('Only .md, .txt, .json and .csv files live in the experience folder.')
  const abs = resolve(dir, clean)
  if (relative(dir, abs).startsWith('..')) throw new Error(`"${file}" is outside ${tool}'s experience folder.`)
  return { abs, rel: clean }
}

export function listFiles(root, tool) {
  const dir = ensureExperience(root, tool)
  const files = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const st = statSync(p)
        files.push({ name: relative(dir, p).split(sep).join('/'), size: st.size, mtime: st.mtimeMs })
      }
    }
  }
  walk(dir)
  return files
}

export function readFile(root, tool, file) {
  ensureExperience(root, tool)
  const { abs } = resolveFile(root, tool, file)
  if (!existsSync(abs)) throw new Error(`There is no "${file}" in ${tool}'s experience folder.`)
  return readFileSync(abs, 'utf8')
}

/** Create or overwrite one file. */
export function writeFile(root, tool, file, content) {
  ensureExperience(root, tool)
  const { abs, rel } = resolveFile(root, tool, file)
  mkdirSync(dirname(abs), { recursive: true })
  const text = String(content ?? '')
  writeFileSync(abs, text.endsWith('\n') || text === '' ? text : text + '\n')
  return rel
}

/** Replace one exact passage in a file; the passage must occur exactly once. */
export function editFile(root, tool, file, find, replace) {
  ensureExperience(root, tool)
  const { abs, rel } = resolveFile(root, tool, file)
  if (!existsSync(abs)) throw new Error(`There is no "${file}" in ${tool}'s experience folder.`)
  const text = readFileSync(abs, 'utf8')
  const needle = String(find ?? '')
  if (!needle) throw new Error('find must not be empty.')
  const first = text.indexOf(needle)
  if (first === -1) throw new Error(`The passage to replace was not found in ${rel}. Read the file and copy it exactly.`)
  if (text.indexOf(needle, first + needle.length) !== -1) throw new Error(`The passage occurs more than once in ${rel}; include more context so it is unique.`)
  writeFileSync(abs, withCount(text.slice(0, first) + String(replace ?? '') + text.slice(first + needle.length)))
  return rel
}

/* ---------------- rules ---------------- */

export function ruleCount(text) {
  return (text.match(/^\*\*R\d+\*\*/gm) ?? []).length
}

/** Keep the "There are N rules below" line true after any edit to PITFALLS.md. */
function withCount(text) {
  if (!/There (?:is|are) \*\*\d+ rules?\*\* below\./.test(text)) return text
  const n = ruleCount(text)
  return text.replace(/There (?:is|are) \*\*\d+ rules?\*\* below\./, `There ${n === 1 ? 'is' : 'are'} **${n} rule${n === 1 ? '' : 's'}** below.`)
}

function endsWithPeriod(s) {
  return /[.!?]$/.test(s) ? s : s + '.'
}

/** Append new numbered rules (the tab's Keep button). Each lesson is {evidence, rule}; returns the numbers given. */
export function addRules(root, tool, lessons) {
  const dir = ensureExperience(root, tool)
  const file = join(dir, 'PITFALLS.md')
  let text = readFileSync(file, 'utf8')
  const numbers = []
  let n = ruleCount(text)
  const date = new Date().toISOString().slice(0, 10)
  for (const l of lessons) {
    const rule = String(l.rule ?? '').trim()
    if (!rule) continue
    n += 1
    numbers.push(n)
    const evidence = String(l.evidence ?? '').trim() || `Learned on ${date}.`
    text = text.trimEnd() + `\n\n**R${n}** ${endsWithPeriod(evidence)} **${endsWithPeriod(rule)}**\n`
  }
  writeFileSync(file, withCount(text))
  return numbers
}

/* ---------------- the ledger ---------------- */

export function readLedger(root, tool) {
  const file = join(toolDir(root, tool), 'RUNS.md')
  if (!existsSync(file)) return []
  const rows = []
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\|\s*(\d+)\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|\s*$/.exec(line)
    if (m) rows.push({ number: Number(m[1]), date: m[2].trim(), asked: m[3].trim(), outcome: m[4].trim(), writeUp: m[5].trim(), note: m[6].trim() })
  }
  return rows
}

/* ---------------- for the tab and the prompt ---------------- */

/** Files and counts for the tool tab. */
export function summary(root, tool) {
  const dir = ensureExperience(root, tool)
  const rows = readLedger(root, tool)
  const outcomes = {}
  for (const r of rows) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1
  return { tool, dir, files: listFiles(root, tool), runs: rows.length, outcomes, rules: ruleCount(readFileSync(join(dir, 'PITFALLS.md'), 'utf8')) }
}

/**
 * How many characters of a tool's rules the system prompt carries; past it the prompt points at
 * PITFALLS.md. 24,000 from phase 2 prime until 2026-11-28 (0.1.0), a guard set by judgment. The
 * paper's experiment 1 grew a KiCAD library of 53 rules, 28,646 characters, in 15 runs, so 24,000
 * hid 9 of them. 0.1.1 raised it to 32,000; 0.1.2 to 100,000 (Amir's call, 2026-11-28), room for
 * a library about three and a half times that size. The rules ride on every model call of a run,
 * so each 4,000 characters is about 1,000 tokens re-read per call; a full 100,000 is about 25,000.
 */
export const RULES_PROMPT_MAX_CHARS = 100000

/** What the system prompt carries for one tool: every rule, and the last rows of the ledger. */
export function promptSection(root, tool, toolName, maxChars = RULES_PROMPT_MAX_CHARS) {
  const dir = ensureExperience(root, tool)
  const pitfalls = readFileSync(join(dir, 'PITFALLS.md'), 'utf8')
  const rules = pitfalls.split(/\n---\n/)[1]?.trim() ?? ''
  const rows = readLedger(root, tool).slice(-10)
  const parts = [`## Experience: ${toolName}`, '', `Folder: \`${dir}\`, reached through the experience tools with tool id \`${tool}\`.`, '']
  if (rules) {
    parts.push(`### Rules from earlier runs (${ruleCount(pitfalls)})`, '', rules.length > maxChars ? rules.slice(0, maxChars) + '\n\n(cut here: read PITFALLS.md for the rest)' : rules, '')
  } else parts.push('No rules recorded yet.', '')
  if (rows.length) {
    parts.push('### Recent runs', '', '| # | Date | What was asked | Outcome | Write-up |', '|---|---|---|---|---|')
    for (const r of rows) parts.push(`| ${r.number} | ${r.date} | ${r.asked} | ${r.outcome} | ${r.writeUp} |`)
    parts.push('')
  } else parts.push('No runs recorded yet.', '')
  return parts.join('\n')
}
