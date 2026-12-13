// Pure TypeScript Column & Grouped statistics, Box/Violin geometry, and significance brackets.
// Matches molply_graph_core/stats_tests.py + groups.py schema identically.
import type {
  CellData, Comparison, GroupResult, GroupsRequest, ShapeStats,
} from '../api'
import {
  chi2Sf, cleanNum, dunnettCrit, dunnettTwoSidedP, fSf, gaussianKde, linspace, lstsq,
  mean as arrMean, normSf, quantileWeibull, rankdata, sd as arrSd,
  studentizedRangePpf, studentizedRangeSf, tPpf, tTwoSidedP,
} from './math'

interface CellStats {
  name: string
  raw: number[] | null
  n: number
  mean: number
  sd: number
  sem: number
  median: number
  min: number
  max: number
}

function fmtP(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return '—'
  if (p < 0.0001) return '<0.0001'
  return p.toFixed(4)
}

function fmtN(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—'
  if (v === 0) return '0'
  const av = Math.abs(v)
  if (av >= 1e5 || av < 1e-3) return v.toExponential(3)
  return Number(v.toPrecision(4)).toString()
}

function stars(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return ''
  if (p < 0.0001) return '****'
  if (p < 0.001) return '***'
  if (p < 0.01) return '**'
  if (p < 0.05) return '*'
  return 'ns'
}

function summarizeCell(name: string, c: CellData): CellStats {
  if (c.values && c.values.length > 0) {
    const vals = c.values.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
    const n = vals.length
    if (n === 0) return { name, raw: [], n: 0, mean: NaN, sd: NaN, sem: NaN, median: NaN, min: NaN, max: NaN }
    const s = [...vals].sort((a, b) => a - b)
    const m = arrMean(vals)
    const sdv = n > 1 ? arrSd(vals, 1) : NaN
    const med = n % 2 === 1 ? s[(n - 1) >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2])
    return { name, raw: vals, n, mean: m, sd: sdv, sem: sdv / Math.sqrt(n), median: med, min: s[0], max: s[n - 1] }
  }
  const m = c.mean ?? NaN
  const n = c.n ?? NaN
  let sdv = c.sd ?? NaN
  let sem = c.sem ?? NaN
  if (!Number.isFinite(sdv) && Number.isFinite(sem) && n > 0) sdv = sem * Math.sqrt(n)
  if (!Number.isFinite(sem) && Number.isFinite(sdv) && n > 0) sem = sdv / Math.sqrt(n)
  return { name, raw: null, n: Number.isFinite(n) ? n : 0, mean: m, sd: sdv, sem, median: NaN, min: NaN, max: NaN }
}

function errVal(c: CellStats, kind: GroupsRequest['error']): number | null {
  if (kind === 'none' || c.n <= 1) return null
  if (kind === 'sd') return cleanNum(c.sd)
  if (kind === 'sem') return cleanNum(c.sem)
  if (kind === 'ci95') return cleanNum(tPpf(0.975, c.n - 1) * c.sem)
  return null
}

function makeCmp(
  i: number, j: number, a: string, b: string, diff: number, ciLo: number | null, ciHi: number | null, p: number,
  row: number | null = null, rowLabel?: string,
): Comparison {
  const pc = cleanNum(p)
  return {
    i, j, a, b, row, ...(rowLabel !== undefined ? { row_label: rowLabel } : {}),
    diff: cleanNum(diff), ci_low: ciLo === null ? null : cleanNum(ciLo), ci_high: ciHi === null ? null : cleanNum(ciHi),
    p: pc, p_text: fmtP(pc), stars: stars(pc), significant: pc !== null && pc < 0.05,
  }
}

type TestOut = NonNullable<GroupResult['test']> & { _pairs?: { i: number; j: number; row?: number; label: string; sig: boolean }[] }

