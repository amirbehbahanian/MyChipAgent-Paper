// Experiment 1: choose the 30 cases and split them 15 train / 15 test.
//
// The method is pre-registered in docs/plan-experiment-1.md and fixed here in CONFIG. It is
// deterministic: the same cases.json and the same embeddings give the same split.json.
//
//   node scripts/exp1/cluster.mjs            writes experiments/exp1/split.json and split.md
//   node scripts/exp1/cluster.mjs --check    recomputes and compares with the saved split.json
//
// Three similarities between every pair of eligible cases, each in [0, 1], all from the
// prompt alone (nothing from any earlier run):
//   semantic     cosine of local sentence embeddings of the prompt text, min-max scaled over the pool
//   engineering  weighted agreement over the fixed feature vocabulary in cases.json ("unknown" counts half)
//   hardness     1 minus the mean distance over hardness features: the difficulty tag, the number of
//                interfaces, the number of special demands (high voltage, isolation, radio, precision
//                analog, both sides, flex, fixed outline), the current class, the compute class and
//                the prompt's length in words, each scaled to [0, 1] over the pool
// Hybrid S = 0.3 semantic + 0.4 engineering + 0.3 hardness. Average-linkage clustering on 1 - S
// into 20 clusters (singletons merged into their nearest cluster). The 15 pairs are allotted
// first to difficulty tags in the pool's proportion (largest remainder), then inside each tag to
// clusters by how many members of that tag they hold. Inside a cluster and tag, pairs are taken
// greedily by similarity, members used once. Every pair shares its tag; a seeded coin sends one
// member to train and the other to test, so the two sides have the same tags by construction.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const expDir = join(here, '..', '..', 'experiments', 'exp1')

export const CONFIG = {
  seed: 20261107,
  weights: { semantic: 0.3, engineering: 0.4, hardness: 0.3 },
  clusters: 20,
  pairs: 15,
  // A pair at or above this hybrid similarity is the same board described twice (the two 12 V
  // boost modules, the two ESP32 thumbnail boards) and would test memory of a twin, not
  // transfer. Such pairs are skipped and the next pair in the cluster is taken.
  maxPairSimilarity: 0.9,
  embeddingModel: 'Xenova/all-MiniLM-L6-v2',
}

const CATEGORICAL = [['role', 3], ['mcu_family', 1], ['compute_class', 1], ['power_source', 1.5], ['current_class', 1.5], ['analog_front_end', 1], ['form_factor', 1], ['size_hint', 1]]
const BOOLEAN = [['hv', 1], ['isolation', 1], ['rf_section', 1], ['both_sides', 0.5], ['flex', 0.5]]
const DIFFICULTY = { easy: 1, medium: 2, hard: 3 }
const CURRENT = { logic: 0, low_power: 0, medium: 1, high: 2 }
const COMPUTE = { none: 0, mcu: 1, mcu_plus_fpga: 2, application_processor: 2 }
const ANALOG = { none: 0, basic: 0.5, precision: 1 }

/* ---------------- embeddings, cached beside the cases ---------------- */

async function embeddings(cases) {
  const cachePath = join(expDir, 'embeddings.json')
  let cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : null
  if (cache && cache.model === CONFIG.embeddingModel && cases.every((c) => cache.vectors[c.id] && cache.prompts[c.id] === c.prompt)) {
    return cases.map((c) => cache.vectors[c.id])
  }
  process.stderr.write(`cluster: embedding ${cases.length} prompts with ${CONFIG.embeddingModel} (first run downloads the model)\n`)
  const { pipeline } = await import('@xenova/transformers')
  const extractor = await pipeline('feature-extraction', CONFIG.embeddingModel)
  cache = { model: CONFIG.embeddingModel, written: new Date().toISOString(), prompts: {}, vectors: {} }
  for (const c of cases) {
    const out = await extractor(c.prompt, { pooling: 'mean', normalize: true })
    cache.vectors[c.id] = Array.from(out.data).map((x) => Number(x.toFixed(6)))
    cache.prompts[c.id] = c.prompt
  }
  writeFileSync(cachePath, JSON.stringify(cache))
  return cases.map((c) => cache.vectors[c.id])
}

