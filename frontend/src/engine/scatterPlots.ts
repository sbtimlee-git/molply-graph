// Pure TypeScript engine for high-density 2D biological scatter plots:
// 1. Volcano Plot (Transcriptomics / Proteomics: log2FC vs -log10(p-value))
// 2. FACS Dot Plot (Flow Cytometry: Marker A/FSC vs Marker B/SSC with density coloring, biexponential/log scaling, & quadrant gating)

export type ScatterKind = 'volcano' | 'facs'
export type VolcanoXMode = 'log2fc' | 'fc'
export type VolcanoYMode = 'pvalue' | 'neglog10p'
export type FacsRenderMode = 'density' | 'contour' | 'group'
export type FacsAxisScale = 'linear' | 'log10' | 'biexp'

export interface VolcanoRow {
  label: string
  x: string
  y: string
}

export interface FacsRow {
  x: string
  y: string
  group: string
}

export interface ScatterSheet {
  id: string
  name: string
  kind: ScatterKind
  title: string
  xLabel: string
  yLabel: string
  // Volcano data & settings
  volcanoRows: VolcanoRow[]
  xMode: VolcanoXMode
  yMode: VolcanoYMode
  fcCutoff: number
  pCutoff: number
  topNLabels: number
  highlightQuery: string
  // FACS data & settings
  facsRows: FacsRow[]
  facsMode: FacsRenderMode
  facsXScale: FacsAxisScale
  facsYScale: FacsAxisScale
  cofactor: number
  showQuadrants: boolean
  gateX: string
  gateY: string
  // Shared visual sizing
  markerSize: number
  plotWidth: number  // 0 = auto
  plotHeight: number
  fontSize: number
}

export interface VolcanoPoint {
  rowIdx: number
  label: string
  x: number       // log2FC
  y: number       // -log10(p)
  rawX: number
  rawY: number
  status: 'up' | 'down' | 'ns'
  score: number
}

export interface VolcanoComputed {
  points: VolcanoPoint[]
  up: VolcanoPoint[]
  down: VolcanoPoint[]
  ns: VolcanoPoint[]
  labeled: VolcanoPoint[]
  yCutoff: number
  fcCutoff: number
  pCutoff: number
  rowStatus: Map<number, 'up' | 'down' | 'ns'>
}

export interface FacsPoint {
  rowIdx: number
  rawX: number
  rawY: number
  tx: number
  ty: number
  group: string
  density: number // normalized [0, 1]
}

export interface FacsQuadrants {
  gateRawX: number
  gateRawY: number
  gateTx: number
  gateTy: number
  q1: { count: number; pct: number } // UL: X < gateX, Y >= gateY
  q2: { count: number; pct: number } // UR: X >= gateX, Y >= gateY
  q3: { count: number; pct: number } // LL: X < gateX, Y < gateY
  q4: { count: number; pct: number } // LR: X >= gateX, Y < gateY
}