// ------------------------------------------------------------------ 2-group tests
function tUnpaired(a: CellStats, b: CellStats, welch: boolean): TestOut {
  if (a.n < 2 || b.n < 2 || !Number.isFinite(a.sd) || !Number.isFinite(b.sd)) {
    throw new Error('t test needs N ≥ 2 and SD/SEM in both groups')
  }
  const diff = b.mean - a.mean
  let se: number, df: number
  if (welch) {
    const va = (a.sd ** 2) / a.n, vb = (b.sd ** 2) / b.n
    se = Math.sqrt(va + vb)
    df = (va + vb) ** 2 / ((va ** 2) / (a.n - 1) + (vb ** 2) / (b.n - 1))
  } else {
    df = a.n + b.n - 2
    const sp2 = ((a.n - 1) * a.sd ** 2 + (b.n - 1) * b.sd ** 2) / df
    se = Math.sqrt(sp2 * (1 / a.n + 1 / b.n))
  }
  const t = se > 0 ? diff / se : 0
  const p = tTwoSidedP(t, df)
  const tc = tPpf(0.975, df)
  const st = stars(p)
  return {
    name: welch ? "Welch's t test" : 'Unpaired t test',
    rows: [
      ['Test', welch ? "Unpaired t test with Welch's correction" : 'Unpaired t test'],
      ['P value', fmtP(p)],
      ['P value summary', st],
      ['Significantly different (P < 0.05)?', p < 0.05 ? 'Yes' : 'No'],
      ['t, df', `t = ${fmtN(t)}, df = ${fmtN(df)}`],
      [`Difference (${b.name} − ${a.name})`, `${fmtN(diff)} ± ${fmtN(se)}`],
      ['95% CI of difference', `${fmtN(diff - tc * se)} to ${fmtN(diff + tc * se)}`],
    ],
    comparisons: [],
    _pairs: [{ i: 0, j: 1, label: st, sig: p < 0.05 }],
  }
}

function tPaired(a: CellStats, b: CellStats): TestOut {
  if (!a.raw || !b.raw) throw new Error('Paired t test needs raw paired values (not Mean/SD/N)')
  const m = Math.min(a.raw.length, b.raw.length)
  if (m < 2) throw new Error('Paired t test needs at least 2 pairs')
  const d = Array.from({ length: m }, (_, i) => b.raw![i] - a.raw![i])
  const md = arrMean(d), sdd = arrSd(d, 1), se = sdd / Math.sqrt(m), df = m - 1
  const t = se > 0 ? md / se : 0
  const p = tTwoSidedP(t, df)
  const tc = tPpf(0.975, df)
  const st = stars(p)
  return {
    name: 'Paired t test',
    rows: [
      ['Test', 'Paired t test'],
      ['P value', fmtP(p)],
      ['P value summary', st],
      ['Significantly different (P < 0.05)?', p < 0.05 ? 'Yes' : 'No'],
      ['t, df', `t = ${fmtN(t)}, df = ${df}`],
      ['Mean of differences', `${fmtN(md)} ± ${fmtN(se)}`],
      ['95% CI of difference', `${fmtN(md - tc * se)} to ${fmtN(md + tc * se)}`],
    ],
    comparisons: [],
    _pairs: [{ i: 0, j: 1, label: st, sig: p < 0.05 }],
  }
}