/* ---------------- the three similarities ---------------- */

const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0)

function semanticMatrix(vectors) {
  const n = vectors.length
  const raw = vectors.map((a) => vectors.map((b) => cosine(a, b)))
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { lo = Math.min(lo, raw[i][j]); hi = Math.max(hi, raw[i][j]) }
  return raw.map((row, i) => row.map((v, j) => (i === j ? 1 : (v - lo) / (hi - lo))))
}

function engineeringSim(a, b) {
  let w = 0, s = 0
  for (const [k, wt] of CATEGORICAL) {
    const x = a[k], y = b[k]
    w += wt
    s += x === 'unknown' || y === 'unknown' ? 0.5 * wt : x === y ? wt : 0
  }
  for (const [k, wt] of BOOLEAN) { w += wt; s += a[k] === b[k] ? wt : 0 }
  const A = new Set(a.interfaces), B = new Set(b.interfaces)
  const inter = [...A].filter((x) => B.has(x)).length
  const union = new Set([...A, ...B]).size
  w += 2; s += 2 * (union ? inter / union : 1)
  w += 1; s += a.supply_v_max == null || b.supply_v_max == null ? 0.5 : 1 - Math.min(1, Math.abs(Math.log10(a.supply_v_max) - Math.log10(b.supply_v_max)) / Math.log10(400))
  w += 1; s += a.layers_hint == null || b.layers_hint == null ? 0.5 : a.layers_hint === b.layers_hint ? 1 : 0
  return s / w
}

/** Hardness features from the prompt and its tag, each scaled to [0, 1] over the pool. */
export function hardnessFeatures(cases) {
  const raw = cases.map((c) => {
    const e = c.engineering
    const demands = [e.hv, e.isolation, e.rf_section, e.both_sides, e.flex, e.form_factor === 'fixed'].filter(Boolean).length + ANALOG[e.analog_front_end]
    return { difficulty: DIFFICULTY[c.difficulty], interfaces: e.interfaces.length, demands, current: CURRENT[e.current_class], compute: COMPUTE[e.compute_class], words: c.prompt.split(/\s+/).length }
  })
  const keys = Object.keys(raw[0])
  const scaled = {}
  for (const k of keys) {
    const col = raw.map((r) => r[k])
    const lo = Math.min(...col), hi = Math.max(...col)
    scaled[k] = col.map((v) => (hi > lo ? (v - lo) / (hi - lo) : 0.5))
  }
  return cases.map((_, i) => Object.fromEntries(keys.map((k) => [k, Number(scaled[k][i].toFixed(4))])))
}

function hardnessSim(fa, fb) {
  const keys = Object.keys(fa)
  return 1 - keys.reduce((d, k) => d + Math.abs(fa[k] - fb[k]), 0) / keys.length
}

function hardnessScore(f) {
  const v = Object.values(f)
  return v.reduce((s, x) => s + x, 0) / v.length
}

/* ---------------- clustering and the split ---------------- */

function averageLinkage(D, k) {
  let clusters = D.map((_, i) => [i])
  const dist = (a, b) => { let s = 0; for (const i of a) for (const j of b) s += D[i][j]; return s / (a.length * b.length) }
  while (clusters.length > k) {
    let best = [Infinity, -1, -1]
    for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) {
      const d = dist(clusters[i], clusters[j])
      if (d < best[0]) best = [d, i, j]
    }
    const [, i, j] = best
    clusters = [...clusters.filter((_, x) => x !== i && x !== j), [...clusters[i], ...clusters[j]]]
  }
  for (;;) {
    const si = clusters.findIndex((c) => c.length === 1)
    if (si < 0) break
    let best = [Infinity, -1]
    clusters.forEach((c, x) => { if (x !== si) { const d = dist(clusters[si], c); if (d < best[0]) best = [d, x] } })
    clusters[best[1]].push(...clusters[si])
    clusters.splice(si, 1)
  }
  return clusters.map((c) => c.sort((a, b) => a - b)).sort((a, b) => b.length - a.length || a[0] - b[0])
}