export interface FacsComputed {
  points: FacsPoint[]
  groups: string[]
  quadrants: FacsQuadrants | null
  xRange: [number, number]
  yRange: [number, number]
  xTicks: { vals: number[]; text: string[] }
  yTicks: { vals: number[]; text: string[] }
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function parseNum(s: string | undefined): number | null {
  if (s === undefined) return null
  const t = s.trim().replace(/,/g, '')
  if (!t) return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

// ------------------------------------------------------------------ Volcano Computation
export function computeVolcano(sheet: ScatterSheet): VolcanoComputed {
  const fcCut = Math.max(0, Number.isFinite(sheet.fcCutoff) ? sheet.fcCutoff : 1)
  const pCut = Math.min(1, Math.max(1e-300, Number.isFinite(sheet.pCutoff) && sheet.pCutoff > 0 ? sheet.pCutoff : 0.05))
  const yCut = -Math.log10(pCut)

  const points: VolcanoPoint[] = []
  const up: VolcanoPoint[] = []
  const down: VolcanoPoint[] = []
  const ns: VolcanoPoint[] = []
  const rowStatus = new Map<number, 'up' | 'down' | 'ns'>()

  sheet.volcanoRows.forEach((row, idx) => {
    const rx = parseNum(row.x)
    const ry = parseNum(row.y)
    if (rx === null || ry === null) return
    const x = sheet.xMode === 'fc' ? (rx > 0 ? Math.log2(rx) : NaN) : rx
    const y = sheet.yMode === 'pvalue' ? (ry > 0 ? -Math.log10(Math.max(ry, 1e-300)) : NaN) : ry
    if (!Number.isFinite(x) || !Number.isFinite(y)) return

    let status: 'up' | 'down' | 'ns' = 'ns'
    if (y >= yCut && x >= fcCut) status = 'up'
    else if (y >= yCut && x <= -fcCut) status = 'down'

    const pt: VolcanoPoint = {
      rowIdx: idx,
      label: row.label.trim() || `Row ${idx + 1}`,
      x,
      y,
      rawX: rx,
      rawY: ry,
      status,
      score: Math.abs(x) * Math.max(0.2, y),
    }
    points.push(pt)
    rowStatus.set(idx, status)
    if (status === 'up') up.push(pt)
    else if (status === 'down') down.push(pt)
    else ns.push(pt)
  })

  // Balanced Top-N auto labels + user-pinned query matches
  const pinnedTerms = sheet.highlightQuery
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  const labeledMap = new Map<number, VolcanoPoint>()
  if (pinnedTerms.length > 0) {
    for (const pt of points) {
      const low = pt.label.toLowerCase()
      if (pinnedTerms.some((term) => low === term || low.includes(term))) {
        labeledMap.set(pt.rowIdx, pt)
      }
    }
  }
  const topN = Math.max(0, Math.min(40, Math.round(sheet.topNLabels || 0)))
  if (topN > 0) {
    const sortedUp = [...up].sort((a, b) => b.score - a.score)
    const sortedDown = [...down].sort((a, b) => b.score - a.score)
    const halfUp = Math.ceil(topN / 2)
    const halfDown = Math.floor(topN / 2)
    const takeUp = sortedUp.slice(0, halfUp)
    const takeDown = sortedDown.slice(0, halfDown)
    for (const p of [...takeUp, ...takeDown]) labeledMap.set(p.rowIdx, p)
    // Fill remaining slots if one side had fewer than half
    if (labeledMap.size < topN) {
      const rest = [...up, ...down].sort((a, b) => b.score - a.score)
      for (const p of rest) {
        if (labeledMap.size >= topN) break
        labeledMap.set(p.rowIdx, p)
      }
    }
  }

  return {
    points,
    up,
    down,
    ns,
    labeled: [...labeledMap.values()],
    yCutoff: yCut,
    fcCutoff: fcCut,
    pCutoff: pCut,
    rowStatus,
  }
}

// ------------------------------------------------------------------ FACS Computation
export function transformFacsVal(v: number, scale: FacsAxisScale, cofactor: number): number {
  if (scale === 'linear') return v
  if (scale === 'log10') return v > 0 ? Math.log10(v) : NaN
  const cf = Math.max(1, cofactor || 150)
  return Math.asinh(v / cf)
}

export function inverseFacsVal(t: number, scale: FacsAxisScale, cofactor: number): number {
  if (scale === 'linear') return t
  if (scale === 'log10') return Math.pow(10, t)
  const cf = Math.max(1, cofactor || 150)
  return cf * Math.sinh(t)
}

function niceLinearTicks(lo: number, hi: number, count = 6): { vals: number[]; text: string[] } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return { vals: [0, 1], text: ['0', '1'] }
  const span = hi - lo
  const raw = span / Math.max(count - 1, 1)
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag
  const start = Math.ceil(lo / step - 1e-9) * step
  const vals: number[] = []
  const text: string[] = []
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    const clean = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10))
    vals.push(clean)
    const av = Math.abs(clean)
    if (av >= 1e5 || (av > 0 && av < 1e-3)) text.push(clean.toExponential(0))
    else if (av >= 1000 && clean % 1000 === 0) text.push(`${clean / 1000}k`)
    else text.push(String(Number(clean.toPrecision(4))))
  }
  return vals.length ? { vals, text } : { vals: [lo, hi], text: [lo.toPrecision(3), hi.toPrecision(3)] }
}

function buildFacsTicks(lo: number, hi: number, scale: FacsAxisScale, cofactor: number): { vals: number[]; text: string[] } {
  if (scale === 'linear') return niceLinearTicks(lo, hi, 6)
  if (scale === 'log10') {
    const e0 = Math.floor(lo)
    const e1 = Math.ceil(hi)
    const vals: number[] = []
    const text: string[] = []
    for (let e = e0; e <= e1; e++) {
      if (e >= lo - 0.15 && e <= hi + 0.15) {
        vals.push(e)
        text.push(e === 0 ? '1' : e === 1 ? '10' : `10^${e}`)
      }
    }
    return vals.length >= 2 ? { vals, text } : niceLinearTicks(lo, hi, 5)
  }
  // Biexponential / arcsinh FlowJo-style ticks: ..., -10^2, 0, 10^2, 10^3, 10^4, 10^5
  const cf = Math.max(1, cofactor || 150)
  const rawCands = [-1000, -100, 0, 100, 1000, 10000, 100000, 1000000]
  const labels = ['-10²', '-10²', '0', '10²', '10³', '10⁴', '10⁵', '10⁶']
  labels[0] = '-10³'
  const vals: number[] = []
  const text: string[] = []
  rawCands.forEach((rv, i) => {
    const tv = Math.asinh(rv / cf)
    if (tv >= lo - 0.05 && tv <= hi + 0.05) {
      vals.push(tv)
      text.push(labels[i])
    }
  })
  return vals.length >= 2 ? { vals, text } : niceLinearTicks(lo, hi, 5)
}

// FlowJo-style pseudo-color density stops (deep blue -> cyan -> green -> yellow -> red)
export const FACS_DENSITY_STOPS: [number, [number, number, number]][] = [
  [0, [29, 78, 216]],    // #1d4ed8
  [0.25, [6, 182, 212]], // #06b6d4
  [0.5, [34, 197, 94]],  // #22c55e
  [0.75, [250, 204, 21]],// #facc15
  [1, [220, 38, 38]],    // #dc2626
]

export const FACS_GROUP_PALETTE = ['#2563eb', '#dc2626', '#059669', '#9333ea', '#ea580c', '#0891b2', '#64748b']

export function sampleRgbStops(stops: [number, [number, number, number]][], tRaw: number): string {
  const t = Math.max(0, Math.min(1, tRaw))
  for (let i = 0; i + 1 < stops.length; i++) {
    const [t0, c0] = stops[i]
    const [t1, c1] = stops[i + 1]
    if (t <= t1 || i === stops.length - 2) {
      const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f)
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f)
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f)
      return `rgb(${r},${g},${b})`
    }
  }
  const last = stops[stops.length - 1][1]
  return `rgb(${last[0]},${last[1]},${last[2]})`
}