function mannWhitney(a: CellStats, b: CellStats): TestOut {
  if (!a.raw || !b.raw) throw new Error('Mann-Whitney test needs raw values (not Mean/SD/N)')
  const na = a.raw.length, nb = b.raw.length
  if (na < 1 || nb < 1) throw new Error('Mann-Whitney test needs values in both groups')
  const all = [...a.raw, ...b.raw]
  const ranks = rankdata(all)
  let r1 = 0
  for (let i = 0; i < na; i++) r1 += ranks[i]
  const u1 = r1 - (na * (na + 1)) / 2
  const u2 = na * nb - u1
  const u = Math.min(u1, u2)
  const N = na + nb
  const counts = new Map<number, number>()
  for (const v of all) counts.set(v, (counts.get(v) ?? 0) + 1)
  let tieTerm = 0
  for (const t of counts.values()) if (t > 1) tieTerm += t * t * t - t
  const mu = (na * nb) / 2
  const sigma = Math.sqrt((na * nb / 12) * (N + 1 - tieTerm / (N * (N - 1))))
  const z = sigma > 0 ? (Math.abs(u1 - mu) - 0.5) / sigma : 0
  const p = Math.min(1, 2 * normSf(Math.max(0, z)))
  const st = stars(p)
  return {
    name: 'Mann-Whitney test',
    rows: [
      ['Test', 'Mann-Whitney test (two-tailed)'],
      ['Mann-Whitney U', fmtN(u)],
      ['P value', fmtP(p)],
      ['P value summary', st],
      ['Significantly different (P < 0.05)?', p < 0.05 ? 'Yes' : 'No'],
    ],
    comparisons: [],
    _pairs: [{ i: 0, j: 1, label: st, sig: p < 0.05 }],
  }
}

// ------------------------------------------------------------------ Multi-group tests
function anova1(cells: CellStats[], posthoc: string): TestOut {
  if (cells.length < 2 || cells.some((c) => c.n < 2 || !Number.isFinite(c.sd))) {
    throw new Error('One-way ANOVA needs at least 2 groups with N ≥ 2 and SD/SEM')
  }
  const k = cells.length
  const N = cells.reduce((s, c) => s + c.n, 0)
  const grand = cells.reduce((s, c) => s + c.n * c.mean, 0) / N
  const ssB = cells.reduce((s, c) => s + c.n * (c.mean - grand) ** 2, 0)
  const ssW = cells.reduce((s, c) => s + (c.n - 1) * c.sd ** 2, 0)
  const dfB = k - 1, dfW = N - k
  if (dfW <= 0) throw new Error('Not enough degrees of freedom for ANOVA')
  const msB = ssB / dfB, msW = ssW / dfW
  const F = msW > 0 ? msB / msW : Infinity
  const p = fSf(F, dfB, dfW)
  const st = stars(p)

  const comparisons: Comparison[] = []
  const pairs: { i: number; j: number; label: string; sig: boolean }[] = []
  const ph = posthoc === 'dunn' ? 'tukey' : posthoc
  let phTitle: string | undefined

  if (ph !== 'none' && k >= 2) {
    if (ph === 'tukey') {
      phTitle = "Tukey's multiple comparisons"
      const qCrit = studentizedRangePpf(0.95, k, dfW)
      for (let i = 0; i < k; i++) {
        for (let j = i + 1; j < k; j++) {
          const diff = cells[j].mean - cells[i].mean
          const se = Math.sqrt(0.5 * msW * (1 / cells[i].n + 1 / cells[j].n))
          const q = se > 0 ? Math.abs(diff) / se : 0
          const padj = studentizedRangeSf(q, k, dfW)
          const cmp = makeCmp(i, j, cells[i].name, cells[j].name, diff, diff - qCrit * se, diff + qCrit * se, padj)
          comparisons.push(cmp)
          pairs.push({ i, j, label: cmp.stars, sig: cmp.significant })
        }
      }
    } else if (ph === 'dunnett') {
      phTitle = "Dunnett's multiple comparisons (vs. control)"
      const rhos = cells.slice(1).map((c) => Math.sqrt(c.n / (c.n + cells[0].n)))
      const dCrit = dunnettCrit(0.05, dfW, rhos)
      for (let j = 1; j < k; j++) {
        const diff = cells[j].mean - cells[0].mean
        const se = Math.sqrt(msW * (1 / cells[0].n + 1 / cells[j].n))
        const t = se > 0 ? Math.abs(diff) / se : 0
        const padj = dunnettTwoSidedP(t, dfW, rhos)
        const cmp = makeCmp(0, j, cells[0].name, cells[j].name, diff, diff - dCrit * se, diff + dCrit * se, padj)
        comparisons.push(cmp)
        pairs.push({ i: 0, j, label: cmp.stars, sig: cmp.significant })
      }
    } else if (ph === 'sidak') {
      phTitle = "Šídák's multiple comparisons"
      const m = (k * (k - 1)) / 2
      const tc = tPpf(1 - (1 - Math.pow(0.95, 1 / m)) / 2, dfW)
      for (let i = 0; i < k; i++) {
        for (let j = i + 1; j < k; j++) {
          const diff = cells[j].mean - cells[i].mean
          const se = Math.sqrt(msW * (1 / cells[i].n + 1 / cells[j].n))
          const t = se > 0 ? Math.abs(diff) / se : 0
          const padj = Math.min(1, 1 - Math.pow(1 - tTwoSidedP(t, dfW), m))
          const cmp = makeCmp(i, j, cells[i].name, cells[j].name, diff, diff - tc * se, diff + tc * se, padj)
          comparisons.push(cmp)
          pairs.push({ i, j, label: cmp.stars, sig: cmp.significant })
        }
      }
    }
  }

  return {
    name: phTitle ? `Ordinary one-way ANOVA + ${phTitle}` : 'Ordinary one-way ANOVA',
    posthoc: phTitle,
    rows: [
      ['F (DFn, DFd)', `${fmtN(F)} (${dfB}, ${dfW})`],
      ['P value', fmtP(p)],
      ['P value summary', st],
      ['Significant diff. among means (P < 0.05)?', p < 0.05 ? 'Yes' : 'No'],
      ['R squared', fmtN(ssB / (ssB + ssW))],
    ],
    comparisons,
    _pairs: pairs,
  }
}

