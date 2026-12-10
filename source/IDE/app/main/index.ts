/**
 * Electron main process entry. Creates the window and the backend; the
 * backend does everything else (see backend.ts).
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, app, protocol, shell } from 'electron'
import { Backend, FILE_SCHEME } from './backend'

// The workspace file protocol must be declared before the app is ready. It is
// standard and secure so fetch() and <iframe> treat it like https, and streams.
protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])

// One user-data folder for the app run from the tree and the installed app
// (phase 7, 2026-11-07): sign-ins, settings, the experience repo and the
// FreeCAD profile are shared, so the installed exe runs on the same accounts.
// Electron would otherwise name the folder after the product name once packaged.
app.setPath('userData', join(app.getPath('appData'), 'pallas14-ide'))

const here = dirname(fileURLToPath(import.meta.url))
let backend: Backend | null = null

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#070a11',
    title: 'Pallas14',
    // The app's own icon, cut from the website logo, for the window and taskbar when run from the
    // tree; the installed exe carries build/icon.ico as well. resources/ ships beside out/.
    icon: join(here, '../../resources/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // ESM preload scripts need the sandbox off; context isolation still
      // keeps the renderer away from Node.
      sandbox: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  // Links open in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  // `--view kicad` opens on that side view and `--open kicad/output/x.pdf` opens that file tab; used by the screenshot mode.
  const viewArg = process.argv.indexOf('--view')
  const openArg = process.argv.indexOf('--open')
  const parts: string[] = []
  if (viewArg !== -1 && process.argv[viewArg + 1]) parts.push(`view=${process.argv[viewArg + 1]}`)
  if (openArg !== -1 && process.argv[openArg + 1]) parts.push(`open=${encodeURIComponent(process.argv[openArg + 1])}`)
  const hash = parts.join('&')
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void win.loadURL(hash ? `${devUrl}#${hash}` : devUrl)
  else void win.loadFile(join(here, '../renderer/index.html'), hash ? { hash } : undefined)
  return win
}

app.whenReady().then(async () => {
  // `Pallas14.exe --run <file>` sends one prompt through the window's own backend
  // without a window and exits (phase 7): the paper's experiments on the installed app.
  const runArg = process.argv.indexOf('--run')
  if (runArg !== -1 && process.argv[runArg + 1]) {
    const { runHeadless } = await import('./run')
    let code = 1
    try {
      code = await runHeadless(process.argv[runArg + 1])
    } catch (err) {
      process.stderr.write(`run failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }
  // `electron . --smoke` runs the headless checks and exits with their status.
  if (process.argv.includes('--smoke')) {
    const { runSmoke } = await import('./smoke')
    let code = 1
    try {
      code = await runSmoke()
    } catch (err) {
      process.stderr.write(`smoke failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-fresh anthropic|openai` is the phase 1 gate: install KiCAD if missing, then one real board run.
  const fresh = process.argv.indexOf('--gate-fresh')
  if (fresh !== -1) {
    const { runGateFresh } = await import('./gate')
    let code = 1
    try {
      code = await runGateFresh((process.argv[fresh + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-fresh failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-compact anthropic|openai` checks that a compacted conversation keeps working.
  const compact = process.argv.indexOf('--gate-compact')
  if (compact !== -1) {
    const { runGateCompact } = await import('./gate')
    let code = 1
    try {
      code = await runGateCompact((process.argv[compact + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-compact failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-freecad anthropic|openai` is the phase 2 gate: a phase 1 board gets an enclosure and two fit-checks.
  const gateFreecad = process.argv.indexOf('--gate-freecad')
  if (gateFreecad !== -1) {
    const { runGateFreecad } = await import('./gate-freecad')
    let code = 1
    try {
      code = await runGateFreecad((process.argv[gateFreecad + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-freecad failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --spike-freecad` starts the FreeCAD window the IDE's way and measures the tools through it (phase 2, step 3).
  if (process.argv.includes('--spike-freecad')) {
    const { runSpikeFreecad } = await import('./spike-freecad')
    let code = 1
    try {
      code = await runSpikeFreecad()
    } catch (err) {
      process.stderr.write(`spike-freecad failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --setup-freecad [currentuser|allusers]` installs FreeCAD, prepares the vendor server's packages, and lists its tools (phase 2).
  const setupFreecad = process.argv.indexOf('--setup-freecad')
  if (setupFreecad !== -1) {
    const { runSetupFreecad } = await import('./setup-freecad')
    let code = 1
    try {
      code = await runSetupFreecad(process.argv[setupFreecad + 1] === 'allusers' ? 'allusers' : 'currentuser')
    } catch (err) {
      process.stderr.write(`setup-freecad failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --setup-ngspice` installs ngspice (download, unpack) and lists the IDE's ngspice server's tools (phase 3).
  if (process.argv.includes('--setup-ngspice')) {
    const { runSetupNgspice } = await import('./setup-ngspice')
    let code = 1
    try {
      code = await runSetupNgspice()
    } catch (err) {
      process.stderr.write(`setup-ngspice failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-ngspice anthropic|openai` is the phase 3 gate: a netlist, a transient and an AC run, named measurements, raw files that parse.
  const gateNgspice = process.argv.indexOf('--gate-ngspice')
  if (gateNgspice !== -1) {
    const { runGateNgspice } = await import('./gate-ngspice')
    let code = 1
    try {
      code = await runGateNgspice((process.argv[gateNgspice + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-ngspice failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --setup-elmer` installs Elmer and Gmsh (download, unpack), lists the IDE's Elmer server's tools, and runs the reference checks (phase 4).
  if (process.argv.includes('--setup-elmer')) {
    const { runSetupElmer } = await import('./setup-elmer')
    let code = 1
    try {
      code = await runSetupElmer()
    } catch (err) {
      process.stderr.write(`setup-elmer failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer anthropic|openai` is the phase 4 gate: a real board gets a thermal run with a plausible hotspot at its highest-power part.
  const gateElmer = process.argv.indexOf('--gate-elmer')
  if (gateElmer !== -1) {
    const { runGateElmer } = await import('./gate-elmer')
    let code = 1
    try {
      code = await runGateElmer((process.argv[gateElmer + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-elmer failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --setup-openems` installs openEMS, the IDE's Python and its packages (download, unpack, pip), lists the IDE's openEMS server's tools, and runs one check solve (phase 5).
  if (process.argv.includes('--setup-openems')) {
    const { runSetupOpenems } = await import('./setup-openems')
    let code = 1
    try {
      code = await runSetupOpenems()
    } catch (err) {
      process.stderr.write(`setup-openems failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-openems anthropic|openai` is the phase 5 gate: a trace on a real board gets S-parameters whose power balance closes and whose impedance is near the closed-form value.
  const gateOpenems = process.argv.indexOf('--gate-openems')
  if (gateOpenems !== -1) {
    const { runGateOpenems } = await import('./gate-openems')
    let code = 1
    try {
      code = await runGateOpenems((process.argv[gateOpenems + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-openems failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer-3d anthropic|openai` is the phase 4 prime gate: the closed-form 3D checks, a control prompt that must run the slab, and a detailed ask that must run the 3D tool on real geometry.
  const gateElmer3d = process.argv.indexOf('--gate-elmer-3d')
  if (gateElmer3d !== -1) {
    const { runGateElmer3d } = await import('./gate-elmer-3d')
    let code = 1
    try {
      code = await runGateElmer3d((process.argv[gateElmer3d + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-elmer-3d failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer-structural anthropic|openai` is the phase 4 prime prime (a) gate: the closed-form structural checks, a control prompt that must run the slab, "the stress in the enclosure when the board heats" that must run thermal then thermal stress, "will it resonate" that must run a modal analysis, and an under-specified ask that must be answered with questions.
  const gateElmerStructural = process.argv.indexOf('--gate-elmer-structural')
  if (gateElmerStructural !== -1) {
    const { runGateElmerStructural } = await import('./gate-elmer-structural')
    let code = 1
    try {
      code = await runGateElmerStructural((process.argv[gateElmerStructural + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-elmer-structural failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer-flow anthropic|openai [--with-slow]` is the phase 4 prime prime (b) gate: the closed-form flow checks, a control prompt that must run the slab, a vent pressure-drop ask that must run the flow tool, and a rotating-fan ask that must be declined with an inlet speed offered.
  const gateElmerFlow = process.argv.indexOf('--gate-elmer-flow')
  if (gateElmerFlow !== -1) {
    const { runGateElmerFlow } = await import('./gate-elmer-flow')
    let code = 1
    try {
      code = await runGateElmerFlow((process.argv[gateElmerFlow + 1] ?? 'anthropic') as 'anthropic' | 'openai', process.argv.includes('--with-slow'))
    } catch (err) {
      process.stderr.write(`gate-elmer-flow failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer-coupled anthropic|openai` is the phase 4 prime prime (c) gate: the flap-in-a-channel run with no agent (the two solvers' force sums must agree), a control prompt that must run the slab, a bending-flap ask that must run the coupled tool, a moving-piston ask that must run it as a prescribed motion, and a rotating-impeller ask that must be declined.
  const gateElmerCoupled = process.argv.indexOf('--gate-elmer-coupled')
  if (gateElmerCoupled !== -1) {
    const { runGateElmerCoupled } = await import('./gate-elmer-coupled')
    let code = 1
    try {
      code = await runGateElmerCoupled((process.argv[gateElmerCoupled + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-elmer-coupled failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-elmer-raw anthropic|openai` is the phase 4 prime prime (d) gate: an electrostatics input (no structured tool covers it) must give the parallel-plate capacitance, the agent must run it unchanged through the expert tier, and a thermal ask must not touch it.
  const gateElmerRaw = process.argv.indexOf('--gate-elmer-raw')
  if (gateElmerRaw !== -1) {
    const { runGateElmerRaw } = await import('./gate-elmer-raw')
    let code = 1
    try {
      code = await runGateElmerRaw((process.argv[gateElmerRaw + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-elmer-raw failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-openems-field anthropic|openai` is the phase 4 prime prime prime (a) gate: the dipole and coax checks pass with no agent; a trace ask runs the trace tool only; an antenna ask runs one field run and quotes dBi; an under-specified waveguide ask is answered with questions; an ask over the budget is refused with the estimate.
  const gateOpenemsField = process.argv.indexOf('--gate-openems-field')
  if (gateOpenemsField !== -1) {
    const { runGateOpenemsField } = await import('./gate-openems-field')
    let code = 1
    try {
      code = await runGateOpenemsField((process.argv[gateOpenemsField + 1] ?? 'anthropic') as 'anthropic' | 'openai')
    } catch (err) {
      process.stderr.write(`gate-openems-field failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate-pipeline anthropic|openai [--without freecad|ngspice|elmer|openems]` is the phase 6 gate: one prompt takes one new board through every tool, each handed the file the one before wrote; with --without, that tool must be skipped with a reason and the rest must still run.
  const gatePipeline = process.argv.indexOf('--gate-pipeline')
  if (gatePipeline !== -1) {
    const { runGatePipeline, OPTIONAL_TOOLS } = await import('./gate-pipeline')
    const withoutAt = process.argv.indexOf('--without')
    const without = withoutAt !== -1 ? process.argv[withoutAt + 1] : null
    let code = 1
    try {
      if (without && !(OPTIONAL_TOOLS as string[]).includes(without)) throw new Error(`--without takes one of ${OPTIONAL_TOOLS.join(', ')}`)
      code = await runGatePipeline((process.argv[gatePipeline + 1] ?? 'anthropic') as 'anthropic' | 'openai', (without as 'freecad' | 'ngspice' | 'elmer' | 'openems' | null) ?? null)
    } catch (err) {
      process.stderr.write(`gate-pipeline failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --setup-kicad [currentuser|allusers]` installs KiCAD and its Python packages headlessly.
  const setup = process.argv.indexOf('--setup-kicad')
  if (setup !== -1) {
    const { runSetupKicad } = await import('./gate')
    let code = 1
    try {
      code = await runSetupKicad((process.argv[setup + 1] === 'allusers' ? 'allusers' : 'currentuser') as 'currentuser' | 'allusers')
    } catch (err) {
      process.stderr.write(`setup failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  // `electron . --gate anthropic|openai` runs one real prompt that creates a KiCAD project.
  // `electron . --gate-resume anthropic|openai --step 1|2` checks that a conversation resumes after a restart.
  const gate = process.argv.indexOf('--gate')
  const gateResume = process.argv.indexOf('--gate-resume')
  if (gate !== -1 || gateResume !== -1) {
    const { runGate, runGateResume } = await import('./gate')
    let code = 1
    try {
      if (gateResume !== -1) {
        const stepArg = process.argv.indexOf('--step')
        const step = stepArg !== -1 ? Number(process.argv[stepArg + 1]) : 1
        code = await runGateResume((process.argv[gateResume + 1] ?? 'anthropic') as 'anthropic' | 'openai', step)
      } else {
        code = await runGate((process.argv[gate + 1] ?? 'anthropic') as 'anthropic' | 'openai')
      }
    } catch (err) {
      process.stderr.write(`gate failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    }
    app.exit(code)
    return
  }

  backend = new Backend()
  protocol.handle(FILE_SCHEME, (req) => backend!.serveFile(req))
  const win = createWindow()
  backend.attach(win)

  // `electron . --screenshot <file>` renders the workbench, captures it, and exits.
  // With `--prompt "<text>"` it first sends that prompt through the backend, as the window
  // would, waits for the run to finish, then captures.
  const shot = process.argv.indexOf('--screenshot')
  if (shot !== -1 && process.argv[shot + 1]) {
    const file = process.argv[shot + 1]
    const promptArg = process.argv.indexOf('--prompt')
    const prompt = promptArg !== -1 ? process.argv[promptArg + 1] : null
    // `--wait <ms>` gives a viewer (a conversion, a mesh load) time to finish before the capture.
    const waitArg = process.argv.indexOf('--wait')
    const wait = waitArg !== -1 ? Number(process.argv[waitArg + 1]) || 2500 : 2500
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (prompt && backend) {
          // The renderer adds the user entry itself when typing; mirror that here.
          win.webContents.send('agent:event', { type: 'log', line: 'screenshot mode: sending prompt' })
          try {
            await backend.sendFromShell(prompt)
          } catch (err) {
            process.stderr.write(`prompt failed: ${err instanceof Error ? err.message : String(err)}\n`)
          }
          await new Promise((r) => setTimeout(r, 1500))
        }
        const img = await win.webContents.capturePage()
        const { writeFileSync } = await import('node:fs')
        writeFileSync(file, img.toPNG())
        await backend?.shutdown()
        app.exit(0)
      }, wait)
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && backend) backend.attach(createWindow())
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void backend?.shutdown()
})