export function computeFacs(sheet: ScatterSheet): FacsComputed {
  const rawPts: { rowIdx: number; rawX: number; rawY: number; tx: number; ty: number; group: string }[] = []
  const groupSet = new Set<string>()

  sheet.facsRows.forEach((row, idx) => {
    const rx = parseNum(row.x)
    const ry = parseNum(row.y)
    if (rx === null || ry === null) return
    const tx = transformFacsVal(rx, sheet.facsXScale, sheet.cofactor)
    const ty = transformFacsVal(ry, sheet.facsYScale, sheet.cofactor)
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) return
    const grp = row.group.trim() || 'Cells'
    groupSet.add(grp)
    rawPts.push({ rowIdx: idx, rawX: rx, rawY: ry, tx, ty, group: grp })
  })

  if (!rawPts.length) {
    return {
      points: [],
      groups: [],
      quadrants: null,
      xRange: [0, 1],
      yRange: [0, 1],
      xTicks: { vals: [0, 1], text: ['0', '1'] },
      yTicks: { vals: [0, 1], text: ['0', '1'] },
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of rawPts) {
    if (p.tx < minX) minX = p.tx
    if (p.tx > maxX) maxX = p.tx
    if (p.ty < minY) minY = p.ty
    if (p.ty > maxY) maxY = p.ty
  }
  const padX = (maxX - minX || 1) * 0.06
  const padY = (maxY - minY || 1) * 0.06
  const xLo = minX - padX, xHi = maxX + padX
  const yLo = minY - padY, yHi = maxY + padY

  // Fast O(N) 2D histogram binning + 3x3 Gaussian smoothing for FlowJo-style pseudo-color density
  const B = 56
  const grid = new Float64Array(B * B)
  const spanX = xHi - xLo || 1
  const spanY = yHi - yLo || 1
  for (const p of rawPts) {
    const bx = Math.min(B - 1, Math.max(0, Math.floor(((p.tx - xLo) / spanX) * B)))
    const by = Math.min(B - 1, Math.max(0, Math.floor(((p.ty - yLo) / spanY) * B)))
    grid[by * B + bx] += 1
  }
  const smooth = new Float64Array(B * B)
  const kW = [1, 2, 1]
  let maxD = 1e-9
  for (let y = 0; y < B; y++) {
    for (let x = 0; x < B; x++) {
      let acc = 0, wSum = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= B) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= B) continue
          const w = kW[dy + 1] * kW[dx + 1]
          acc += grid[ny * B + nx] * w
          wSum += w
        }
      }
      const val = acc / wSum
      smooth[y * B + x] = val
      if (val > maxD) maxD = val
    }
  }

  const points: FacsPoint[] = rawPts.map((p) => {
    const bx = Math.min(B - 1, Math.max(0, Math.floor(((p.tx - xLo) / spanX) * B)))
    const by = Math.min(B - 1, Math.max(0, Math.floor(((p.ty - yLo) / spanY) * B)))
    // Mild sqrt stretch makes intermediate densities pop nicely like FlowJo
    const dNorm = Math.sqrt(smooth[by * B + bx] / maxD)
    return { ...p, density: dNorm }
  })

  // Sort low-density to high-density so dense red cores draw on top cleanly
  points.sort((a, b) => a.density - b.density)

  let quadrants: FacsQuadrants | null = null
  if (sheet.showQuadrants) {
    const gxParsed = parseNum(sheet.gateX)
    const gyParsed = parseNum(sheet.gateY)
    const gateTx = gxParsed !== null && Number.isFinite(transformFacsVal(gxParsed, sheet.facsXScale, sheet.cofactor))
      ? transformFacsVal(gxParsed, sheet.facsXScale, sheet.cofactor)
      : (minX + maxX) * 0.5
    const gateTy = gyParsed !== null && Number.isFinite(transformFacsVal(gyParsed, sheet.facsYScale, sheet.cofactor))
      ? transformFacsVal(gyParsed, sheet.facsYScale, sheet.cofactor)
      : (minY + maxY) * 0.5
    const gateRawX = gxParsed !== null ? gxParsed : inverseFacsVal(gateTx, sheet.facsXScale, sheet.cofactor)
    const gateRawY = gyParsed !== null ? gyParsed : inverseFacsVal(gateTy, sheet.facsYScale, sheet.cofactor)

    let c1 = 0, c2 = 0, c3 = 0, c4 = 0
    for (const p of points) {
      const right = p.tx >= gateTx
      const top = p.ty >= gateTy
      if (!right && top) c1++
      else if (right && top) c2++
      else if (!right && !top) c3++
      else c4++
    }
    const N = points.length
    quadrants = {
      gateRawX,
      gateRawY,
      gateTx,
      gateTy,
      q1: { count: c1, pct: (c1 / N) * 100 },
      q2: { count: c2, pct: (c2 / N) * 100 },
      q3: { count: c3, pct: (c3 / N) * 100 },
      q4: { count: c4, pct: (c4 / N) * 100 },
    }
  }

  return {
    points,
    groups: [...groupSet],
    quadrants,
    xRange: [xLo, xHi],
    yRange: [yLo, yHi],
    xTicks: buildFacsTicks(xLo, xHi, sheet.facsXScale, sheet.cofactor),
    yTicks: buildFacsTicks(yLo, yHi, sheet.facsYScale, sheet.cofactor),
  }
}