function kruskalDunn(cells: CellStats[], posthoc: string): TestOut {
  if (cells.some((c) => !c.raw || c.raw.length === 0)) {
    throw new Error('Kruskal-Wallis test needs raw values in every group')
  }
  const k = cells.length
  const all: number[] = []
  const offsets: [number, number][] = []
  for (const c of cells) {
    offsets.push([all.length, c.raw!.length])
    for (const v of c.raw!) all.push(v)
  }
  const N = all.length
  const ranks = rankdata(all)
  const counts = new Map<number, number>()
  for (const v of all) counts.set(v, (counts.get(v) ?? 0) + 1)
  let tieSum = 0
  for (const t of counts.values()) if (t > 1) tieSum += t * t * t - t
  const tieCorr = 1 - tieSum / (N * N * N - N)

  const meanRanks = offsets.map(([start, len]) => {
    let s = 0
    for (let i = 0; i < len; i++) s += ranks[start + i]
    return s / len
  })
  let hRaw = 0
  for (let i = 0; i < k; i++) hRaw += offsets[i][1] * meanRanks[i] ** 2
  const H = ((12 / (N * (N + 1))) * hRaw - 3 * (N + 1)) / (tieCorr || 1)
  const p = chi2Sf(H, k - 1)
  const st = stars(p)

  const comparisons: Comparison[] = []
  const pairs: { i: number; j: number; label: string; sig: boolean }[] = []
  const ph = posthoc === 'none' ? 'none' : 'dunn'
  let phTitle: string | undefined

  if (ph === 'dunn' && k >= 3) {
    phTitle = "Dunn's multiple comparisons (mean rank diff.)"
    const m = (k * (k - 1)) / 2
    const baseVar = (N * (N + 1)) / 12 - tieSum / (12 * (N - 1))
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        const diff = meanRanks[j] - meanRanks[i]
        const se = Math.sqrt(baseVar * (1 / offsets[i][1] + 1 / offsets[j][1]))
        const z = se > 0 ? Math.abs(diff) / se : 0
        const padj = Math.min(1, 2 * normSf(z) * m)
        const cmp = makeCmp(i, j, cells[i].name, cells[j].name, diff, null, null, padj)
        comparisons.push(cmp)
        pairs.push({ i, j, label: cmp.stars, sig: cmp.significant })
      }
    }
  }

  return {
    name: phTitle ? "Kruskal-Wallis test + Dunn's multiple comparisons" : 'Kruskal-Wallis test',
    posthoc: phTitle,
    rows: [
      ['Test', 'Kruskal-Wallis test'],
      ['Kruskal-Wallis statistic', fmtN(H)],
      ['P value', fmtP(p)],
      ['P value summary', st],
      ['Do the medians vary significantly (P < 0.05)?', p < 0.05 ? 'Yes' : 'No'],
    ],
    comparisons,
    _pairs: pairs,
  }
}

