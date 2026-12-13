// Make the arXiv upload from the paper's LaTeX sources.
//
// Why: arXiv compiles the TeX itself and rejects a TeX-made PDF. Its compiler sees only the
// uploaded folder, so every path must stay inside it, and it does not run BibTeX, so the
// bibliography goes in as the built main.bbl.
//
// Run after `latexmk` in docs/paper/latex (main.bbl must be current):
//   node scripts/paper/make-arxiv.mjs
// Writes docs/paper/build/arxiv/ and docs/paper/build/arxiv.zip (both ignored by git).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const latex = join(repo, 'docs', 'paper', 'latex')
const build = join(repo, 'docs', 'paper', 'build')
const figSrc = join(repo, 'results', 'figures', 'paper')
const out = join(build, 'arxiv')
const zip = join(build, 'arxiv.zip')

// arXiv keeps the source public, so whole-line comments (notes to ourselves) are dropped.
const noComments = (s) => s.split('\n').filter((l) => !/^\s*%/.test(l)).join('\n')

const bbl = join(build, 'main.bbl')
if (!existsSync(bbl)) throw new Error('No main.bbl: run latexmk in docs/paper/latex first.')

rmSync(out, { recursive: true, force: true })
rmSync(zip, { force: true })
mkdirSync(join(out, 'sections'), { recursive: true })
mkdirSync(join(out, 'figures'), { recursive: true })

// main.tex: figures from figures/, bibliography from the bundled main.bbl, pdfLaTeX forced.
let main = readFileSync(join(latex, 'main.tex'), 'utf8')
const swaps = [
  [/\\graphicspath\{\{[^}]*\}\}/, '\\graphicspath{{figures/}}'],
  [/\\bibliography\{[^}]*\}/, '\\bibliography{main}'],
]
for (const [re, to] of swaps) {
  if (!re.test(main)) throw new Error(`main.tex: pattern not found: ${re}`)
  main = main.replace(re, to)
}
main = '\\pdfoutput=1\n' + noComments(main)
writeFileSync(join(out, 'main.tex'), main)

// The sections, and every figure they or main.tex include.
const texts = [main]
for (const f of readdirSync(join(latex, 'sections')).filter((f) => f.endsWith('.tex'))) {
  const body = noComments(readFileSync(join(latex, 'sections', f), 'utf8'))
  writeFileSync(join(out, 'sections', f), body)
  texts.push(body)
}
const figs = new Set()
for (const t of texts) {
  for (const m of t.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) figs.add(m[1])
}
for (const f of figs) {
  const src = join(figSrc, f)
  if (!existsSync(src)) throw new Error(`Figure not found: ${src}`)
  cpSync(src, join(out, 'figures', f))
}
cpSync(bbl, join(out, 'main.bbl'))

// Zip with Windows' own tar (bsdtar writes zip with -a); Git's GNU tar on the PATH cannot.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
execFileSync(tar, ['-a', '-c', '-f', '../arxiv.zip', 'main.tex', 'main.bbl', 'sections', 'figures'], { cwd: out, stdio: 'inherit' })
console.log(`arxiv: ${figs.size} figures, ${texts.length - 1} sections -> ${zip}`)