// ------------------------------------------------------------------ Blank & Sample Generators
export function blankScatterSheet(kind: ScatterKind, name = 'Sheet 1'): ScatterSheet {
  return {
    id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    kind,
    title: '',
    xLabel: kind === 'volcano' ? 'log2(Fold Change)' : 'Marker A (FITC-A)',
    yLabel: kind === 'volcano' ? '-log10(p-value)' : 'Marker B (PE-A)',
    volcanoRows: Array.from({ length: 12 }, () => ({ label: '', x: '', y: '' })),
    xMode: 'log2fc',
    yMode: 'pvalue',
    fcCutoff: 1.0,
    pCutoff: 0.05,
    topNLabels: 10,
    highlightQuery: '',
    facsRows: Array.from({ length: 12 }, () => ({ x: '', y: '', group: '' })),
    facsMode: 'density',
    facsXScale: 'biexp',
    facsYScale: 'biexp',
    cofactor: 150,
    showQuadrants: true,
    gateX: '',
    gateY: '',
    markerSize: kind === 'volcano' ? 6 : 4.5,
    plotWidth: 0,
    plotHeight: 460,
    fontSize: 13,
  }
}

function makeRng(seedInit: number) {
  let seed = seedInit
  const next = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  const gauss = () => {
    const u1 = Math.max(1e-12, next())
    const u2 = next()
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  }
  return { next, gauss }
}

/** Realistic synthetic RNA-seq differential expression dataset (420 genes). */
export function sampleVolcanoSheet(): ScatterSheet {
  const { next, gauss } = makeRng(20261)
  const upSymbols = ['CDKN1A', 'BAX', 'GDF15', 'IL6', 'TNF', 'CXCL8', 'BBC3', 'ATF3', 'DDIT3', 'SESN2', 'FAS', 'BTG2', 'MDM2', 'PMAIP1', 'GADD45A']
  const downSymbols = ['MYC', 'CCND1', 'MKI67', 'CDK4', 'PCNA', 'TOP2A', 'BIRC5', 'E2F1', 'AURKA', 'PLK1', 'BCL2', 'VEGFA', 'MCM2', 'CDC20', 'CCNB1']
  const rows: VolcanoRow[] = []

  // Clear Up-regulated hits
  upSymbols.forEach((sym, i) => {
    const fc = 1.35 + (upSymbols.length - i) * 0.18 + Math.abs(gauss() * 0.35)
    const negLogP = 2.2 + (upSymbols.length - i) * 0.42 + Math.abs(gauss() * 0.6)
    const p = Math.pow(10, -negLogP)
    rows.push({ label: sym, x: fc.toFixed(3), y: p.toExponential(2) })
  })
  // Clear Down-regulated hits
  downSymbols.forEach((sym, i) => {
    const fc = -(1.3 + (downSymbols.length - i) * 0.17 + Math.abs(gauss() * 0.35))
    const negLogP = 2.0 + (downSymbols.length - i) * 0.40 + Math.abs(gauss() * 0.55)
    const p = Math.pow(10, -negLogP)
    rows.push({ label: sym, x: fc.toFixed(3), y: p.toExponential(2) })
  })
  // Secondary significant + background NS genes
  for (let i = 1; i <= 390; i++) {
    const u = next()
    let fc: number
    let negLogP: number
    if (u < 0.08) {
      fc = (1.05 + Math.abs(gauss()) * 0.9) * (next() < 0.5 ? 1 : -1)
      negLogP = 1.35 + Math.abs(gauss()) * 1.8
    } else {
      fc = gauss() * 0.72
      negLogP = Math.abs(gauss()) * 0.95 + Math.max(0, Math.abs(fc) - 0.7) * 0.5
    }
    const p = Math.min(1, Math.pow(10, -Math.max(0.01, negLogP)))
    rows.push({
      label: `GENE_${String(i).padStart(3, '0')}`,
      x: fc.toFixed(3),
      y: p < 0.001 ? p.toExponential(2) : p.toFixed(4),
    })
  }

  return {
    ...blankScatterSheet('volcano', 'RNA-seq Volcano'),
    title: 'Treatment vs Vehicle — Differential Expression',
    xLabel: 'log2(Fold Change)',
    yLabel: '-log10(p-value)',
    volcanoRows: rows,
    xMode: 'log2fc',
    yMode: 'pvalue',
    fcCutoff: 1.0,
    pCutoff: 0.05,
    topNLabels: 12,
    markerSize: 6,
  }
}

