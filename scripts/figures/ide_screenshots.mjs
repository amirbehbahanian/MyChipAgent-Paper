// Screenshots of the experiments in the IDE itself: the installed Pallas14 (0.1.3) is started with a
// debugging port, each run's saved conversation is opened (which points the workspace at the run's
// folder), the tool's own view of the run's result is opened (the window's #open=<path> hook, the
// same one its --screenshot mode uses) and the window is captured at twice its pixel size.
//
//   node scripts/figures/ide_screenshots.mjs        writes results/figures/ide/<exp>-<run>-<view>.png
//
// The IDE window must be closed first. The IDE's settings.json and conversations.json are copied
// before and put back after, so the person's own workspace and conversation list are unchanged.
// Afterwards run `git status experiments` to confirm no run folder changed.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = join(root, 'results', 'figures', 'ide')
mkdirSync(out, { recursive: true })
const EXE = join(process.env.LOCALAPPDATA, 'Programs', 'Pallas14', 'Pallas14.exe')
const UD = join(process.env.APPDATA, 'pallas14-ide')
const PORT = 9333
const W = 1720, H = 1040, SCALE = 2
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const only = process.argv.slice(2)

const ledger = (exp) => Object.fromEntries(readFileSync(join(root, 'experiments', exp, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.run, r]))
const L = { exp1: ledger('exp1'), exp2: ledger('exp2') }
const shots = [
  ['exp2', 'A2', 'ngspice-ac', 'ngspice/output/rc-filter/ac.raw', 5000],
  ['exp2', 'A1', 'kicad-schematic', 'kicad/output/blinker-555/blinker-555-schematic.pdf', 8000],
  ['exp2', 'B3', 'openems-trace', 'openems/output/b3-tx-long/b3-tx-long.sparams.json', 6000],
  ['exp2', 'B4', 'elmer-board', 'elmer/output/regulator-b4-thermal/regulator-b4-thermal.thermal.json', 7000],
  ['exp2', 'B7', 'elmer-board-in-enclosure', 'elmer/output/regulator-b7-thermal/regulator-b7-thermal.thermal.json', 7000],
  ['exp2', 'B5r1', 'elmer-3d-sphere', 'elmer/output/sphere-b5/sphere-b5.thermal3d.json', 25000],
  ['exp2', 'B6', 'openems-waveguide-geometry', 'openems/output/wr90-b6-geom/wr90-b6-geom.preview.glb', 12000],
  ['exp2', 'B8r1', 'openems-board-in-enclosure', 'openems/output/b8-tx-field2/b8-tx-field2.field.json', 10000],
  ['exp2', 'B9r1', 'openems-absorption', 'openems/output/sphere-b9-sar/sphere-b9-sar.field.json', 10000],
  ['exp2', 'C1', 'elmer-whole-run', 'elmer/output/regulator-c1/regulator-c1.thermal.json', 7000],
  ['exp2', 'C1', 'openems-whole-run', 'openems/output/regulator-c1/regulator-c1.sparams.json', 6000],
  ['exp2', 'C1', 'freecad-fit-check', 'freecad/output/regulator-c1/fit-check.step', 60000],
  ['exp1', 'E09', 'kicad-schematic', 'kicad/output/ai-camera/ai-camera-schematic.pdf', 8000],
  ['exp1', 'E02', 'kicad-schematic', 'kicad/output/gaming-keypad/gaming-keypad-schematic.pdf', 8000],
].filter((s) => !only.length || only.includes(`${s[1]}-${s[2]}`) || only.includes(s[1]))

async function cdp() {
  for (let i = 0; i < 90; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
        let id = 0
        const waiting = new Map()
        ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id) } }
        const send = (method, params = {}) => new Promise((res) => { const k = ++id; waiting.set(k, res); ws.send(JSON.stringify({ id: k, method, params })) })
        return { send, close: () => ws.close() }
      }
    } catch { /* not up yet */ }
    await sleep(1000)
  }
  throw new Error('the IDE did not open its debugging port')
}

