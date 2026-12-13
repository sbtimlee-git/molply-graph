// Pure TypeScript nonlinear least-squares fitting (Levenberg-Marquardt + box bounds)
// and exact linear least squares with Prism-style statistics (SE, 95% CI, R², Sy.x, bands).
import type { FitResult, ParamEstimate } from '../api'
import { cleanNum, invertMatrix, linspace, lstsq, solveLinear, tPpf } from './math'
import { getModel, type ModelDef } from './models'

export class FitError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'FitError'
  }
}

function clamp(p: number[], bounds?: [number[], number[]]): number[] {
  if (!bounds) return [...p]
  const [lo, hi] = bounds
  return p.map((v, i) => {
    const l = Number.isFinite(lo[i]) ? lo[i] : -Infinity
    const h = Number.isFinite(hi[i]) ? hi[i] : Infinity
    return Math.min(h, Math.max(l, v))
  })
}

export function numericalJacobian(fn: (x: number[], p: number[]) => number[], x: number[], p: number[]): number[][] {
  const n = x.length, k = p.length
  const J = Array.from({ length: n }, () => new Array<number>(k).fill(0))
  for (let j = 0; j < k; j++) {
    const h = 1e-6 * Math.max(Math.abs(p[j]), 1)
    const up = [...p]; up[j] += h
    const dn = [...p]; dn[j] -= h
    const fUp = fn(x, up)
    const fDn = fn(x, dn)
    for (let i = 0; i < n; i++) J[i][j] = (fUp[i] - fDn[i]) / (2 * h)
  }
  return J
}

/**
 * Damped Levenberg-Marquardt nonlinear least squares with optional box bounds.
 * Returns { popt, pcov, sse, covWarning }.
 */
export function lmSolve(
  fn: (p: number[]) => number[],
  y: number[],
  p0: number[],
  bounds?: [number[], number[]],
  maxIter = 400,
): { popt: number[]; pcov: number[][]; sse: number; covWarning: boolean } {
  const n = y.length, k = p0.length
  let p = clamp(p0, bounds)
  let yhat = fn(p)
  if (!yhat.every(Number.isFinite)) throw new Error('Model is not finite at initial guess')
  let resid = y.map((yi, i) => yi - yhat[i])
  let sse = resid.reduce((s, r) => s + r * r, 0)
  let lambda = 1e-3

  const calcJ = (curP: number[]) => {
    const J = Array.from({ length: n }, () => new Array<number>(k).fill(0))
    for (let j = 0; j < k; j++) {
      const h = 1e-6 * Math.max(Math.abs(curP[j]), 1)
      const up = [...curP]; up[j] += h
      const dn = [...curP]; dn[j] -= h
      const fUp = fn(up)
      const fDn = fn(dn)
      for (let i = 0; i < n; i++) {
        const d = (fUp[i] - fDn[i]) / (2 * h)
        J[i][j] = Number.isFinite(d) ? d : 0
      }
    }
    return J
  }

  for (let iter = 0; iter < maxIter; iter++) {
    const J = calcJ(p)
    // JtJ and Jtr (gradient = -Jtr)
    const jtj = Array.from({ length: k }, () => new Array<number>(k).fill(0))
    const jtr = new Array<number>(k).fill(0)
    for (let i = 0; i < n; i++) {
      const row = J[i], ri = resid[i]
      for (let a = 0; a < k; a++) {
        const ja = row[a]
        jtr[a] += ja * ri
        for (let b = a; b < k; b++) jtj[a][b] += ja * row[b]
      }
    }
    for (let a = 0; a < k; a++) for (let b = 0; b < a; b++) jtj[a][b] = jtj[b][a]

    let accepted = false
    for (let tries = 0; tries < 12; tries++) {
      const A = jtj.map((row, a) => row.map((v, b) => (a === b ? v + lambda * Math.max(v, 1e-6) : v)))
      const step = solveLinear(A, jtr)
      if (!step || !step.every(Number.isFinite)) { lambda *= 10; continue }
      const pNew = clamp(p.map((v, j) => v + step[j]), bounds)
      const yhNew = fn(pNew)
      if (!yhNew.every(Number.isFinite)) { lambda *= 10; continue }
      const rNew = y.map((yi, i) => yi - yhNew[i])
      const sseNew = rNew.reduce((s, r) => s + r * r, 0)
      if (sseNew < sse) {
        const relImp = (sse - sseNew) / Math.max(sse, 1e-15)
        const maxStep = Math.max(...step.map((s, j) => Math.abs(s) / Math.max(Math.abs(p[j]), 1)))
        p = pNew; yhat = yhNew; resid = rNew; sse = sseNew
        lambda = Math.max(lambda * 0.3, 1e-12)
        accepted = true
        if (relImp < 1e-11 && maxStep < 1e-8) iter = maxIter
        break
      }
      lambda *= 5
      if (lambda > 1e14) break
    }
    if (!accepted) break
  }

  // Final covariance: s² * (JᵀJ)⁻¹
  const J = calcJ(p)
  const jtj = Array.from({ length: k }, () => new Array<number>(k).fill(0))
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) for (let b = a; b < k; b++) jtj[a][b] += J[i][a] * J[i][b]
  }
  for (let a = 0; a < k; a++) for (let b = 0; b < a; b++) jtj[a][b] = jtj[b][a]

  const dof = Math.max(1, n - k)
  const s2 = sse / dof
  const inv = invertMatrix(jtj)
  if (!inv) {
    return {
      popt: p,
      pcov: Array.from({ length: k }, () => new Array<number>(k).fill(Infinity)),
      sse,
      covWarning: true,
    }
  }
  return {
    popt: p,
    pcov: inv.map((row) => row.map((v) => v * s2)),
    sse,
    covWarning: false,
  }
}