/** Realistic synthetic Flow Cytometry CD4 vs CD8 T-cell assay (1,200 single-cell events). */
export function sampleFacsCd4Cd8Sheet(): ScatterSheet {
  const { gauss } = makeRng(88421)
  const rows: FacsRow[] = []
  const pushCluster = (n: number, muX: number, sdX: number, muY: number, sdY: number, group: string) => {
    for (let i = 0; i < n; i++) {
      // Sample in biexp-like space then convert back to fluorescence intensity
      const x = Math.round(150 * Math.sinh(muX + gauss() * sdX))
      const y = Math.round(150 * Math.sinh(muY + gauss() * sdY))
      rows.push({ x: String(x), y: String(y), group })
    }
  }
  pushCluster(260, 0.25, 0.52, 0.25, 0.52, 'CD4- CD8- (DN)')
  pushCluster(480, 3.85, 0.55, 0.30, 0.50, 'CD4+ T cells')
  pushCluster(370, 0.30, 0.50, 3.65, 0.58, 'CD8+ T cells')
  pushCluster(90, 3.45, 0.55, 3.25, 0.55, 'CD4+ CD8+ (DP)')

  return {
    ...blankScatterSheet('facs', 'FACS CD4 vs CD8'),
    title: 'PBMC T-Cell Subsets (CD4-FITC vs CD8-PE)',
    xLabel: 'CD4 — FITC-A',
    yLabel: 'CD8 — PE-A',
    facsRows: rows,
    facsMode: 'density',
    facsXScale: 'biexp',
    facsYScale: 'biexp',
    cofactor: 150,
    showQuadrants: true,
    gateX: '800',
    gateY: '800',
    markerSize: 4.5,
  }
}

/** Realistic synthetic Flow Cytometry FSC vs SSC leukocyte scatter (1,000 events). */
export function sampleFacsFscSscSheet(): ScatterSheet {
  const { gauss } = makeRng(55103)
  const rows: FacsRow[] = []
  const pushCluster = (n: number, mx: number, sx: number, my: number, sy: number, group: string) => {
    for (let i = 0; i < n; i++) {
      const x = Math.max(5000, Math.round(mx + gauss() * sx))
      const y = Math.max(4000, Math.round(my + gauss() * sy))
      rows.push({ x: String(x), y: String(y), group })
    }
  }
  pushCluster(420, 78000, 12000, 34000, 8500, 'Lymphocytes')
  pushCluster(210, 126000, 15000, 76000, 14000, 'Monocytes')
  pushCluster(290, 142000, 18000, 158000, 22000, 'Granulocytes')
  pushCluster(80, 28000, 8000, 22000, 7000, 'Debris')

  return {
    ...blankScatterSheet('facs', 'FACS FSC vs SSC'),
    title: 'Leukocyte Scatter Profile (FSC-A vs SSC-A)',
    xLabel: 'FSC-A (Forward Scatter)',
    yLabel: 'SSC-A (Side Scatter)',
    facsRows: rows,
    facsMode: 'density',
    facsXScale: 'linear',
    facsYScale: 'linear',
    cofactor: 150,
    showQuadrants: true,
    gateX: '105000',
    gateY: '95000',
    markerSize: 4.5,
  }
}

// ------------------------------------------------------------------ Paste & CSV/XLSX Import
function splitCsvLines(text: string): string[][] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim().length > 0)
  if (!lines.length) return []
  const delim = lines[0].includes('\t') ? '\t' : (lines[0].split(';').length > lines[0].split(',').length ? ';' : ',')
  return lines.map((line) => {
    const out: string[] = []
    let cur = '', inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++ } else inQ = !inQ
      } else if (ch === delim && !inQ) { out.push(cur.trim()); cur = '' }
      else cur += ch
    }
    out.push(cur.trim())
    return out
  })
}

export function applyTabularToScatterSheet(grid: string[][], cur: ScatterSheet, titleHint?: string): ScatterSheet {
  const clean = grid.filter((r) => r.some((c) => c.trim() !== ''))
  if (!clean.length) return cur

  const first = clean[0]
  const firstNumericCount = first.filter((c) => parseNum(c) !== null).length
  const hasHeader = clean.length >= 2 && firstNumericCount < Math.max(1, first.length - 1)
  const headers = hasHeader ? first : first.map((_, i) => `Col ${i + 1}`)
  const body = hasHeader ? clean.slice(1) : clean

  if (cur.kind === 'volcano') {
    // Auto-detect label, log2FC, and p-value columns
    let lblIdx = -1, xIdx = -1, yIdx = -1
    let detectedXMode: VolcanoXMode = cur.xMode
    let detectedYMode: VolcanoYMode = cur.yMode
    if (hasHeader) {
      headers.forEach((h, i) => {
        const low = h.toLowerCase()
        if (lblIdx < 0 && /(gene|symbol|protein|name|id|label)/.test(low)) lblIdx = i
        else if (xIdx < 0 && /(log2|lfc|fc|fold|ratio|diff)/.test(low)) {
          xIdx = i
          if (!/log/.test(low) && /(fold|fc|ratio)/.test(low)) detectedXMode = 'fc'
          else detectedXMode = 'log2fc'
        } else if (yIdx < 0 && /(pval|p_val|p-val|padj|fdr|qval|log10|p\.val|^p$)/.test(low)) {
          yIdx = i
          detectedYMode = /log10/.test(low) ? 'neglog10p' : 'pvalue'
        }
      })
    }
    const maxCols = Math.max(...body.slice(0, 20).map((r) => r.length))
    if (xIdx < 0 || yIdx < 0) {
      // Fallback: if 2 numeric columns => (0,1); if 3+ columns with non-numeric col 0 => label=0, x=1, y=2
      const col0Num = body.slice(0, 10).filter((r) => parseNum(r[0]) !== null).length
      if (maxCols >= 3 && col0Num < Math.min(body.length, 10) * 0.5) {
        if (lblIdx < 0) lblIdx = 0
        if (xIdx < 0) xIdx = 1
        if (yIdx < 0) yIdx = 2
      } else {
        if (xIdx < 0) xIdx = 0
        if (yIdx < 0) yIdx = Math.min(1, maxCols - 1)
      }
    }
    const volcanoRows: VolcanoRow[] = body.map((r, i) => ({
      label: lblIdx >= 0 ? (r[lblIdx] ?? '') : `Item ${i + 1}`,
      x: r[xIdx] ?? '',
      y: r[yIdx] ?? '',
    }))
    return {
      ...cur,
      title: titleHint ?? cur.title,
      xLabel: hasHeader && headers[xIdx] ? headers[xIdx] : cur.xLabel,
      yLabel: hasHeader && headers[yIdx] ? (detectedYMode === 'pvalue' ? `-log10(${headers[yIdx]})` : headers[yIdx]) : cur.yLabel,
      xMode: detectedXMode,
      yMode: detectedYMode,
      volcanoRows: volcanoRows.length ? volcanoRows : cur.volcanoRows,
    }
  }

  // FACS: find first 2 numeric columns + optional text group column
  const sample = body.slice(0, 25)
  const maxCols = Math.max(...sample.map((r) => r.length))
  const numCols: number[] = []
  const txtCols: number[] = []
  for (let c = 0; c < maxCols; c++) {
    const nNum = sample.filter((r) => parseNum(r[c]) !== null).length
    if (nNum >= Math.max(1, sample.length * 0.6)) numCols.push(c)
    else txtCols.push(c)
  }
  const xIdx = numCols[0] ?? 0
  const yIdx = numCols[1] ?? Math.min(1, maxCols - 1)
  const gIdx = txtCols[0] ?? (maxCols >= 3 && numCols[2] !== undefined ? numCols[2] : -1)
  const facsRows: FacsRow[] = body.map((r) => ({
    x: r[xIdx] ?? '',
    y: r[yIdx] ?? '',
    group: gIdx >= 0 ? (r[gIdx] ?? '') : '',
  }))
  return {
    ...cur,
    title: titleHint ?? cur.title,
    xLabel: hasHeader && headers[xIdx] ? headers[xIdx] : cur.xLabel,
    yLabel: hasHeader && headers[yIdx] ? headers[yIdx] : cur.yLabel,
    facsRows: facsRows.length ? facsRows : cur.facsRows,
    gateX: '',
    gateY: '',
  }
}

