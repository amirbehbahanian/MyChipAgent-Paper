/**
 * Models for the schematic-to-simulation hand-off (phase 3′, way 2).
 *
 * KiCAD's SPICE export writes `D1 __D1` for a symbol that carries no
 * simulation fields: no pins, no model. This module turns those stubs into
 * device lines with generic models, using KiCAD's XML netlist for the pins
 * and nets the stub lacks, and names every substitution so the agent and the
 * person know a generic part stood in. A model file the person put in
 * `ngspice/input/` wins over a generic one when its name matches the part.
 *
 * Facts measured on 2026-10-11 (KiCAD 10.0.7, ngspice 47):
 *
 * - The XML netlist names nets as the schematic does (`/OUT`, `/GND`,
 *   `unconnected-(R3-Pad2)`); the SPICE export writes the same names except
 *   that `/GND` becomes `GND` and parentheses become underscores
 *   (`unconnected-_R3-Pad2_`). Learned names from the passives win over the rule.
 * - KiCAD's symbol pins carry names (`K`, `A`; `C`, `B`, `E`; `GND`, `TRIG`,
 *   `OUT`, `~{RST}`, `CONT`, `THRES`, `DISCH`, `VCC`; `IN`, `GND`, `OUT`), given
 *   in the XML as `pinfunction="NAME_NUMBER"`. Dual and quad op-amps have
 *   unnamed output pins, so those are mapped by pin number.
 * - ngspice reads `GND` as ground and keeps `/OUT` style names unchanged.
 * - The behavioural 555 below blinks at 1.009 Hz on the phase 1 blinker's
 *   parts (10 k, 100 k, 6.8 µF), against the textbook 1.008 Hz.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ---------------- the generic models ---------------- */

const MODELS = {
  D_GENERIC: ['.model D_GENERIC D(is=2.52n rs=0.568 n=1.752 cjo=4p m=0.4 tt=20n bv=100 ibv=100u)'],
  D_SCHOTTKY_GENERIC: ['.model D_SCHOTTKY_GENERIC D(is=1e-7 rs=0.5 n=1.02 cjo=10p bv=40 ibv=1u)'],
  LED_GENERIC: ['.model LED_GENERIC D(is=1e-20 n=1.8 rs=1.5 cjo=20p)'],
  NPN_GENERIC: ['.model NPN_GENERIC NPN(is=1e-14 bf=200 vaf=100 ikf=0.3 rb=10 re=0.1 rc=1 cjc=4p cje=8p tf=300p tr=50n)'],
  PNP_GENERIC: ['.model PNP_GENERIC PNP(is=1e-14 bf=180 vaf=100 ikf=0.3 rb=10 re=0.1 rc=1 cjc=6p cje=10p tf=400p tr=60n)'],
  NMOS_GENERIC: ['.model NMOS_GENERIC VDMOS(vto=2 kp=1 lambda=0.01 rd=0.1 rs=0.05 cgs=300p cgd=50p)'],
  PMOS_GENERIC: ['.model PMOS_GENERIC VDMOS(PCHAN vto=-2 kp=1 lambda=0.01 rd=0.15 rs=0.08 cgs=300p cgd=50p)'],
  NE555_GENERIC: [
    '* Behavioural 555 timer: two comparators at 1/3 and 2/3 of VCC, an SR latch, a rail-to-rail output, a discharge switch.',
    '.subckt NE555_GENERIC GND TRIG OUT RESET CTRL THRES DISCH VCC',
    'R1 VCC CTRL 5k',
    'R2 CTRL n23 5k',
    'R3 n23 GND 5k',
    'B_S s 0 V = (V(TRIG,GND) < V(n23,GND)) ? 1 : 0',
    'B_R r 0 V = (V(THRES,GND) > V(CTRL,GND)) ? 1 : 0',
    'B_Q qn 0 V = (V(RESET,GND) < 0.7) ? 0 : ((V(s) > 0.5) ? 1 : ((V(r) > 0.5) ? 0 : ((V(q) > 0.5) ? 1 : 0)))',
    'RQ qn q 100',
    'CQ q 0 10p',
    'B_OUT o GND V = (V(q) > 0.5) ? V(VCC,GND) - 0.1 : 0.05',
    'R_OUT o OUT 10',
    'S_DIS DISCH GND 0 q SW_DIS',
    '.model SW_DIS SW(ron=10 roff=100meg vt=-0.5 vh=0.1)',
    '.ends NE555_GENERIC',
  ],
  OPAMP_GENERIC: [
    '* Behavioural op-amp: 100 dB open-loop gain, one pole at 10 Hz (about 1 MHz gain-bandwidth), output within 1 V of each rail.',
    '.subckt OPAMP_GENERIC INP INN VCC VEE OUT',
    'RIN INP INN 10meg',
    'B_G n1 0 V = 100k * V(INP,INN)',
    'R1 n1 n2 1k',
    'C1 n2 0 15.9u',
    'B_O n3 0 V = max(min(V(n2), V(VCC) - 1), V(VEE) + 1)',
    'ROUT n3 OUT 50',
    '.ends OPAMP_GENERIC',
  ],
}