function anova2(rowNames: string[], colNames: string[], grid: CellStats[][], posthoc: string): TestOut {
  const R = rowNames.length, C = colNames.length
  if (R < 2 || C < 2) throw new Error('Two-way ANOVA needs at least 2 rows and 2 columns')
  const obs: { r: number; c: number; y: number }[] = []
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const cell = grid[r][c]
      if (!cell.raw || cell.raw.length === 0) throw new Error('Two-way ANOVA requires raw replicate values in all cells')
      for (const y of cell.raw) obs.push({ r, c, y })
    }
  }
  const N = obs.length
  const rowCode = (r: number) => Array.from({ length: R - 1 }, (_, i) => (r === i ? 1 : r === R - 1 ? -1 : 0))
  const colCode = (c: number) => Array.from({ length: C - 1 }, (_, j) => (c === j ? 1 : c === C - 1 ? -1 : 0))
  const buildX = (incR: boolean, incC: boolean, incI: boolean) => obs.map(({ r, c }) => {
    const rc = rowCode(r), cc = colCode(c)
    const row = [1]
    if (incR) row.push(...rc)
    if (incC) row.push(...cc)
    if (incI) for (const a of rc) for (const b of cc) row.push(a * b)
    return row
  })
  const yVec = obs.map((o) => o.y)
  const sseOf = (X: number[][]) => {
    const { coef } = lstsq(X, yVec)
    let sse = 0
    for (let i = 0; i < N; i++) {
      let yh = 0
      for (let j = 0; j < coef.length; j++) yh += X[i][j] * coef[j]
      sse += (yVec[i] - yh) ** 2
    }
    return sse
  }

  const sseFull = sseOf(buildX(true, true, true))
  const ssRow = Math.max(0, sseOf(buildX(false, true, true)) - sseFull)
  const ssCol = Math.max(0, sseOf(buildX(true, false, true)) - sseFull)
  const ssInt = Math.max(0, sseOf(buildX(true, true, false)) - sseFull)
  const dfR = R - 1, dfC = C - 1, dfI = dfR * dfC, dfE = N - R * C
  if (dfE <= 0) throw new Error('Two-way ANOVA needs replicates (residual DF must be > 0)')
  const msE = sseFull / dfE
  const fmtTerm = (ss: number, df: number) => {
    const f = msE > 0 ? (ss / df) / msE : Infinity
    const p = fSf(f, df, dfE)
    return `F(${df}, ${dfE}) = ${fmtN(f)}, P = ${fmtP(p)} (${stars(p)})`
  }

  const comparisons: Comparison[] = []
  const pairs: { i: number; j: number; row: number; label: string; sig: boolean }[] = []
  let phTitle: string | undefined
  if (posthoc !== 'none') {
    phTitle = posthoc === 'tukey' ? "Tukey's multiple comparisons (within rows)" : "Šídák's multiple comparisons (within rows)"
    const mTotal = R * ((C * (C - 1)) / 2)
    for (let r = 0; r < R; r++) {
      for (let i = 0; i < C; i++) {
        for (let j = i + 1; j < C; j++) {
          const a = grid[r][i], b = grid[r][j]
          const diff = b.mean - a.mean
          let padj: number, lo: number, hi: number
          if (posthoc === 'tukey') {
            const se = Math.sqrt(0.5 * msE * (1 / a.n + 1 / b.n))
            const q = se > 0 ? Math.abs(diff) / se : 0
            padj = studentizedRangeSf(q, C, dfE)
            const qCrit = studentizedRangePpf(0.95, C, dfE)
            lo = diff - qCrit * se; hi = diff + qCrit * se
          } else {
            const se = Math.sqrt(msE * (1 / a.n + 1 / b.n))
            const t = se > 0 ? Math.abs(diff) / se : 0
            padj = Math.min(1, 1 - Math.pow(1 - tTwoSidedP(t, dfE), mTotal))
            const tc = tPpf(1 - (1 - Math.pow(0.95, 1 / mTotal)) / 2, dfE)
            lo = diff - tc * se; hi = diff + tc * se
          }
          const cmp = makeCmp(i, j, colNames[i], colNames[j], diff, lo, hi, padj, r, rowNames[r])
          comparisons.push(cmp)
          pairs.push({ i, j, row: r, label: cmp.stars, sig: cmp.significant })
        }
      }
    }
  }

  return {
    name: 'Two-way ANOVA (Type III)',
    posthoc: phTitle,
    rows: [
      ['Interaction', fmtTerm(ssInt, dfI)],
      ['Row factor', fmtTerm(ssRow, dfR)],
      ['Column factor', fmtTerm(ssCol, dfC)],
      ['Residual', `SS = ${fmtN(sseFull)}, DF = ${dfE}, MS = ${fmtN(msE)}`],
    ],
    comparisons,
    _pairs: pairs,
  }
}

