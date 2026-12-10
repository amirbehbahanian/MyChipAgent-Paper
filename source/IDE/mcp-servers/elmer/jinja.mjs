/**
 * A small renderer for the Jinja subset the `.sif` template uses (phase 4).
 * The plan asked for Jinja-templated solver input files, the pattern this
 * company already used for its die-level FEM; the server is Node, so this is
 * the part of Jinja the template needs and nothing more:
 *
 * - `{{ expr }}` with dotted paths (`board.thickness_mm`, `loop.index`), one
 *   arithmetic step (`loop.index + 2`, `t * 1000`) and
 *   the filters `round(n)`, `default(x)`, `sci` (exponent form, which Elmer
 *   reads reliably), `join(sep)` and `upper`;
 * - `{% for x in path %} ... {% endfor %}` with `loop.index` (from 1),
 *   `loop.index0`, `loop.first`, `loop.last` and `loop.length`;
 * - `{% if cond %} ... {% elif cond %} ... {% else %} ... {% endif %}` where
 *   `cond` is a path (truthiness), `not path`, or `path OP literal` with
 *   `==`, `!=`, `<`, `<=`, `>`, `>=`, joined by `and` and `or` (`or` loosest);
 * - `{# comment #}`.
 *
 * Anything else in a tag is an error that names the tag, so a template typo
 * fails loudly instead of producing a half-written solver file.
 */

function lookup(path, scope) {
  if (path === 'true') return true
  if (path === 'false') return false
  if (path === 'none' || path === 'null') return null
  if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(path)) return Number(path)
  const str = /^"([^"]*)"$|^'([^']*)'$/.exec(path)
  if (str) return str[1] ?? str[2]
  let cur = scope
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[part]
  }
  return cur
}

function sci(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return String(v)
  if (v === 0) return '0.0'
  const s = v.toExponential(10).replace(/\.?0+e/, 'e')
  return s.includes('.') ? s : s.replace('e', '.0e')
}

function applyFilter(value, name, arg, scope) {
  switch (name) {
    case 'round': {
      const n = arg === undefined ? 0 : Number(lookup(arg, scope))
      return typeof value === 'number' ? Number(value.toFixed(n)) : value
    }
    case 'default':
      return value === undefined || value === null || value === '' ? lookup(arg, scope) : value
    case 'sci':
      return sci(value)
    case 'join':
      return Array.isArray(value) ? value.join(arg === undefined ? ', ' : String(lookup(arg, scope))) : String(value)
    case 'upper':
      return String(value).toUpperCase()
    case 'length':
      return Array.isArray(value) || typeof value === 'string' ? value.length : 0
    default:
      throw new Error(`unknown filter "${name}"`)
  }
}

function evalExpr(expr, scope) {
  const parts = expr.split('|').map((s) => s.trim())
  // One level of arithmetic on the value: `a + 2`, `a - b`, `a * 1000`, `a / 2`.
  const arith = /^(.+?)s*([-+*/])s*(.+)$/.exec(parts[0])
  let value
  if (arith && !/^["']/.test(parts[0]) && !/^-?d/.test(parts[0])) {
    const a = Number(lookup(arith[1].trim(), scope))
    const b = Number(lookup(arith[3].trim(), scope))
    value = arith[2] === '+' ? a + b : arith[2] === '-' ? a - b : arith[2] === '*' ? a * b : a / b
  } else value = lookup(parts[0], scope)
  for (const f of parts.slice(1)) {
    const m = /^(\w+)(?:\(([^)]*)\))?$/.exec(f)
    if (!m) throw new Error(`bad filter "${f}"`)
    value = applyFilter(value, m[1], m[2] === undefined || m[2] === '' ? undefined : m[2].trim(), scope)
  }
  return value
}

function truthy(v) {
  return !(v === undefined || v === null || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length === 0))
}