/** Largest-remainder allotment of `total` pairs to clusters by size; a cluster never gets more pairs than it can hold. */
function allot(sizes, total) {
  const n = sizes.reduce((s, x) => s + x, 0)
  const exact = sizes.map((s) => (s / n) * total)
  const quota = exact.map((x, i) => Math.min(Math.floor(x), Math.floor(sizes[i] / 2)))
  let left = total - quota.reduce((s, x) => s + x, 0)
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (let round = 0; left > 0 && round < 10; round++) for (const { i } of order) { if (left > 0 && quota[i] < Math.floor(sizes[i] / 2)) { quota[i]++; left-- } }
  if (left > 0) throw new Error('Cannot allot all pairs.')
  return quota
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export async function computeSplit(cases) {
  const eligible = cases.filter((c) => c.eligible)
  const vectors = await embeddings(eligible)
  const sem = semanticMatrix(vectors)
  const eng = eligible.map((a) => eligible.map((b) => engineeringSim(a.engineering, b.engineering)))
  const hf = hardnessFeatures(eligible)
  const hard = eligible.map((_, i) => eligible.map((_, j) => hardnessSim(hf[i], hf[j])))
  const w = CONFIG.weights
  const S = eligible.map((_, i) => eligible.map((_, j) => (i === j ? 1 : w.semantic * sem[i][j] + w.engineering * eng[i][j] + w.hardness * hard[i][j])))
  const D = S.map((row) => row.map((v) => 1 - v))
  const clusters = averageLinkage(D, CONFIG.clusters)
  const tag = (i) => DIFFICULTY[eligible[i].difficulty]

  // Allot the pairs: first to difficulty tags in the pool's proportion (largest remainder), then
  // inside each tag to clusters by how many members of that tag they hold. Every pair shares its
  // tag, so the two sides balance exactly and the 30 mirror the pool's difficulty.
  const tags = ['easy', 'medium', 'hard']
  const tagCount = tags.map((t) => eligible.filter((c) => c.difficulty === t).length)
  const tagQuota = allot(tagCount, CONFIG.pairs)
  const quota = clusters.map(() => ({ easy: 0, medium: 0, hard: 0 }))
  tags.forEach((t, ti) => {
    const sizes = clusters.map((c) => c.filter((i) => eligible[i].difficulty === t).length)
    if (tagQuota[ti] === 0) return
    const q = allot(sizes, tagQuota[ti])
    q.forEach((n, ci) => { quota[ci][t] = n })
  })

  // Pairs inside each cluster and tag: greedy by similarity, members used once, twins skipped.
  const candidates = []
  const skipped = []
  clusters.forEach((c, ci) => {
    const used = new Set()
    for (const t of tags) {
      const members = c.filter((i) => eligible[i].difficulty === t)
      const all = []
      for (let x = 0; x < members.length; x++) for (let y = x + 1; y < members.length; y++) all.push({ a: members[x], b: members[y], s: S[members[x]][members[y]] })
      const twins = all.filter((p) => p.s >= CONFIG.maxPairSimilarity)
      for (const p of twins) skipped.push({ cluster: ci + 1, a: eligible[p.a].id, b: eligible[p.b].id, similarity: Number(p.s.toFixed(3)) })
      all.splice(0, all.length, ...all.filter((p) => p.s < CONFIG.maxPairSimilarity).sort((p, q) => q.s - p.s))
      let taken = 0
      for (const p of all) {
        if (taken >= quota[ci][t]) break
        if (used.has(p.a) || used.has(p.b)) continue
        used.add(p.a); used.add(p.b); taken++
        candidates.push({ cluster: ci + 1, a: p.a, b: p.b })
      }
    }
  })

  const rand = mulberry32(CONFIG.seed)
  const total = { train: 0, test: 0 }
  for (const same of [true, false]) {
    for (const cand of candidates.filter((x) => (tag(x.a) === tag(x.b)) === same)) {
      const { a, b } = cand
      const coin = rand()
      let train, test, rule
      if (same) { [train, test] = coin < 0.5 ? [a, b] : [b, a]; rule = 'coin' }
      else {
        const harder = tag(a) > tag(b) ? a : b, easier = harder === a ? b : a
        const side = total.train < total.test ? 'train' : total.train > total.test ? 'test' : coin < 0.5 ? 'train' : 'test'
        ;[train, test] = side === 'train' ? [harder, easier] : [easier, harder]
        rule = total.train === total.test ? 'balance (tie, coin)' : 'balance'
      }
      total.train += tag(train); total.test += tag(test)
      cand.result = { cluster: cand.cluster, train: eligible[train].id, test: eligible[test].id, similarity: Number(S[a][b].toFixed(3)), components: { semantic: Number(sem[a][b].toFixed(3)), engineering: Number(eng[a][b].toFixed(3)), hardness: Number(hard[a][b].toFixed(3)) }, rule, coin: Number(coin.toFixed(4)) }
    }
  }
  const pairs = candidates.map((cand, i) => ({ pair: i + 1, ...cand.result }))

  const assignment = {}
  for (const p of pairs) { assignment[p.train] = 'train'; assignment[p.test] = 'test' }
  const summary = (side) => {
    const ids = pairs.map((p) => p[side])
    const cs = ids.map((id) => eligible.find((c) => c.id === id))
    const count = (key) => cs.reduce((m, c) => ((m[c[key]] = (m[c[key]] ?? 0) + 1), m), {})
    return { count: ids.length, difficulty: count('difficulty'), category: count('category'), mean_hardness: Number((cs.reduce((s, c) => s + hardnessScore(hf[eligible.indexOf(c)]), 0) / cs.length).toFixed(3)) }
  }

  return {
    about: 'The pre-registered selection and split of experiment 1, produced by scripts/exp1/cluster.mjs. Do not edit by hand.',
    config: CONFIG,
    computed: new Date().toISOString(),
    pool: eligible.map((c) => c.id),
    excluded: cases.filter((c) => !c.eligible).map((c) => ({ id: c.id, reason: c.exclusion_reason })),
    tag_quota: Object.fromEntries(tags.map((t, i) => [t, tagQuota[i]])),
    twins_skipped: skipped,
    clusters: clusters.map((c, i) => ({ cluster: i + 1, size: c.length, pairs: quota[i].easy + quota[i].medium + quota[i].hard, pairs_by_tag: quota[i], members: c.map((j) => eligible[j].id) })),
    pairs,
    assignment,
    summary: { train: summary('train'), test: summary('test'), pool: { count: eligible.length, difficulty: eligible.reduce((m, c) => ((m[c.difficulty] = (m[c.difficulty] ?? 0) + 1), m), {}) } },
    hardness: Object.fromEntries(eligible.map((c, i) => [c.id, { features: hf[i], score: Number(hardnessScore(hf[i]).toFixed(3)) }])),
    similarity: { ids: eligible.map((c) => c.id), hybrid: S.map((r) => r.map((v) => Number(v.toFixed(3)))), semantic: sem.map((r) => r.map((v) => Number(v.toFixed(3)))), engineering: eng.map((r) => r.map((v) => Number(v.toFixed(3)))), hardness: hard.map((r) => r.map((v) => Number(v.toFixed(3)))) },
  }
}

function table(split, cases) {
  const by = Object.fromEntries(cases.map((c) => [c.id, c]))
  const lines = ['# Experiment 1: the 30 cases and the split', '', `Computed ${split.computed} by scripts/exp1/cluster.mjs with seed ${split.config.seed}, weights ${JSON.stringify(split.config.weights)}, ${split.config.clusters} clusters, ${split.config.pairs} pairs allotted to difficulty tags in the pool's proportion (${Object.entries(split.tag_quota).map(([t, n]) => `${n} ${t}`).join(', ')}) and then to clusters by size. Pool: ${split.summary.pool.count} eligible prompts of the bank. The method is in docs/plan-experiment-1.md.`, '', '| Pair | Cluster | Train | Test | Difficulty | Category (train / test) | S | semantic | engineering | hardness | Assigned by |', '|---|---|---|---|---|---|---|---|---|---|---|']
  for (const p of split.pairs) {
    const a = by[p.train], b = by[p.test]
    const diff = a.difficulty === b.difficulty ? a.difficulty : `${a.difficulty} / ${b.difficulty}`
    const cat = a.category === b.category ? a.category : `${a.category} / ${b.category}`
    lines.push(`| ${p.pair} | ${p.cluster} | ${p.train} | ${p.test} | ${diff} | ${cat} | ${p.similarity} | ${p.components.semantic} | ${p.components.engineering} | ${p.components.hardness} | ${p.rule} |`)
  }
  lines.push('', '## Balance', '', '| Side | Cases | Easy | Medium | Hard | Mean hardness |', '|---|---|---|---|---|---|')
  for (const side of ['train', 'test']) {
    const s = split.summary[side]
    lines.push(`| ${side} | ${s.count} | ${s.difficulty.easy ?? 0} | ${s.difficulty.medium ?? 0} | ${s.difficulty.hard ?? 0} | ${s.mean_hardness} |`)
  }
  const pd = split.summary.pool.difficulty
  lines.push(`| pool | ${split.summary.pool.count} | ${pd.easy ?? 0} | ${pd.medium ?? 0} | ${pd.hard ?? 0} | |`)
  lines.push('', '## Clusters', '', '| Cluster | Size | Pairs | Members |', '|---|---|---|---|')
  for (const c of split.clusters) lines.push(`| ${c.cluster} | ${c.size} | ${c.pairs} | ${c.members.join(', ')} |`)
  lines.push('', `## Twins skipped (hybrid similarity ${split.config.maxPairSimilarity} or more)`, '')
  for (const t of split.twins_skipped) lines.push(`- cluster ${t.cluster}: ${t.a} and ${t.b} (${t.similarity})`)
  lines.push('', '## Excluded from the pool', '')
  for (const e of split.excluded) lines.push(`- ${e.id}: ${e.reason}`)
  return lines.join('\n') + '\n'
}

async function main() {
  const { cases } = JSON.parse(readFileSync(join(expDir, 'cases.json'), 'utf8'))
  const split = await computeSplit(cases)
  const outPath = join(expDir, 'split.json')
  if (process.argv.includes('--check')) {
    if (!existsSync(outPath)) throw new Error('No split.json to compare with.')
    const saved = JSON.parse(readFileSync(outPath, 'utf8'))
    const same = JSON.stringify(saved.pairs) === JSON.stringify(split.pairs)
    console.log(same ? 'cluster: the saved split is reproduced exactly' : 'cluster: DIFFERENT split; cases.json or the embeddings changed')
    process.exit(same ? 0 : 1)
  }
  if (existsSync(outPath) && !process.argv.includes('--force')) {
    const saved = JSON.parse(readFileSync(outPath, 'utf8'))
    if (JSON.stringify(saved.pairs) !== JSON.stringify(split.pairs)) throw new Error('split.json exists and differs; this is the pre-registered split. Use --force only before any run has happened.')
  }
  writeFileSync(outPath, JSON.stringify(split, null, 2) + '\n')
  const md = table(split, cases)
  writeFileSync(join(expDir, 'split.md'), md)
  process.stdout.write(md)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1) })