export function fitModel(
  modelOrId: string | ModelDef,
  xIn: number[],
  yIn: number[],
  opts: { confLevel?: number; nCurve?: number; xRange?: [number, number] | null; logXGrid?: boolean } = {},
): FitResult {
  const model = typeof modelOrId === 'string' ? getModel(modelOrId) : modelOrId
  const confLevel = opts.confLevel ?? 0.95
  const nCurve = opts.nCurve ?? 200
  const x: number[] = [], y: number[] = []
  for (let i = 0; i < xIn.length; i++) {
    if (Number.isFinite(xIn[i]) && Number.isFinite(yIn[i])) { x.push(xIn[i]); y.push(yIn[i]) }
  }
  const k = model.params.length, n = x.length
  if (n <= k) throw new FitError(`${model.name} needs more than ${k} data points (got ${n}).`)

  const notes: string[] = []
  let popt: number[]
  let pcov: number[][]

  if (model.basis) {
    const A = model.basis(x)
    const { coef, ataInv } = lstsq(A, y)
    popt = coef
    const yhat = model.func(x, popt)
    const sse = y.reduce((s, yi, i) => s + (yi - yhat[i]) ** 2, 0)
    const s2 = sse / (n - k)
    if (ataInv) {
      pcov = ataInv.map((row) => row.map((v) => v * s2))
    } else {
      pcov = Array.from({ length: k }, () => new Array<number>(k).fill(Infinity))
      notes.push('Design matrix is singular (X values not distinct enough).')
    }
  } else {
    const p0 = model.guess(x, y)
    let starts = [p0, ...[0.1, 10, -1].map((f) => p0.map((v) => v * f)), p0.map((v) => v + 1)]
    if (model.bounds) {
      const [loB, hiB] = model.bounds
      starts = starts.map((s) =>
        s.map((v, j) => {
          const lo = Number.isFinite(loB[j]) ? loB[j] + 1e-9 : -Infinity
          const hi = Number.isFinite(hiB[j]) ? hiB[j] - 1e-9 : Infinity
          return Math.min(hi, Math.max(lo, v))
        }),
      )
    }
    let best: { popt: number[]; pcov: number[][]; sse: number; covWarning: boolean } | null = null
    let lastErr: unknown = null
    for (const start of starts) {
      try {
        const res = lmSolve((p) => model.func(x, p), y, start, model.bounds)
        if (!best || res.sse < best.sse) best = res
        // If first start already fits cleanly with finite covariance, stop early
        if (start === starts[0] && !res.covWarning && Number.isFinite(res.sse)) break
      } catch (e) {
        lastErr = e
      }
    }
    if (!best) throw new FitError(`${model.name} fit did not converge: ${String(lastErr)}`)
    popt = best.popt
    pcov = best.pcov
    if (best.covWarning) notes.push('Parameter covariance could not be estimated (ambiguous fit).')
  }

  const yhat = model.func(x, popt)
  const resid = y.map((yi, i) => yi - yhat[i])
  const sse = resid.reduce((s, r) => s + r * r, 0)
  const dof = n - k
  const syx = Math.sqrt(sse / dof)
  const yMean = y.reduce((s, v) => s + v, 0) / n
  const sst = y.reduce((s, v) => s + (v - yMean) ** 2, 0)
  const r2 = sst > 0 ? 1 - sse / sst : NaN

  const tCrit = tPpf((1 + confLevel) / 2, dof)
  const params: ParamEstimate[] = model.params.map((name, i) => {
    const v = popt[i]
    const se = Math.sqrt(Math.max(0, pcov[i][i]))
    return {
      name,
      value: cleanNum(v),
      se: cleanNum(se),
      ci_low: cleanNum(v - tCrit * se),
      ci_high: cleanNum(v + tCrit * se),
    }
  })

  const pdict: Record<string, number> = {}
  model.params.forEach((name, i) => { pdict[name] = popt[i] })
  const derived: Record<string, number | null> = {}
  if (model.derived) {
    for (const [dk, dv] of Object.entries(model.derived(pdict))) derived[dk] = cleanNum(dv)
  }

  const lo = opts.xRange ? opts.xRange[0] : Math.min(...x)
  const hi = opts.xRange ? opts.xRange[1] : Math.max(...x)
  const cx = opts.logXGrid && lo > 0 && hi > 0
    ? linspace(Math.log10(lo), Math.log10(hi), nCurve).map((v) => Math.pow(10, v))
    : linspace(lo, hi, nCurve)
  const cy = model.func(cx, popt)
  const Jc = numericalJacobian(model.func, cx, popt)

  const confLow: (number | null)[] = []
  const confHigh: (number | null)[] = []
  const predLow: (number | null)[] = []
  const predHigh: (number | null)[] = []
  for (let i = 0; i < cx.length; i++) {
    // varF = Jc[i] · pcov · Jc[i]ᵀ
    let varF = 0
    for (let a = 0; a < k; a++) {
      let s = 0
      for (let b = 0; b < k; b++) s += pcov[a][b] * Jc[i][b]
      varF += Jc[i][a] * s
    }
    varF = Math.max(0, varF)
    const ci = tCrit * Math.sqrt(varF)
    const pi = tCrit * Math.sqrt(varF + syx * syx)
    confLow.push(cleanNum(cy[i] - ci))
    confHigh.push(cleanNum(cy[i] + ci))
    predLow.push(cleanNum(cy[i] - pi))
    predHigh.push(cleanNum(cy[i] + pi))
  }

  return {
    model_id: model.id,
    equation: model.equation,
    params,
    derived,
    r_squared: cleanNum(r2),
    sse: cleanNum(sse),
    sy_x: cleanNum(syx),
    n,
    dof,
    conf_level: confLevel,
    curve_x: cx.map(cleanNum),
    curve_y: cy.map(cleanNum),
    conf_low: confLow,
    conf_high: confHigh,
    pred_low: predLow,
    pred_high: predHigh,
    resid_x: x,
    resid_y: resid,
    warnings: notes,
  }
}
