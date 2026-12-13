// Model comparison (extra sum-of-squares F test + AICc) and shared-parameter global fit.
import type { FitResult, ModelComparison, ParamComparison, SharedComparison } from '../api'
import { cleanNum, fSf, linspace, tPpf } from './math'
import { FitError, lmSolve } from './fitting'
import type { ModelDef } from './models'

export function aicc(n: number, sse: number, k: number): number {
  const m = k + 1 // k parameters + variance
  if (n <= m + 1 || sse <= 0) return NaN
  return n * Math.log(sse / n) + 2 * m + (2 * m * (m + 1)) / (n - m - 1)
}

function fAndAicc(
  n: number,
  sseNull: number,
  dfNull: number,
  kNull: number,
  sseAlt: number,
  dfAlt: number,
  kAlt: number,
  nullName: string,
  altName: string,
  allowF: boolean,
  alpha = 0.05,
) {
  let f = NaN, dfn: number | null = null, dfd: number | null = null, p = NaN
  let fPreferred: string | null = null
  if (allowF && dfNull > dfAlt && dfAlt > 0 && sseAlt > 0) {
    dfn = dfNull - dfAlt
    dfd = dfAlt
    f = ((sseNull - sseAlt) / dfn) / (sseAlt / dfd)
    p = f <= 0 ? 1 : fSf(f, dfn, dfd)
    if (Number.isFinite(p)) fPreferred = p < alpha ? altName : nullName
  }
  const aA = aicc(n, sseNull, kNull)
  const aB = aicc(n, sseAlt, kAlt)
  const delta = aB - aA
  let probA = NaN, probB = NaN, preferred: string | null = null
  if (Number.isFinite(delta)) {
    const expTerm = Math.exp(-0.5 * Math.min(Math.max(delta, -700), 700))
    probB = expTerm / (1 + expTerm)
    probA = 1 - probB
    preferred = delta < 0 ? altName : nullName
  }
  return {
    n,
    f: cleanNum(f),
    dfn,
    dfd,
    p: cleanNum(p),
    f_preferred: fPreferred,
    aicc_a: cleanNum(aA),
    aicc_b: cleanNum(aB),
    delta: cleanNum(delta),
    prob_a: cleanNum(probA),
    prob_b: cleanNum(probB),
    preferred,
  }
}

export function compareTwo(fitA: FitResult, fitB: FitResult, nameA: string, nameB: string): ModelComparison {
  const kA = fitA.params.length, kB = fitB.params.length
  const sseA = fitA.sse ?? NaN, sseB = fitB.sse ?? NaN
  const [nullF, altF, nullN, altN, kNull, kAlt, sseNull, sseAlt] =
    kA <= kB
      ? [fitA, fitB, nameA, nameB, kA, kB, sseA, sseB]
      : [fitB, fitA, nameB, nameA, kB, kA, sseB, sseA]
  const sameK = kA === kB
  const core = fAndAicc(fitA.n, sseNull, nullF.dof, kNull, sseAlt, altF.dof, kAlt, nullN, altN, !sameK)
  return {
    kind: 'models',
    a: nullN,
    b: altN,
    k_a: kNull,
    k_b: kAlt,
    sse_a: cleanNum(sseNull),
    sse_b: cleanNum(sseAlt),
    df_a: nullF.dof,
    df_b: altF.dof,
    f_note: sameK ? 'Same number of parameters — use AICc (F test requires nested models with different DF).' : null,
    ...core,
  }
}

export function compareShared(shared: FitResult, separate: FitResult[]): SharedComparison {
  const n = shared.n
  const kS = shared.params.length
  const kSep = separate.reduce((s, f) => s + f.params.length, 0)
  const sseS = shared.sse ?? NaN
  const sseSep = separate.reduce((s, f) => s + (f.sse ?? 0), 0)
  const dfSep = separate.reduce((s, f) => s + f.dof, 0)
  const core = fAndAicc(n, sseS, shared.dof, kS, sseSep, dfSep, kSep, 'One curve for all data sets', 'Different curve for each data set', true)
  return {
    kind: 'shared',
    k_shared: kS,
    k_separate: kSep,
    data_sets: separate.length,
    sse_shared: cleanNum(sseS),
    df_shared: shared.dof,
    sse_separate: cleanNum(sseSep),
    df_separate: dfSep,
    ...core,
  }
}

export interface GlobalParamFit {
  param: string
  value: number
  se: number
  ci_low: number
  ci_high: number
  sse: number
  dof: number
  n: number
  k: number
  curves: { name: string; curve_x: number[]; curve_y: number[] }[]
}

