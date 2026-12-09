// Where both experiments stand, in one screen. Read docs/progress.md first, then run this.
//
//   node scripts/status.mjs
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
for (const exp of ['exp1', 'exp2']) {
  const schedule = join(root, 'experiments', exp, 'schedule.json')
  if (!existsSync(schedule)) {
    const split = join(root, 'experiments', exp, 'split.json')
    const cases = join(root, 'experiments', exp, exp === 'exp1' ? 'cases.json' : 'tasks.json')
    console.log(`${exp}: not scheduled yet (${existsSync(cases) ? 'cases written' : 'no cases'}, ${existsSync(split) ? 'split written' : 'no split'})`)
    continue
  }
  const runner = exp === 'exp2' ? [join(here, 'exp2', 'run.mjs'), '--status'] : [join(here, 'run-next.mjs'), '--exp', exp, '--status']
  const r = spawnSync(process.execPath, runner, { encoding: 'utf8' })
  process.stdout.write(r.stdout + (r.stderr ?? ''))
}
const progress = join(root, 'docs', 'progress.md')
if (existsSync(progress)) {
  const m = /## Where we are\s*\n([\s\S]*?)\n## /.exec(readFileSync(progress, 'utf8'))
  if (m) console.log('\ndocs/progress.md says:\n' + m[1].trim())
}