// ------------------------------------------------------------------ Shapes & Brackets
function buildShape(raw: number[] | null, x: number, half: number, plot: 'box' | 'violin', whiskers: 'minmax' | 'tukey'): ShapeStats | null {
  if (!raw || raw.length === 0) return null
  const s = [...raw].sort((a, b) => a - b)
  const q1 = quantileWeibull(s, 0.25), med = quantileWeibull(s, 0.5), q3 = quantileWeibull(s, 0.75)
  let lo = s[0], hi = s[s.length - 1], outliers: number[] = []
  if (whiskers === 'tukey') {
    const iqr = q3 - q1
    const fl = q1 - 1.5 * iqr, fh = q3 + 1.5 * iqr
    const inside = s.filter((v) => v >= fl && v <= fh)
    outliers = s.filter((v) => v < fl || v > fh)
    if (inside.length) { lo = inside[0]; hi = inside[inside.length - 1] }
  }
  const sh: ShapeStats = { x, half, q1, median: med, q3, lo, hi, outliers }
  if (plot === 'violin' && s.length >= 2 && s[s.length - 1] > s[0]) {
    const ys = linspace(s[0], s[s.length - 1], 60)
    const dens = gaussianKde(s, ys)
    const maxD = Math.max(...dens) || 1
    sh.violin = { y: ys, w: dens.map((d) => (d / maxD) * half * 0.9) }
  }
  return sh
}

function jitterPoints(raw: number[], xCenter: number, spread: number): { x: number[]; y: number[] } {
  const n = raw.length
  const xs = raw.map((_, i) => xCenter + (n === 1 ? 0 : (i / (n - 1) - 0.5) * 2) * spread * 0.65 * Math.cos(i * 1.7))
  return { x: xs, y: raw }
}

function placeBrackets(pairs: { x1: number; x2: number; label: string }[], yTop: number, ySpan: number) {
  if (pairs.length === 0) return { brackets: [], yExtent: yTop + ySpan * 0.08 }
  const step = Math.max(ySpan * 0.095, 1e-6)
  const tick = step * 0.28
  const sorted = [...pairs].sort((a, b) => Math.abs(a.x2 - a.x1) - Math.abs(b.x2 - b.x1))
  const levels: { x1: number; x2: number }[][] = []
  const brackets: GroupResult['brackets'] = []
  let maxY = yTop
  for (const p of sorted) {
    const lo = Math.min(p.x1, p.x2), hi = Math.max(p.x1, p.x2)
    let lv = 0
    while (lv < levels.length && levels[lv].some((o) => !(hi <= o.x1 - 0.05 || lo >= o.x2 + 0.05))) lv++
    if (!levels[lv]) levels[lv] = []
    levels[lv].push({ x1: lo, x2: hi })
    const y = yTop + step * (lv + 0.7)
    brackets.push({ x1: lo, x2: hi, y, tick, label: p.label })
    if (y + step * 0.8 > maxY) maxY = y + step * 0.8
  }
  return { brackets, yExtent: maxY }
}

