// Safe recursive-descent parser for user-defined equations (no eval / Function).
// Supports + - * / ^ **, unary +/-, parentheses, X/x, parameter names, pi, e,
// and whitelisted math functions (exp, ln, log, log10, log2, sqrt, abs, sin, cos, tan, arctan, atan, tanh, sinh, cosh, erf).
import { erf } from './math'
import type { ModelDef } from './models'

export class EquationError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'EquationError'
  }
}

const FUNCS: Record<string, (v: number) => number> = {
  exp: Math.exp,
  ln: Math.log,
  log: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  arctan: Math.atan,
  atan: Math.atan,
  tanh: Math.tanh,
  sinh: Math.sinh,
  cosh: Math.cosh,
  erf,
}
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E }

type Tok =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'op'; v: string }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'eof' }

function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '.') {
      if (i + 1 < src.length && /\d/.test(src[i + 1])) {
        // fall through to number
      } else {
        throw new EquationError('Attribute access (a.b) is not allowed')
      }
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(src[i + 1] ?? ''))) {
      const m = src.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/)
      if (!m) throw new EquationError(`Invalid number near '${src.slice(i, i + 8)}'`)
      out.push({ k: 'num', v: Number(m[0]) })
      i += m[0].length
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/)!
      if (m[0].startsWith('_')) throw new EquationError(`Names starting with '_' are not allowed (${m[0]})`)
      out.push({ k: 'id', v: m[0] })
      i += m[0].length
      continue
    }
    if (src.slice(i, i + 2) === '**') { out.push({ k: 'op', v: '^' }); i += 2; continue }
    if ('+-*/^'.includes(ch)) { out.push({ k: 'op', v: ch }); i++; continue }
    if (ch === '(') { out.push({ k: 'lp' }); i++; continue }
    if (ch === ')') { out.push({ k: 'rp' }); i++; continue }
    throw new EquationError(`Unexpected character '${ch}'`)
  }
  out.push({ k: 'eof' })
  return out
}

type Node =
  | { t: 'num'; v: number }
  | { t: 'x' }
  | { t: 'p'; idx: number }
  | { t: 'un'; op: '+' | '-'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { t: 'call'; fn: (v: number) => number; a: Node }

export function parseEquation(raw: string): { equation: string; params: string[]; evalFn: (x: number[], p: number[]) => number[] } {
  const s = raw.trim()
  if (!s) throw new EquationError('Equation is empty')
  if (s.length > 400) throw new EquationError('Equation is too long')
  const rhs = s.replace(/^[Yy]\s*=\s*/, '')
  if (!rhs || rhs.includes('=')) throw new EquationError("Write 'Y = expression' (or just the expression)")

  const toks = tokenize(rhs)
  let pos = 0
  const params: string[] = []
  let usesX = false

  const peek = () => toks[pos]
  const next = () => toks[pos++]

  function parseExpr(): Node {
    let left = parseTerm()
    while (peek().k === 'op' && (peek() as { v: string }).v.match(/^[+-]$/)) {
      const op = (next() as { v: '+' | '-' }).v
      left = { t: 'bin', op, a: left, b: parseTerm() }
    }
    return left
  }

  function parseTerm(): Node {
    let left = parseUnary()
    while (peek().k === 'op' && (peek() as { v: string }).v.match(/^[*/]$/)) {
      const op = (next() as { v: '*' | '/' }).v
      left = { t: 'bin', op, a: left, b: parseUnary() }
    }
    return left
  }

  function parseUnary(): Node {
    if (peek().k === 'op' && ((peek() as { v: string }).v === '+' || (peek() as { v: string }).v === '-')) {
      const op = (next() as { v: '+' | '-' }).v
      return { t: 'un', op, a: parseUnary() }
    }
    return parsePow()
  }

  function parsePow(): Node {
    const base = parsePrimary()
    if (peek().k === 'op' && (peek() as { v: string }).v === '^') {
      next()
      return { t: 'bin', op: '^', a: base, b: parseUnary() }
    }
    return base
  }

  function parsePrimary(): Node {
    const tok = peek()
    if (tok.k === 'num') { next(); return { t: 'num', v: tok.v } }
    if (tok.k === 'lp') {
      next()
      const inner = parseExpr()
      if (next().k !== 'rp') throw new EquationError("Missing closing ')'")
      return inner
    }
    if (tok.k === 'id') {
      next()
      const name = tok.v
      if (peek().k === 'lp') {
        const fn = FUNCS[name]
        if (!fn) throw new EquationError(`Unknown function '${name}'`)
        next()
        const arg = parseExpr()
        if (next().k !== 'rp') throw new EquationError(`Missing ')' after ${name}(...)`)
        return { t: 'call', fn, a: arg }
      }
      if (name === 'X' || name === 'x') { usesX = true; return { t: 'x' } }
      if (name in CONSTS) return { t: 'num', v: CONSTS[name] }
      let idx = params.indexOf(name)
      if (idx < 0) { idx = params.length; params.push(name) }
      return { t: 'p', idx }
    }
    throw new EquationError('Invalid syntax in equation')
  }

  const ast = parseExpr()
  if (peek().k !== 'eof') throw new EquationError('Unexpected trailing tokens in equation')
  if (!usesX) throw new EquationError("Equation must reference 'X'")
  if (params.length === 0) throw new EquationError('Equation must have at least one parameter')

  function evalNode(node: Node, xv: number, p: number[]): number {
    switch (node.t) {
      case 'num': return node.v
      case 'x': return xv
      case 'p': return p[node.idx]
      case 'un': return node.op === '-' ? -evalNode(node.a, xv, p) : evalNode(node.a, xv, p)
      case 'call': return node.fn(evalNode(node.a, xv, p))
      case 'bin': {
        const a = evalNode(node.a, xv, p)
        const b = evalNode(node.b, xv, p)
        switch (node.op) {
          case '+': return a + b
          case '-': return a - b
          case '*': return a * b
          case '/': return a / b
          case '^': return Math.pow(a, b)
        }
      }
    }
  }

  return {
    equation: `Y = ${rhs}`,
    params,
    evalFn: (x, p) => x.map((xv) => evalNode(ast, xv, p)),
  }
}

export function customModel(equation: string, initial?: Record<string, number | null>): ModelDef {
  const parsed = parseEquation(equation)
  const init = initial ?? {}
  return {
    id: 'custom',
    name: `Custom (${parsed.equation})`,
    equation: parsed.equation,
    params: parsed.params,
    category: 'Custom',
    note: '',
    func: parsed.evalFn,
    guess: () => parsed.params.map((k) => {
      const v = init[k]
      return v !== null && v !== undefined && Number.isFinite(v) ? v : 1
    }),
  }
}