export function parsePastedScatterText(text: string, cur: ScatterSheet): ScatterSheet {
  const rows = splitCsvLines(text)
  return applyTabularToScatterSheet(rows, cur)
}

export async function importScatterFile(file: File, cur: ScatterSheet): Promise<ScatterSheet> {
  const baseName = file.name.replace(/\.[^.]+$/, '')
  if (/\.xls[xm]?$/i.test(file.name)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const sn = wb.SheetNames[0]
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1, defval: '' })
    const grid = aoa.map((r) => r.map((c) => String(c ?? '').trim()))
    return applyTabularToScatterSheet(grid, cur, baseName)
  }
  const grid = splitCsvLines(await file.text())
  return applyTabularToScatterSheet(grid, cur, baseName)
}

// ------------------------------------------------------------------ Pure TS Vector SVG Renderers
export function renderVolcanoToSvg(sheet: ScatterSheet, comp: VolcanoComputed): { svg: string; width: number; height: number } {
  const W = sheet.plotWidth > 0 ? Math.round(sheet.plotWidth) : 560
  const H = Math.round(sheet.plotHeight || 440)
  const fs = sheet.fontSize || 13
  const tickFs = Math.max(8, fs - 1)
  const axisFs = fs + 1
  const titleFs = fs + 3
  const mL = Math.round(52 + fs * 1.6)
  const mR = 24
  const mT = sheet.title ? Math.round(28 + titleFs * 1.1) : 22
  const mB = Math.round(42 + fs * 1.6)
  const pW = Math.max(100, W - mL - mR)
  const pH = Math.max(100, H - mT - mB)

  const xs = comp.points.map((p) => p.x)
  const ys = comp.points.map((p) => p.y)
  const maxAbsX = Math.max(comp.fcCutoff + 0.5, ...xs.map((v) => Math.abs(v)), 1)
  const absX = maxAbsX * 1.18
  const xLo = -absX, xHi = absX
  const yHi = Math.max(comp.yCutoff * 1.35, ...(ys.length ? ys : [2])) * 1.15
  const yLo = 0

  const sx = (v: number) => mL + ((v - xLo) / (xHi - xLo || 1)) * pW
  const sy = (v: number) => mT + pH - ((v - yLo) / (yHi - yLo || 1)) * pH
  const r = Math.max(2, (sheet.markerSize || 6) * 0.48)

  const g: string[] = []
  const clipId = `vclip_${Math.random().toString(36).slice(2, 7)}`
  g.push(`<defs><clipPath id="${clipId}"><rect x="${mL}" y="${mT}" width="${pW}" height="${pH}"/></clipPath></defs>`)

  g.push(`<g clip-path="url(#${clipId})">`)
  // Cutoff lines
  const yCutPx = sy(comp.yCutoff)
  g.push(`<line x1="${mL}" y1="${yCutPx.toFixed(1)}" x2="${mL + pW}" y2="${yCutPx.toFixed(1)}" stroke="#64748b" stroke-width="1.2" stroke-dasharray="5,4"/>`)
  if (comp.fcCutoff > 0) {
    for (const fc of [-comp.fcCutoff, comp.fcCutoff]) {
      const fx = sx(fc)
      g.push(`<line x1="${fx.toFixed(1)}" y1="${mT}" x2="${fx.toFixed(1)}" y2="${mT + pH}" stroke="#64748b" stroke-width="1.2" stroke-dasharray="5,4"/>`)
    }
  }
  // NS then Down then Up points
  for (const pt of comp.ns) {
    g.push(`<circle cx="${sx(pt.x).toFixed(1)}" cy="${sy(pt.y).toFixed(1)}" r="${(r * 0.85).toFixed(1)}" fill="#94a3b8" fill-opacity="0.58"/>`)
  }
  for (const pt of comp.down) {
    g.push(`<circle cx="${sx(pt.x).toFixed(1)}" cy="${sy(pt.y).toFixed(1)}" r="${r.toFixed(1)}" fill="#2563eb" fill-opacity="0.86"/>`)
  }
  for (const pt of comp.up) {
    g.push(`<circle cx="${sx(pt.x).toFixed(1)}" cy="${sy(pt.y).toFixed(1)}" r="${r.toFixed(1)}" fill="#dc2626" fill-opacity="0.86"/>`)
  }
  // Gene labels (inward near outer edges so no text clips)
  const lblFs = Math.max(8, tickFs - 1)
  for (const pt of comp.labeled) {
    const px = sx(pt.x), py = sy(pt.y)
    const nearRight = pt.x > maxAbsX * 0.7
    const nearLeft = pt.x < -maxAbsX * 0.7
    const anchor = nearRight ? 'end' : nearLeft ? 'start' : (pt.x >= 0 ? 'start' : 'end')
    const dx = anchor === 'start' ? (r + 3) : -(r + 3)
    const color = pt.status === 'up' ? '#991b1b' : pt.status === 'down' ? '#1e40af' : '#334155'
    g.push(`<text x="${(px + dx).toFixed(1)}" y="${(py - 2).toFixed(1)}" text-anchor="${anchor}" font-size="${lblFs}" font-weight="700" fill="${color}" stroke="#ffffff" stroke-width="2.6" paint-order="stroke">${esc(pt.label)}</text>`)
  }
  g.push('</g>')

  // Axes & Ticks
  g.push(`<line x1="${mL}" y1="${mT + pH}" x2="${mL + pW}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  g.push(`<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  const xt = niceLinearTicks(xLo, xHi, 7)
  xt.vals.forEach((v, i) => {
    const px = sx(v)
    if (px < mL - 1 || px > mL + pW + 1) return
    g.push(`<line x1="${px.toFixed(1)}" y1="${mT + pH}" x2="${px.toFixed(1)}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.8"/>`)
    g.push(`<text x="${px.toFixed(1)}" y="${(mT + pH + 7 + tickFs).toFixed(1)}" text-anchor="middle" font-size="${tickFs}" font-weight="700">${esc(xt.text[i])}</text>`)
  })
  const yt = niceLinearTicks(yLo, yHi, 6)
  yt.vals.forEach((v, i) => {
    const py = sy(v)
    if (py < mT - 1 || py > mT + pH + 1) return
    g.push(`<line x1="${mL - 5}" y1="${py.toFixed(1)}" x2="${mL}" y2="${py.toFixed(1)}" stroke="#000" stroke-width="1.8"/>`)
    g.push(`<text x="${mL - 9}" y="${(py + tickFs * 0.36).toFixed(1)}" text-anchor="end" font-size="${tickFs}" font-weight="700">${esc(yt.text[i])}</text>`)
  })

  // Labels & Title
  g.push(`<text x="${mL + pW / 2}" y="${H - 10}" text-anchor="middle" font-size="${axisFs}" font-weight="700">${esc(sheet.xLabel || 'log2(Fold Change)')}</text>`)
  g.push(`<text x="${Math.max(14, axisFs + 5)}" y="${mT + pH / 2}" text-anchor="middle" font-size="${axisFs}" font-weight="700" transform="rotate(-90 ${Math.max(14, axisFs + 5)} ${mT + pH / 2})">${esc(sheet.yLabel || '-log10(p-value)')}</text>`)
  if (sheet.title) {
    g.push(`<text x="${mL + pW / 2}" y="${Math.round(titleFs + 6)}" text-anchor="middle" font-size="${titleFs}" font-weight="700">${esc(sheet.title)}</text>`)
  }

  // Compact Legend
  const lx = mL + 12, ly = mT + 14
  const legItems: [string, string][] = [
    ['#dc2626', `Up (${comp.up.length})`],
    ['#2563eb', `Down (${comp.down.length})`],
    ['#94a3b8', `NS (${comp.ns.length})`],
  ]
  const rowStep = Math.round(tickFs * 1.45)
  legItems.forEach(([col, txt], i) => {
    const y = ly + i * rowStep
    g.push(`<circle cx="${lx}" cy="${(y - tickFs * 0.3).toFixed(1)}" r="4" fill="${col}"/>`)
    g.push(`<text x="${lx + 9}" y="${y}" font-size="${tickFs}" font-weight="700" fill="#0f172a">${esc(txt)}</text>`)
  })

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${g.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}

export function renderFacsToSvg(sheet: ScatterSheet, comp: FacsComputed): { svg: string; width: number; height: number } {
  const W = sheet.plotWidth > 0 ? Math.round(sheet.plotWidth) : 560
  const H = Math.round(sheet.plotHeight || 460)
  const fs = sheet.fontSize || 13
  const tickFs = Math.max(8, fs - 1)
  const axisFs = fs + 1
  const titleFs = fs + 3
  const mL = Math.round(54 + fs * 1.6)
  const mR = 24
  const mT = sheet.title ? Math.round(28 + titleFs * 1.1) : 22
  const mB = Math.round(42 + fs * 1.6)
  const pW = Math.max(100, W - mL - mR)
  const pH = Math.max(100, H - mT - mB)

  const [xLo, xHi] = comp.xRange
  const [yLo, yHi] = comp.yRange
  const sx = (v: number) => mL + ((v - xLo) / (xHi - xLo || 1)) * pW
  const sy = (v: number) => mT + pH - ((v - yLo) / (yHi - yLo || 1)) * pH
  const r = Math.max(1.4, (sheet.markerSize || 4.5) * 0.44)

  const groupColorMap = new Map(comp.groups.map((grp, i) => [grp, FACS_GROUP_PALETTE[i % FACS_GROUP_PALETTE.length]]))

  const g: string[] = []
  const clipId = `fclip_${Math.random().toString(36).slice(2, 7)}`
  g.push(`<defs><clipPath id="${clipId}"><rect x="${mL}" y="${mT}" width="${pW}" height="${pH}"/></clipPath></defs>`)

  // Outer FlowJo-style plot frame
  g.push(`<rect x="${mL}" y="${mT}" width="${pW}" height="${pH}" fill="none" stroke="#000" stroke-width="1.8"/>`)

  g.push(`<g clip-path="url(#${clipId})">`)
  for (const pt of comp.points) {
    const col = sheet.facsMode === 'group'
      ? (groupColorMap.get(pt.group) ?? '#2563eb')
      : sampleRgbStops(FACS_DENSITY_STOPS, pt.density)
    g.push(`<circle cx="${sx(pt.tx).toFixed(1)}" cy="${sy(pt.ty).toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" fill-opacity="0.82"/>`)
  }
  if (comp.quadrants) {
    const gx = sx(comp.quadrants.gateTx)
    const gy = sy(comp.quadrants.gateTy)
    g.push(`<line x1="${gx.toFixed(1)}" y1="${mT}" x2="${gx.toFixed(1)}" y2="${mT + pH}" stroke="#0f172a" stroke-width="1.4" stroke-dasharray="5,4"/>`)
    g.push(`<line x1="${mL}" y1="${gy.toFixed(1)}" x2="${mL + pW}" y2="${gy.toFixed(1)}" stroke="#0f172a" stroke-width="1.4" stroke-dasharray="5,4"/>`)
    const qFs = Math.max(9, tickFs)
    const drawQ = (x: number, y: number, anchor: 'start' | 'end', lbl: string) => {
      g.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" font-size="${qFs}" font-weight="700" fill="#0f172a" stroke="#ffffff" stroke-width="3" paint-order="stroke">${esc(lbl)}</text>`)
    }
    drawQ(mL + 8, mT + qFs + 6, 'start', `Q1: ${comp.quadrants.q1.pct.toFixed(1)}%`)
    drawQ(mL + pW - 8, mT + qFs + 6, 'end', `Q2: ${comp.quadrants.q2.pct.toFixed(1)}%`)
    drawQ(mL + 8, mT + pH - 8, 'start', `Q3: ${comp.quadrants.q3.pct.toFixed(1)}%`)
    drawQ(mL + pW - 8, mT + pH - 8, 'end', `Q4: ${comp.quadrants.q4.pct.toFixed(1)}%`)
  }
  g.push('</g>')

  // Ticks
  comp.xTicks.vals.forEach((v, i) => {
    const px = sx(v)
    if (px < mL - 1 || px > mL + pW + 1) return
    g.push(`<line x1="${px.toFixed(1)}" y1="${mT + pH}" x2="${px.toFixed(1)}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.6"/>`)
    g.push(`<text x="${px.toFixed(1)}" y="${(mT + pH + 7 + tickFs).toFixed(1)}" text-anchor="middle" font-size="${tickFs}" font-weight="700">${esc(comp.xTicks.text[i])}</text>`)
  })
  comp.yTicks.vals.forEach((v, i) => {
    const py = sy(v)
    if (py < mT - 1 || py > mT + pH + 1) return
    g.push(`<line x1="${mL - 5}" y1="${py.toFixed(1)}" x2="${mL}" y2="${py.toFixed(1)}" stroke="#000" stroke-width="1.6"/>`)
    g.push(`<text x="${mL - 9}" y="${(py + tickFs * 0.36).toFixed(1)}" text-anchor="end" font-size="${tickFs}" font-weight="700">${esc(comp.yTicks.text[i])}</text>`)
  })

  // Labels & Title
  g.push(`<text x="${mL + pW / 2}" y="${H - 10}" text-anchor="middle" font-size="${axisFs}" font-weight="700">${esc(sheet.xLabel || 'Marker A')}</text>`)
  g.push(`<text x="${Math.max(14, axisFs + 5)}" y="${mT + pH / 2}" text-anchor="middle" font-size="${axisFs}" font-weight="700" transform="rotate(-90 ${Math.max(14, axisFs + 5)} ${mT + pH / 2})">${esc(sheet.yLabel || 'Marker B')}</text>`)
  if (sheet.title) {
    g.push(`<text x="${mL + pW / 2}" y="${Math.round(titleFs + 6)}" text-anchor="middle" font-size="${titleFs}" font-weight="700">${esc(sheet.title)}</text>`)
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${g.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}