/** A fixed-output regulator as a behavioural subcircuit, one per nominal voltage. */
function regulatorModel(vnom) {
  const name = `LDO_${String(vnom).replace('.', 'V')}_GENERIC`
  return {
    name,
    lines: [
      `* Behavioural linear regulator: output follows the input minus a 1.2 V dropout, up to ${vnom} V.`,
      `.subckt ${name} IN GND OUT`,
      `B_O n1 GND V = min(max(V(IN,GND) - 1.2, 0), ${vnom})`,
      'R1 n1 OUT 0.05',
      'R2 IN GND 100k',
      `.ends ${name}`,
    ],
  }
}

const PNP_PARTS = /^(2N3906|2N2907|2N5401|BC55[6-9]|BC32[7-9]|BC807|BC80[8-9]|BC85[6-9]|BC516|BC640|MMBT3906|MMBT2907|TIP42|TIP32|TIP125|TIP127|S8550|BD140|BD136|2SA\d+)/i
const PMOS_PARTS = /^(IRF9\d+|IRF4905|BSS84|AO340[17]|FQP27P06|SI230[13]|DMG2305|IRLML640[12]|NDP6020P|IRF7416|FDN340P|FDN338P|DMP\d+)/i

/* ---------------- KiCAD's XML netlist ---------------- */

/**
 * The parts of KiCAD's XML netlist the adapter needs: components (reference,
 * value, library and part, fields) and nets (name, nodes with pin numbers and
 * pin names). A small purpose-built reader; the format is KiCAD's own and stable.
 */
export function parseKicadXml(text) {
  const comps = new Map()
  const compRe = /<comp\s+ref="([^"]+)"[^>]*>([\s\S]*?)<\/comp>/g
  for (let m = compRe.exec(text); m; m = compRe.exec(text)) {
    const body = m[2]
    const value = /<value>([^<]*)<\/value>/.exec(body)?.[1] ?? ''
    const lib = /<libsource\s+lib="([^"]*)"\s+part="([^"]*)"/.exec(body)
    const fields = {}
    const fieldRe = /<field\s+name="([^"]+)"[^>]*>([^<]*)<\/field>/g
    for (let f = fieldRe.exec(body); f; f = fieldRe.exec(body)) fields[f[1]] = f[2]
    comps.set(m[1], { ref: m[1], value: decode(value), lib: lib ? decode(lib[1]) : '', part: lib ? decode(lib[2]) : '', fields, pins: [] })
  }
  const nets = []
  const netRe = /<net\s+code="(\d+)"\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/net>/g
  for (let m = netRe.exec(text); m; m = netRe.exec(text)) {
    const name = decode(m[2])
    const nodeRe = /<node\s+ref="([^"]+)"\s+pin="([^"]+)"(?:\s+pinfunction="([^"]*)")?/g
    const nodes = []
    for (let n = nodeRe.exec(m[3]); n; n = nodeRe.exec(m[3])) {
      const ref = n[1]
      const pin = n[2]
      const fn = n[3] ? decode(n[3]) : ''
      // pinfunction is "NAME_NUMBER"; a pin with no name shows as "_NUMBER" or is absent.
      const pinName = fn.endsWith(`_${pin}`) ? fn.slice(0, -(pin.length + 1)) : fn
      nodes.push({ ref, pin, pinName })
      comps.get(ref)?.pins.push({ pin, pinName, net: name })
    }
    nets.push({ name, nodes })
  }
  return { components: [...comps.values()], nets }
}