export function analyzeGroups(req: GroupsRequest): GroupResult {
  const whiskers = req.whiskers ?? 'minmax'
  let plot = req.plot
  let plotError: string | null = null

  if (req.table_type === 'column') {
    const groups = req.groups ?? []
    const cells = groups.map((g) => summarizeCell(g.name, g))
    const hasRaw = cells.some((c) => c.raw && c.raw.length > 0)
    if ((plot === 'box' || plot === 'violin') && !hasRaw) {
      plot = 'bar'
      plotError = 'Box and violin plots need raw values (not Mean/SD/N) — showing a bar graph.'
    }

    const bw = 0.65
    const series = cells.map((c, i) => ({
      name: c.name,
      x: [i],
      mean: [cleanNum(c.mean)],
      err: [errVal(c, req.error)],
      n: [c.n],
      points: c.raw ? jitterPoints(c.raw, i, bw * 0.45) : { x: [], y: [] },
      shapes: (plot === 'box' || plot === 'violin') ? [buildShape(c.raw, i, bw * 0.5, plot, whiskers)] : undefined,
    }))

    let testOut: TestOut | null = null
    if (req.test !== 'none') {
      try {
        if (req.test === 't_unpaired') testOut = tUnpaired(cells[0], cells[1], false)
        else if (req.test === 't_welch') testOut = tUnpaired(cells[0], cells[1], true)
        else if (req.test === 't_paired') testOut = tPaired(cells[0], cells[1])
        else if (req.test === 'mann_whitney') testOut = mannWhitney(cells[0], cells[1])
        else if (req.test === 'anova1') testOut = anova1(cells, req.posthoc)
        else if (req.test === 'kruskal') testOut = kruskalDunn(cells, req.posthoc)
      } catch (e) {
        testOut = { name: req.test, rows: [], comparisons: [], error: (e as Error).message }
      }
    }

    const ys: number[] = []
    series.forEach((s) => {
      s.mean.forEach((m, k) => { if (m !== null) ys.push(m, m + (s.err[k] ?? 0)) })
      s.points.y.forEach((v) => ys.push(v))
      s.shapes?.forEach((sh) => { if (sh) ys.push(sh.lo, sh.hi, ...sh.outliers) })
    })
    const yMin = ys.length ? Math.min(0, ...ys) : 0
    const yTop = ys.length ? Math.max(...ys) : 1
    const ySpan = Math.max(yTop - yMin, 1)

    const pairs = (testOut?._pairs ?? [])
      .filter((p) => p.sig || req.show_ns)
      .map((p) => ({ x1: p.i, x2: p.j, label: p.label }))
    const { brackets, yExtent } = placeBrackets(pairs, yTop, ySpan)
    const cleanTest = testOut ? { name: testOut.name, rows: testOut.rows, comparisons: testOut.comparisons, posthoc: testOut.posthoc, error: testOut.error } : null

    return {
      table_type: 'column',
      plot,
      plot_error: plotError,
      error: req.error,
      bar_width: bw,
      ticks: { x: cells.map((_, i) => i), labels: cells.map((c) => c.name) },
      series,
      descriptives: cells.map((c) => ({
        name: c.name, n: c.n, mean: cleanNum(c.mean), sd: cleanNum(c.sd), sem: cleanNum(c.sem),
        median: cleanNum(c.median), min: cleanNum(c.min), max: cleanNum(c.max),
      })),
      test: cleanTest,
      brackets,
      y_extent: yExtent,
    }
  }

  // Grouped table
  const rowNames = req.rows ?? []
  const datasets = req.datasets ?? []
  const R = rowNames.length, C = datasets.length
  const grid: CellStats[][] = rowNames.map((rn, r) =>
    datasets.map((ds) => summarizeCell(`${rn} · ${ds.name}`, ds.cells[r] ?? {})),
  )
  const hasRaw = grid.some((row) => row.some((c) => c.raw && c.raw.length > 0))
  if ((plot === 'box' || plot === 'violin') && !hasRaw) {
    plot = 'bar'
    plotError = 'Box and violin plots need raw values (not Mean/SD/N) — showing a bar graph.'
  }

  const groupSpan = 0.78
  const bw = groupSpan / Math.max(C, 1)
  const xOf = (r: number, c: number) => r + (c - (C - 1) / 2) * bw

  const series = datasets.map((ds, c) => {
    const xs: number[] = [], ms: (number | null)[] = [], es: (number | null)[] = [], ns: (number | null)[] = []
    const ptX: number[] = [], ptY: number[] = []
    const shapes: (ShapeStats | null)[] = []
    for (let r = 0; r < R; r++) {
      const cell = grid[r][c]
      const xc = xOf(r, c)
      xs.push(xc); ms.push(cleanNum(cell.mean)); es.push(errVal(cell, req.error)); ns.push(cell.n)
      if (cell.raw) {
        const j = jitterPoints(cell.raw, xc, bw * 0.42)
        ptX.push(...j.x); ptY.push(...j.y)
      }
      if (plot === 'box' || plot === 'violin') shapes.push(buildShape(cell.raw, xc, bw * 0.46, plot, whiskers))
    }
    return {
      name: ds.name, x: xs, mean: ms, err: es, n: ns,
      points: { x: ptX, y: ptY },
      shapes: (plot === 'box' || plot === 'violin') ? shapes : undefined,
    }
  })

  let testOut: TestOut | null = null
  if (req.test === 'anova2') {
    try {
      testOut = anova2(rowNames, datasets.map((d) => d.name), grid, req.posthoc)
    } catch (e) {
      testOut = { name: 'Two-way ANOVA', rows: [], comparisons: [], error: (e as Error).message }
    }
  }

  const ys: number[] = []
  series.forEach((s) => {
    s.mean.forEach((m, k) => { if (m !== null) ys.push(m, m + (s.err[k] ?? 0)) })
    s.points.y.forEach((v) => ys.push(v))
    s.shapes?.forEach((sh) => { if (sh) ys.push(sh.lo, sh.hi, ...sh.outliers) })
  })
  const yMin = ys.length ? Math.min(0, ...ys) : 0
  const yTop = ys.length ? Math.max(...ys) : 1
  const ySpan = Math.max(yTop - yMin, 1)

  const pairs = (testOut?._pairs ?? [])
    .filter((p) => p.sig || req.show_ns)
    .map((p) => ({ x1: xOf(p.row ?? 0, p.i), x2: xOf(p.row ?? 0, p.j), label: p.label }))
  const { brackets, yExtent } = placeBrackets(pairs, yTop, ySpan)
  const cleanTest = testOut ? { name: testOut.name, rows: testOut.rows, comparisons: testOut.comparisons, posthoc: testOut.posthoc, error: testOut.error } : null

  return {
    table_type: 'grouped',
    plot,
    plot_error: plotError,
    error: req.error,
    bar_width: bw * 0.88,
    ticks: { x: rowNames.map((_, r) => r), labels: rowNames },
    series,
    descriptives: grid.flat().map((c) => ({
      name: c.name, n: c.n, mean: cleanNum(c.mean), sd: cleanNum(c.sd), sem: cleanNum(c.sem),
      median: cleanNum(c.median), min: cleanNum(c.min), max: cleanNum(c.max),
    })),
    test: cleanTest,
    brackets,
    y_extent: yExtent,
  }
}