export function fitSharedParam(
  model: ModelDef,
  datasets: { name: string; x: number[]; y: number[] }[],
  param: string,
  separateFits: FitResult[],
  confLevel = 0.95,
  logXGrid = false,
): GlobalParamFit {
  const pIdx = model.params.indexOf(param)
  if (pIdx < 0) throw new FitError(`'${param}' is not a parameter of ${model.name} (${model.params.join(', ')})`)
  const m = datasets.length
  if (m < 2) throw new FitError('Need at least 2 fitted data sets to compare a shared parameter.')
  const k = model.params.length
  const otherIdx = Array.from({ length: k }, (_, i) => i).filter((i) => i !== pIdx)
  const kOther = otherIdx.length
  const kTotal = 1 + m * kOther

  const allY: number[] = []
  const slices: { start: number; len: number; x: number[] }[] = []
  for (const ds of datasets) {
    slices.push({ start: allY.length, len: ds.x.length, x: ds.x })
    for (const yi of ds.y) allY.push(yi)
  }
  const nTotal = allY.length
  if (nTotal <= kTotal) throw new FitError(`Global fit needs more than ${kTotal} points (got ${nTotal}).`)

  // Build initial vector θ = [shared_p, others_ds0..., others_ds1...]
  const sharedInit = separateFits.reduce((s, f) => s + (f.params[pIdx].value ?? 0), 0) / m
  const p0 = [sharedInit]
  for (let d = 0; d < m; d++) {
    for (const oi of otherIdx) p0.push(separateFits[d].params[oi].value ?? 1)
  }

  let bounds: [number[], number[]] | undefined
  if (model.bounds) {
    const lo = [model.bounds[0][pIdx]]
    const hi = [model.bounds[1][pIdx]]
    for (let d = 0; d < m; d++) {
      for (const oi of otherIdx) { lo.push(model.bounds[0][oi]); hi.push(model.bounds[1][oi]) }
    }
    bounds = [lo, hi]
  }

  const unpack = (theta: number[], d: number): number[] => {
    const out = new Array<number>(k)
    out[pIdx] = theta[0]
    const off = 1 + d * kOther
    for (let j = 0; j < kOther; j++) out[otherIdx[j]] = theta[off + j]
    return out
  }

  const evalStacked = (theta: number[]): number[] => {
    const out: number[] = []
    for (let d = 0; d < m; d++) {
      const yp = model.func(slices[d].x, unpack(theta, d))
      for (const v of yp) out.push(v)
    }
    return out
  }

  const res = lmSolve(evalStacked, allY, p0, bounds, 500)
  const dof = nTotal - kTotal
  const val = res.popt[0]
  const se = Math.sqrt(Math.max(0, res.pcov[0][0]))
  const tCrit = tPpf((1 + confLevel) / 2, dof)

  const curves = datasets.map((ds, d) => {
    const lo = Math.min(...ds.x), hi = Math.max(...ds.x)
    const cx = logXGrid && lo > 0 && hi > 0
      ? linspace(Math.log10(lo), Math.log10(hi), 200).map((v) => Math.pow(10, v))
      : linspace(lo, hi, 200)
    return { name: ds.name, curve_x: cx, curve_y: model.func(cx, unpack(res.popt, d)) }
  })

  return {
    param,
    value: val,
    se,
    ci_low: val - tCrit * se,
    ci_high: val + tCrit * se,
    sse: res.sse,
    dof,
    n: nTotal,
    k: kTotal,
    curves,
  }
}

export function compareParam(glob: GlobalParamFit, separate: FitResult[]): ParamComparison {
  const kSep = separate.reduce((s, f) => s + f.params.length, 0)
  const sseSep = separate.reduce((s, f) => s + (f.sse ?? 0), 0)
  const dfSep = separate.reduce((s, f) => s + f.dof, 0)
  const core = fAndAicc(
    glob.n, glob.sse, glob.dof, glob.k, sseSep, dfSep, kSep,
    `Shared ${glob.param}`, `Different ${glob.param} for each data set`, true,
  )
  return {
    kind: 'param',
    param: glob.param,
    data_sets: separate.length,
    k_shared: glob.k,
    k_separate: kSep,
    sse_shared: cleanNum(glob.sse),
    df_shared: glob.dof,
    sse_separate: cleanNum(sseSep),
    df_separate: dfSep,
    shared_value: cleanNum(glob.value),
    shared_se: cleanNum(glob.se),
    shared_ci_low: cleanNum(glob.ci_low),
    shared_ci_high: cleanNum(glob.ci_high),
    ...core,
  }
}