function evalCond(cond, scope) {
  const c = cond.trim()
  // `or` binds loosest, then `and` (0.1.3: the thermal3d template's `b.watts > 0 or b.heat_map`
  // used to fall through to the comparison below as `b.watts > (0 or b.heat_map)`, always false,
  // so a body's own watts never reached the solver).
  const ors = c.split(/\s+or\s+/)
  if (ors.length > 1) return ors.some((x) => evalCond(x, scope))
  const ands = c.split(/\s+and\s+/)
  if (ands.length > 1) return ands.every((x) => evalCond(x, scope))
  const neg = /^not\s+(.+)$/.exec(c)
  if (neg) return !evalCond(neg[1], scope)
  const cmp = /^(.+?)\s*(==|!=|<=|>=|<|>)\s*(.+)$/.exec(c)
  if (cmp) {
    const a = evalExpr(cmp[1], scope)
    const b = evalExpr(cmp[3], scope)
    switch (cmp[2]) {
      case '==':
        return a == b // eslint-disable-line eqeqeq
      case '!=':
        return a != b // eslint-disable-line eqeqeq
      case '<':
        return a < b
      case '<=':
        return a <= b
      case '>':
        return a > b
      case '>=':
        return a >= b
    }
  }
  return truthy(evalExpr(c, scope))
}

const TOKEN = /\{\{\s*([\s\S]+?)\s*\}\}|\{%\s*([\s\S]+?)\s*%\}|\{#[\s\S]*?#\}/g

function tokenize(src) {
  const out = []
  let last = 0
  for (let m = TOKEN.exec(src); m; m = TOKEN.exec(src)) {
    if (m.index > last) out.push({ kind: 'text', text: src.slice(last, m.index) })
    if (m[1] !== undefined) out.push({ kind: 'var', expr: m[1] })
    else if (m[2] !== undefined) out.push({ kind: 'tag', tag: m[2].trim() })
    last = m.index + m[0].length
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) })
  return out
}

/** Parse tokens into a tree of text, variables, for blocks and if blocks. */
function parse(tokens) {
  let i = 0
  function block(stopAt) {
    const nodes = []
    while (i < tokens.length) {
      const t = tokens[i]
      if (t.kind === 'tag') {
        const word = t.tag.split(/\s+/)[0]
        if (stopAt.includes(word)) return nodes
        i++
        if (word === 'for') {
          const m = /^for\s+(\w+)\s+in\s+(.+)$/.exec(t.tag)
          if (!m) throw new Error(`bad for tag "{% ${t.tag} %}"`)
          const body = block(['endfor'])
          if (tokens[i]?.tag !== 'endfor') throw new Error(`"{% ${t.tag} %}" has no endfor`)
          i++
          nodes.push({ kind: 'for', name: m[1], expr: m[2], body })
        } else if (word === 'if') {
          const branches = [{ cond: t.tag.slice(2).trim(), body: block(['elif', 'else', 'endif']) }]
          while (tokens[i] && tokens[i].tag.startsWith('elif')) {
            const cond = tokens[i].tag.slice(4).trim()
            i++
            branches.push({ cond, body: block(['elif', 'else', 'endif']) })
          }
          let otherwise = null
          if (tokens[i]?.tag === 'else') {
            i++
            otherwise = block(['endif'])
          }
          if (tokens[i]?.tag !== 'endif') throw new Error(`"{% ${t.tag} %}" has no endif`)
          i++
          nodes.push({ kind: 'if', branches, otherwise })
        } else throw new Error(`unknown tag "{% ${t.tag} %}"`)
      } else {
        nodes.push(t)
        i++
      }
    }
    return nodes
  }
  const tree = block([])
  if (i < tokens.length) throw new Error(`unexpected "{% ${tokens[i].tag} %}"`)
  return tree
}

function render(nodes, scope) {
  let out = ''
  for (const n of nodes) {
    if (n.kind === 'text') out += n.text
    else if (n.kind === 'var') {
      const v = evalExpr(n.expr, scope)
      if (v === undefined) throw new Error(`"{{ ${n.expr} }}" is not defined`)
      out += typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(v)) : String(v)
    } else if (n.kind === 'for') {
      const items = evalExpr(n.expr, scope)
      if (!Array.isArray(items)) throw new Error(`"{% for ${n.name} in ${n.expr} %}" does not loop over a list`)
      items.forEach((item, idx) => {
        out += render(n.body, { ...scope, [n.name]: item, loop: { index: idx + 1, index0: idx, first: idx === 0, last: idx === items.length - 1, length: items.length } })
      })
    } else if (n.kind === 'if') {
      const hit = n.branches.find((b) => evalCond(b.cond, scope))
      if (hit) out += render(hit.body, scope)
      else if (n.otherwise) out += render(n.otherwise, scope)
    }
  }
  return out
}

/** Render a template string with the given variables. */
export function renderTemplate(src, vars) {
  return render(parse(tokenize(src)), vars)
}