const evalJs = async (c, expr) => (await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result

async function main() {
  if (/Pallas14\.exe/i.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq Pallas14.exe', '/NH'], { encoding: 'utf8' }).stdout)) throw new Error('Close the IDE window first.')
  const bak = join(tmpdir(), `pallas-shots-${Date.now()}`)
  mkdirSync(bak, { recursive: true })
  for (const f of ['settings.json', 'conversations.json']) copyFileSync(join(UD, f), join(bak, f))
  const made = shots.map(([exp, run]) => join(root, 'experiments', exp, 'runs', run, 'workspace', '.pallas', 'converted')).filter((d, i, a) => a.indexOf(d) === i && !existsSync(d))
  const app = spawn(EXE, [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' })
  try {
    const c = await cdp()
    await c.send('Page.enable')
    await c.send('Runtime.enable')
    await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: SCALE, mobile: false })
    await sleep(10000)
    for (const [exp, run, view, rel, wait] of shots) {
      const conv = L[exp][run]?.conversation_id
      if (!conv) { console.log(`${run}: no conversation id`); continue }
      const ws = join(root, 'experiments', exp, 'runs', run, 'workspace')
      await evalJs(c, `window.pallas.settings.update({ workspace: ${JSON.stringify(ws)} }).then(() => 'ok', (e) => String(e))`)
      await evalJs(c, `location.hash = 'view=conversations&open=' + encodeURIComponent(${JSON.stringify(rel)}); location.reload(); 'ok'`)
      for (let k = 0; k < 20; k++) { const n = await evalJs(c, "document.querySelectorAll('button.hitmain').length"); if (n?.value > 0) break; await sleep(1000) }
      const clicked = await evalJs(c, `window.pallas.conversations.list().then((l) => { const bs = document.querySelectorAll('button.hitmain'); let i = l.findIndex((x) => x.id === ${JSON.stringify(conv)}); if (bs.length !== l.length) { const same = l.filter((x) => (x.workspace || '').toLowerCase() === ${JSON.stringify(ws.toLowerCase())}); i = same.findIndex((x) => x.id === ${JSON.stringify(conv)}); } const b = bs[i]; if (!b) return 'no button ' + i + ' of ' + bs.length + ' (list ' + l.length + ')'; b.click(); return 'ok' })`)
      if (clicked?.value !== 'ok') console.log(`${run}: conversation not opened in the panel: ${clicked?.value}`)
      await sleep(wait)
      // Back to the file tree in the side bar (the first button of the activity bar).
      await evalJs(c, `(() => { const b = document.querySelector('.activitybar button, nav button'); if (b) b.click(); return 'ok' })()`)
      await sleep(1500)
      await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: SCALE, mobile: false })
      await sleep(1000)
      // Nothing personal on the page: the home path becomes %USERPROFILE% in every visible text node.
      const home = process.env.USERPROFILE
      const user = home.split(/[\\/]/).pop()
      const left = await evalJs(c, `(() => { const re = new RegExp(${JSON.stringify(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\\\\\/g, '[\\\\\\\\/]+'))}, 'gi'); const u = new RegExp(${JSON.stringify(user)}, 'gi'); const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const v = n.nodeValue.replace(re, '%USERPROFILE%').replace(u, '%USERNAME%'); if (v !== n.nodeValue) n.nodeValue = v } for (const el of document.querySelectorAll('[title]')) el.title = el.title.replace(re, '%USERPROFILE%').replace(u, '%USERNAME%'); return document.body.innerText.toLowerCase().includes(${JSON.stringify(user.toLowerCase())}) ? 'LEFT' : 'clean' })()`)
      if (left?.value !== 'clean') { console.log(`${run} ${view}: the user name is still on the page; not saved`); continue }
      await sleep(500)
      const shot = await c.send('Page.captureScreenshot', { format: 'png' })
      const file = join(out, `${exp}-${run}-${view}.png`)
      writeFileSync(file, Buffer.from(shot.result.data, 'base64'))
      console.log(`${run} ${view} -> ${file.slice(root.length + 1)}`)
    }
    c.close()
  } finally {
    spawnSync('taskkill', ['/IM', 'Pallas14.exe', '/T', '/F'], { stdio: 'ignore' })
    await sleep(3000)
    for (const f of ['settings.json', 'conversations.json']) copyFileSync(join(bak, f), join(UD, f))
    // The CAD tab converts a STEP to a GLB in <workspace>/.pallas/converted (git-ignored); remove what this script made.
    for (const d of made) { rmSync(d, { recursive: true, force: true }); console.log(`removed ${d.slice(root.length + 1)}`) }
    console.log(`IDE settings and conversation list restored from ${bak}`)
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