function decode(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** The name KiCAD's SPICE export gives a net the XML calls `name` (measured 2026-10-11). */
export function spiceNetName(name) {
  if (name === '/GND' || name === 'GND') return 'GND'
  return name.replace(/[()]/g, '_').replace(/\s+/g, '_')
}

/* ---------------- the person's own model files ---------------- */

/** `.subckt` and `.model` definitions found in the files of a folder (`ngspice/input/`), by name. */
export function scanModelFiles(dir) {
  const found = new Map()
  if (!dir || !existsSync(dir)) return found
  let files = []
  try {
    files = readdirSync(dir).filter((f) => /\.(lib|sub|subckt|cir|sp|mod|model|txt|inc)$/i.test(f))
  } catch {
    return found
  }
  for (const f of files) {
    let text = ''
    try {
      text = readFileSync(join(dir, f), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const sub = /^\s*\.subckt\s+(\S+)\s+(.*)$/i.exec(line)
      if (sub) {
        const pins = sub[2].split(/\s+/).filter((t) => t && !t.includes('=') && !/^params:$/i.test(t))
        found.set(sub[1].toLowerCase(), { kind: 'subckt', name: sub[1], file: f, pins })
        continue
      }
      const mod = /^\s*\.model\s+(\S+)\s+(\w+)/i.exec(line)
      if (mod) found.set(mod[1].toLowerCase(), { kind: 'model', name: mod[1], type: mod[2].toUpperCase(), file: f, pins: [] })
    }
  }
  return found
}

/* ---------------- matching a symbol to a model ---------------- */

const REMOVE_LIBS = /^(Connector|Connector_Generic|Connector_Generic_MountingPin|Connector_Generic_Shielded|Mechanical|Graphic|power|Fiducial)$/i
const REMOVE_PARTS = /^(TestPoint|Fiducial|MountingHole|Logo|PWR_FLAG|Jumper|Conn_)/i

function pinByName(comp, ...names) {
  const want = names.map((n) => n.toLowerCase())
  return comp.pins.find((p) => want.includes(p.pinName.toLowerCase().replace(/[~{}]/g, '')))
}

function pinByNumber(comp, number) {
  return comp.pins.find((p) => p.pin === String(number))
}

/** Which generic model a symbol gets, how its pins map, or why it gets none. */
export function classify(comp) {
  const lib = comp.lib
  const part = comp.part
  const value = comp.value
  const id = `${lib}:${part}`
  const upper = `${part} ${value}`.toUpperCase()
  if (REMOVE_LIBS.test(lib) || REMOVE_PARTS.test(part) || /^(Conn_|TestPoint|MountingHole)/i.test(part)) {
    return { action: 'remove', why: 'a connector, a mechanical part or a power flag has no electrical model; its nets stay as they are' }
  }
  if (/555/.test(upper) || lib === 'Timer') {
    return {
      action: 'subckt',
      model: 'NE555_GENERIC',
      pins: [pinByName(comp, 'GND'), pinByName(comp, 'TRIG', 'TR'), pinByName(comp, 'OUT', 'Q'), pinByName(comp, 'RST', 'RESET', 'R'), pinByName(comp, 'CONT', 'CTRL', 'CV', 'CONTROL'), pinByName(comp, 'THRES', 'TH', 'THR'), pinByName(comp, 'DISCH', 'DIS', 'DISCHARGE'), pinByName(comp, 'VCC', 'VDD', 'V+')],
      order: 'GND TRIG OUT RESET CTRL THRES DISCH VCC',
      note: 'a behavioural 555 (comparators at 1/3 and 2/3 VCC, latch, discharge switch); timing matches the textbook formula within 0.1 percent, output levels and current limits are idealised',
    }
  }
  if (lib === 'Device' && /^LED/i.test(part)) return diode(comp, 'LED_GENERIC', 'a generic red LED: about 1.9 V at 10 mA')
  if (lib === 'Device' && /^D_Schottky/i.test(part)) return diode(comp, 'D_SCHOTTKY_GENERIC', 'a generic small Schottky diode: about 0.3 V at 10 mA, 40 V')
  if (lib === 'Device' && /^D_Zener/i.test(part)) {
    const v = /(\d+(?:[.,]\d+)?)\s*V/i.exec(value)?.[1]?.replace(',', '.') ?? /(\d)V(\d)/i.exec(value)?.slice(1).join('.') ?? null
    const bv = v ? Number(v) : 5.1
    const name = `D_ZENER_${String(bv).replace('.', 'V')}_GENERIC`
    return { ...diode(comp, name, `a generic Zener at ${bv} V${v ? ' (read from the value)' : ' (no voltage in the value; 5.1 V assumed)'}`), extraModel: [`.model ${name} D(is=1e-14 n=1 rs=1 bv=${bv} ibv=5m)`] }
  }
  if (lib === 'Device' && /^D(_|$)/i.test(part)) return diode(comp, 'D_GENERIC', 'a generic small-signal silicon diode (1N4148-like)')
  if (lib === 'Transistor_BJT' || (lib === 'Device' && /^Q_(NPN|PNP)/i.test(part))) {
    const pnp = /PNP/i.test(part) || PNP_PARTS.test(part) || PNP_PARTS.test(value)
    const pins = [pinByName(comp, 'C'), pinByName(comp, 'B'), pinByName(comp, 'E')]
    return { action: 'device', letter: 'Q', model: pnp ? 'PNP_GENERIC' : 'NPN_GENERIC', pins, order: 'C B E', note: `a generic ${pnp ? 'PNP' : 'NPN'} (${pnp ? '2N3906' : '2N3904'}-like, beta 200)${/PNP|NPN/i.test(part) ? '' : '; polarity taken from the part name'}` }
  }
  if (lib === 'Transistor_FET' || (lib === 'Device' && /^Q_(NMOS|PMOS)/i.test(part))) {
    const pmos = /PMOS/i.test(part) || PMOS_PARTS.test(part) || PMOS_PARTS.test(value)
    const pins = [pinByName(comp, 'D'), pinByName(comp, 'G'), pinByName(comp, 'S')]
    return { action: 'device', letter: 'M', model: pmos ? 'PMOS_GENERIC' : 'NMOS_GENERIC', pins, order: 'D G S', note: `a generic ${pmos ? 'P' : 'N'}-channel MOSFET (threshold ${pmos ? '-2' : '2'} V, 1 A/V²)${/MOS/i.test(part) ? '' : '; polarity taken from the part name'}` }
  }
  if (lib === 'Regulator_Linear' || /^(L?78\d\d|LM1117|AMS1117|LD1117|AP1117|MCP170[02]|LM7805|LM317)/i.test(part)) {
    const m = /(\d+(?:\.\d+)?)V?$/.exec(value) ?? /-(\d+(?:\.\d+)?)/.exec(part) ?? /78(\d\d)/.exec(part) ?? /S(\d)(\d)TR/.exec(part)
    let vnom = 5
    let how = 'no output voltage found in the value; 5 V assumed'
    if (m) {
      vnom = m.length === 3 ? Number(`${m[1]}.${m[2]}`) : /78(\d\d)/.test(m[0]) ? Number(m[1]) : Number(m[1])
      how = `output ${vnom} V read from the part name or value`
    }
    const reg = regulatorModel(vnom)
    const pins = [pinByName(comp, 'IN', 'VI', 'VIN', 'INPUT'), pinByName(comp, 'GND', 'ADJ', 'COM'), pinByName(comp, 'OUT', 'VO', 'VOUT', 'OUTPUT')]
    return { action: 'subckt', model: reg.name, extraModel: reg.lines, pins, order: 'IN GND OUT', note: `a behavioural fixed regulator, ${how}, 1.2 V dropout` }
  }
  if (lib === 'Amplifier_Operational' || id === 'Simulation_SPICE:OPAMP' || /^(LM358|LM324|LM741|TL07[1-4]|TL08[1-4]|NE553[24]|MCP600[1-4]|OPA2?134|LM4562|OPA\d+|AD8\d+)/i.test(part)) {
    return opamps(comp)
  }
  return { action: 'needs', why: `no generic model for ${id} ("${value}"); add a .model or .subckt for it, put a model file in ngspice/input/, or set its Sim.* fields in KiCAD` }
}

function diode(comp, model, note) {
  return { action: 'device', letter: 'D', model, pins: [pinByName(comp, 'A', '+'), pinByName(comp, 'K', 'C', '-')], order: 'A K', note }
}

/** One or several op-amps in a package: by pin name for a single, by pin number for the common duals and quads. */
function opamps(comp) {
  const vp = pinByName(comp, 'V+', 'VCC', 'VDD', 'V+_', 'VS+')
  const vn = pinByName(comp, 'V-', 'VEE', 'VSS', 'GND', 'VS-')
  const count = comp.pins.length
  const units = []
  const plus = comp.pins.filter((p) => p.pinName === '+')
  if (plus.length <= 1) {
    units.push([pinByName(comp, '+'), pinByName(comp, '-'), comp.pins.find((p) => p.pinName === 'OUT' || p.pinName === '' || p.pinName === '~') ?? null])
  } else if (count === 8 && plus.length === 2) {
    units.push([pinByNumber(comp, 3), pinByNumber(comp, 2), pinByNumber(comp, 1)], [pinByNumber(comp, 5), pinByNumber(comp, 6), pinByNumber(comp, 7)])
  } else if (count === 14 && plus.length === 4) {
    units.push([pinByNumber(comp, 3), pinByNumber(comp, 2), pinByNumber(comp, 1)], [pinByNumber(comp, 5), pinByNumber(comp, 6), pinByNumber(comp, 7)], [pinByNumber(comp, 10), pinByNumber(comp, 9), pinByNumber(comp, 8)], [pinByNumber(comp, 12), pinByNumber(comp, 13), pinByNumber(comp, 14)])
  } else {
    return { action: 'needs', why: `${comp.ref} looks like an op-amp with ${plus.length} amplifiers in ${count} pins, a package the generic mapping does not know; add a .subckt for it` }
  }
  return {
    action: 'subckt',
    model: 'OPAMP_GENERIC',
    units: units.map((u) => [u[0], u[1], vp, vn, u[2]]),
    order: '+ - V+ V- OUT',
    note: `a behavioural op-amp (100 dB, about 1 MHz gain-bandwidth, output within 1 V of the rails)${units.length > 1 ? `, ${units.length} amplifiers mapped by the standard ${count}-pin pinout` : ''}`,
  }
}

/* ---------------- the substitution ---------------- */

/**
 * Replace every `REF __REF` stub in KiCAD's SPICE export with a device line
 * and a model: the person's own model when `ngspice/input/` defines one with
 * the part's name, else a generic one. Returns the new netlist text and a
 * full account of what was done.
 */
export function substituteStubs(netlist, xmlText, inputDir) {
  const { components, nets } = parseKicadXml(xmlText)
  const byRef = new Map(components.map((c) => [c.ref, c]))
  const lines = netlist.replace(/\r\n/g, '\n').split('\n')
  const own = scanModelFiles(inputDir)

  // Net names as the SPICE export spells them: learned from the lines KiCAD wrote, else by rule.
  const nameMap = new Map()
  for (const line of lines) {
    const t = line.trim().split(/\s+/)
    if (t.length < 3 || !/^[RCL]/i.test(t[0]) || t[1].startsWith('__')) continue
    const comp = byRef.get(t[0])
    if (!comp) continue
    const pins = [...comp.pins].sort((a, b) => Number(a.pin) - Number(b.pin))
    pins.slice(0, 2).forEach((p, i) => nameMap.set(p.net, t[1 + i]))
  }
  const netOf = (p) => (p ? (nameMap.get(p.net) ?? spiceNetName(p.net)) : null)

  const substitutions = []
  const removed = []
  const needs = []
  const warnings = []
  const models = new Map()
  const includes = new Set()
  const out = []
  let endIndex = -1
  for (const rawLine of lines) {
    // A passive's value field often carries a rating after the value ("6.8uF 25V", "10k 1%").
    // ngspice reads that extra token as a model name, which breaks the part; keep the value only.
    const line = cleanPassive(rawLine, warnings)
    const t = line.trim().split(/\s+/)
    if (t.length === 2 && t[1] === `__${t[0]}`) {
      const ref = t[0]
      const comp = byRef.get(ref)
      if (!comp) {
        needs.push(`${ref}: KiCAD exported no model and the XML netlist does not list it`)
        out.push(`* ${ref}: no model and not in the XML netlist`)
        continue
      }
      const mine = own.get(comp.value.toLowerCase()) ?? own.get(comp.part.toLowerCase()) ?? own.get((comp.fields['Sim.Name'] ?? '').toLowerCase())
      if (mine) {
        const r = useOwn(comp, mine, netOf)
        if (r.lines) {
          out.push(`* ${ref}: ${comp.lib}:${comp.part} "${comp.value}", model ${mine.name} from ngspice/input/${mine.file}`)
          out.push(...r.lines)
          includes.add(mine.file)
          substitutions.push({ ref, lib_id: `${comp.lib}:${comp.part}`, value: comp.value, model: mine.name, source: `ngspice/input/${mine.file}`, pins: r.pins, note: r.note })
          continue
        }
        needs.push(`${ref}: ${r.why}`)
      }
      const c = classify(comp)
      if (c.action === 'remove') {
        out.push(`* ${ref} (${comp.lib}:${comp.part}) removed: ${c.why}`)
        removed.push({ ref, lib_id: `${comp.lib}:${comp.part}`, value: comp.value, why: c.why })
        // A two-pin connector against ground whose value names a voltage ("9V BATTERY") is the
        // supply the schematic has no other source for; a DC source stands in and is named.
        const volts = /(\d+(?:\.\d+)?)\s*V\b/i.exec(comp.value)?.[1]
        const gndPin = comp.pins.find((p) => spiceNetName(p.net) === 'GND')
        const livePin = comp.pins.find((p) => spiceNetName(p.net) !== 'GND')
        if (volts && comp.pins.length === 2 && gndPin && livePin) {
          out.push(`* ${ref}: its value "${comp.value}" names a supply, so a ${volts} V DC source feeds ${netOf(livePin)} in its place`)
          out.push(`V${ref} ${netOf(livePin)} GND dc ${volts}`)
          substitutions.push({ ref, lib_id: `${comp.lib}:${comp.part}`, value: comp.value, model: `V${ref} ${netOf(livePin)} GND dc ${volts}`, source: 'supply read from the connector value', pins: `+=${netOf(livePin)} -=GND`, note: `a ${volts} V DC source stands in for the connector; change the line if the supply differs` })
        } else if (comp.pins.length === 2) {
          needs.push(`${ref} ("${comp.value}") was removed and its nets (${comp.pins.map((p) => netOf(p)).join(', ')}) have no source; if it is the supply, add a line such as "V${ref} ${netOf(livePin ?? comp.pins[0])} GND dc 5" to the netlist`)
        }
        continue
      }
      if (c.action === 'needs') {
        out.push(`* ${ref}: ${c.why}`)
        needs.push(`${ref}: ${c.why}`)
        continue
      }
      const unitPins = c.units ?? [c.pins]
      const missing = unitPins.flat().some((p) => !p)
      if (missing) {
        const why = `${ref} (${comp.lib}:${comp.part}) has pins the generic ${c.model} mapping could not find by name (${comp.pins.map((p) => `${p.pin}=${p.pinName || '?'}`).join(' ')}); add its line by hand`
        out.push(`* ${why}`)
        needs.push(why)
        continue
      }
      const modelLines = c.extraModel ?? MODELS[c.model]
      if (modelLines) models.set(c.model, modelLines)
      out.push(`* ${ref}: ${comp.lib}:${comp.part} "${comp.value}" as ${c.model} (${c.note})`)
      unitPins.forEach((pins, i) => {
        const nodes = pins.map(netOf).join(' ')
        const name = unitPins.length > 1 ? `${ref}${String.fromCharCode(65 + i)}` : ref
        if (c.action === 'subckt') out.push(`X${name} ${nodes} ${c.model}`)
        else out.push(`${c.letter}${name.replace(new RegExp(`^${c.letter}`, 'i'), '')} ${nodes} ${c.model}`)
      })
      substitutions.push({ ref, lib_id: `${comp.lib}:${comp.part}`, value: comp.value, model: c.model, source: 'generic', pins: unitPins.map((pins) => pins.map((p, i) => `${c.order.split(' ')[i]}=${netOf(p)}`).join(' ')).join(' | '), note: c.note })
      continue
    }
    if (line.trim().toLowerCase() === '.end') {
      endIndex = out.length
      continue
    }
    out.push(line)
  }
  if (!out.some((l) => /^[VIB]/i.test(l.trim()) && !l.trim().startsWith('*'))) {
    needs.push('The netlist has no voltage or current source, so nothing drives the circuit; add one (for example "V1 /VCC GND dc 5", or an AC or PULSE source on the input net).')
  }
  const tail = []
  for (const f of includes) tail.push(`.include "${join(inputDir, f).replace(/\\/g, '/')}"`)
  for (const [, ml] of models) tail.push(...ml)
  const body = [...out, ...(tail.length ? ['', '* Models supplied by the IDE for symbols KiCAD exported without one (phase 3 prime)', ...tail] : [])]
  if (endIndex !== -1 || true) body.push('.end')
  return { netlist: body.join('\n') + '\n', substitutions, removed, needs, warnings, nets: nets.length, components: components.length }
}

const PASSIVE_KEYWORDS = /^(m|tc1|tc2|tc|temp|dtemp|ic|scale|noisy|l|w|ac|dc)=/i

/** `C1 a b 6.8uF 25V` becomes `C1 a b 6.8uF`; parameters such as `ic=0` and `m=2` stay. */
export function cleanPassive(line, warnings) {
  const t = line.trim().split(/\s+/)
  if (t.length < 4 || !/^[RCL]/i.test(t[0]) || t[1].startsWith('__')) return line
  const extra = t.slice(4)
  const kept = extra.filter((x) => PASSIVE_KEYWORDS.test(x))
  const dropped = extra.filter((x) => !PASSIVE_KEYWORDS.test(x))
  if (!dropped.length) return line
  warnings.push(`${t[0]}: dropped "${dropped.join(' ')}" after the value ${t[3]} (a rating, not a model)`)
  return [t[0], t[1], t[2], t[3], ...kept].join(' ')
}

/** A model from the person's own files: a subcircuit takes the pins in symbol pin-number order; a .model takes the type's pin order by name. */
function useOwn(comp, mine, netOf) {
  if (mine.kind === 'subckt') {
    const pins = [...comp.pins].sort((a, b) => Number(a.pin) - Number(b.pin))
    if (mine.pins.length !== pins.length) return { why: `ngspice/input/${mine.file} defines .subckt ${mine.name} with ${mine.pins.length} pins but the symbol has ${pins.length}; set Sim.Pins in KiCAD or write the X line by hand` }
    return { lines: [`X${comp.ref} ${pins.map(netOf).join(' ')} ${mine.name}`], pins: pins.map((p, i) => `${mine.pins[i]}=${netOf(p)}`).join(' '), note: 'pins passed in symbol pin-number order; check them against the model' }
  }
  const type = mine.type
  const spec = type === 'D' ? { letter: 'D', pins: [pinByName(comp, 'A', '+'), pinByName(comp, 'K', 'C', '-')], order: 'A K' } : /^(NPN|PNP)$/.test(type) ? { letter: 'Q', pins: [pinByName(comp, 'C'), pinByName(comp, 'B'), pinByName(comp, 'E')], order: 'C B E' } : /^(NMOS|PMOS|VDMOS)$/.test(type) ? { letter: 'M', pins: [pinByName(comp, 'D'), pinByName(comp, 'G'), pinByName(comp, 'S')], order: 'D G S' } : null
  if (!spec) return { why: `ngspice/input/${mine.file} defines .model ${mine.name} of type ${type}, which the adapter cannot place on a symbol; write the line by hand` }
  if (spec.pins.some((p) => !p)) return { why: `${comp.ref}'s pins are not named ${spec.order}, so .model ${mine.name} cannot be placed; write the line by hand` }
  return { lines: [`${spec.letter}${comp.ref.replace(new RegExp(`^${spec.letter}`, 'i'), '')} ${spec.pins.map(netOf).join(' ')} ${mine.name}`], pins: spec.pins.map((p, i) => `${spec.order.split(' ')[i]}=${netOf(p)}`).join(' '), note: `pins mapped by name (${spec.order})` }
}

export const GENERIC_MODEL_NAMES = Object.keys(MODELS)
