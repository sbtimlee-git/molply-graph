// Pure TypeScript Prism-style vector SVG renderer + 300 dpi PNG & vector PDF export.
// Supports XY (with error bars, bands, dashed alt/shared/global curves),
// Column/Grouped (bar, dot, box, violin, significance brackets), and Multi-Graph Layout.
import type {
  AnalysisResult, ExportFormat, GroupResult, LayoutConfig, ShapeStats, Style,
} from '../api'

const PALETTE = ['#000000', '#E41A1C', '#1F4FE0', '#1A9850', '#984EA3', '#FF7F00', '#A65628']
const DEFAULT_MARKERS = ['circle', 'square', 'triangle-up', 'triangle-down', 'diamond', 'cross', 'x']

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
  if (hi <= lo) return [lo]
  const span = hi - lo
  const raw = span / Math.max(count - 1, 1)
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag
  const start = Math.ceil(lo / step - 1e-9) * step
  const ticks: number[] = []
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    ticks.push(Math.abs(v) < step * 1e-10 ? 0 : Number(v.toPrecision(10)))
  }
  return ticks.length ? ticks : [lo, hi]
}

function logTicks(lo: number, hi: number): number[] {
  const e0 = Math.ceil(Math.log10(Math.max(lo, 1e-15)))
  const e1 = Math.floor(Math.log10(Math.max(hi, 1e-15)))
  const out: number[] = []
  for (let e = e0; e <= e1; e++) out.push(Math.pow(10, e))
  return out.length >= 2 ? out : [lo, hi]
}

function fmtTick(v: number, isLog: boolean): string {
  if (isLog) {
    const e = Math.round(Math.log10(v))
    if (Math.abs(v - Math.pow(10, e)) / Math.max(v, 1e-30) < 1e-6) {
      if (e >= -2 && e <= 3) return String(Number(v.toPrecision(4)))
      return `1e${e}`
    }
  }
  if (v === 0) return '0'
  const av = Math.abs(v)
  if (av >= 1e5 || av < 1e-3) return v.toExponential(1)
  return String(Number(v.toPrecision(4)))
}

function markerSvg(kind: string, cx: number, cy: number, r: number, color: string, open = false): string {
  const fill = open ? 'white' : color
  const sw = open ? 1.4 : 0.8
  switch (kind) {
    case 'square':
      return `<rect x="${(cx - r).toFixed(2)}" y="${(cy - r).toFixed(2)}" width="${(2 * r).toFixed(2)}" height="${(2 * r).toFixed(2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`
    case 'triangle-up':
      return `<polygon points="${cx.toFixed(2)},${(cy - r * 1.2).toFixed(2)} ${(cx - r * 1.1).toFixed(2)},${(cy + r).toFixed(2)} ${(cx + r * 1.1).toFixed(2)},${(cy + r).toFixed(2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`
    case 'triangle-down':
      return `<polygon points="${cx.toFixed(2)},${(cy + r * 1.2).toFixed(2)} ${(cx - r * 1.1).toFixed(2)},${(cy - r).toFixed(2)} ${(cx + r * 1.1).toFixed(2)},${(cy - r).toFixed(2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`
    case 'diamond':
      return `<polygon points="${cx.toFixed(2)},${(cy - r * 1.2).toFixed(2)} ${(cx + r * 1.1).toFixed(2)},${cy.toFixed(2)} ${cx.toFixed(2)},${(cy + r * 1.2).toFixed(2)} ${(cx - r * 1.1).toFixed(2)},${cy.toFixed(2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`
    case 'cross':
      return `<path d="M${(cx - r).toFixed(2)},${cy.toFixed(2)} H${(cx + r).toFixed(2)} M${cx.toFixed(2)},${(cy - r).toFixed(2)} V${(cy + r).toFixed(2)}" stroke="${color}" stroke-width="2"/>`
    case 'x':
      return `<path d="M${(cx - r).toFixed(2)},${(cy - r).toFixed(2)} L${(cx + r).toFixed(2)},${(cy + r).toFixed(2)} M${(cx - r).toFixed(2)},${(cy + r).toFixed(2)} L${(cx + r).toFixed(2)},${(cy - r).toFixed(2)}" stroke="${color}" stroke-width="2"/>`
    default:
      return `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r.toFixed(2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`
  }
}

function polylinePath(xs: number[], ys: number[]): string {
  const parts: string[] = []
  let penDown = false
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) {
      parts.push(`${penDown ? 'L' : 'M'}${xs[i].toFixed(2)},${ys[i].toFixed(2)}`)
      penDown = true
    } else {
      penDown = false
    }
  }
  return parts.join(' ')
}

function drawXYPanel(result: AnalysisResult, style: Partial<Style>, W: number, H: number): string {
  const fs = style.font_size ?? 12
  const tickFs = Math.max(7, fs - 1)
  const axisFs = fs + 1
  const titleFs = fs + 2.5
  const mL = Math.round(50 + fs * 1.6)
  const mR = 24
  const mT = style.title ? Math.round(24 + titleFs * 1.1) : 22
  const mB = Math.round(38 + fs * 1.6)
  const pW = Math.max(80, W - mL - mR), pH = Math.max(80, H - mT - mB)
  const xLog = style.x_scale === 'log'
  const yLog = style.y_scale === 'log'
  const band = style.band ?? 'none'
  const lw = style.line_width ?? 2
  const r = (style.marker_size ?? 7) * 0.52

  // Gather extents
  const allX: number[] = [], allY: number[] = []
  for (const s of result.series) {
    if (style.points === 'individual') {
      s.points.x.forEach((v) => { if (!xLog || v > 0) allX.push(v) })
      s.points.y.forEach((v) => { if (!yLog || v > 0) allY.push(v) })
    } else {
      s.x.forEach((v) => { if (v !== null && (!xLog || v > 0)) allX.push(v) })
      s.mean.forEach((m, i) => {
        if (m === null) return
        const e = s.err[i] ?? 0
        if (!yLog || m - e > 0) allY.push(m - e)
        if (!yLog || m + e > 0) allY.push(m + e)
      })
    }
    if (s.fit) {
      s.fit.curve_x.forEach((v) => { if (v !== null && (!xLog || v > 0)) allX.push(v) })
      s.fit.curve_y.forEach((v) => { if (v !== null && (!yLog || v > 0)) allY.push(v) })
    }
  }
  const xDataLo = allX.length ? Math.min(...allX) : (xLog ? 1 : 0)
  const xDataHi = allX.length ? Math.max(...allX) : (xLog ? 10 : 1)
  const yDataLo = allY.length ? Math.min(...allY) : (yLog ? 1 : 0)
  const yDataHi = allY.length ? Math.max(...allY) : (yLog ? 10 : 1)

  const pad = (lo: number, hi: number, isLog: boolean): [number, number] => {
    if (isLog) {
      const a = Math.log10(Math.max(lo, 1e-15)), b = Math.log10(Math.max(hi, 1e-14))
      const d = (b - a || 1) * 0.06
      return [Math.pow(10, a - d), Math.pow(10, b + d)]
    }
    const d = (hi - lo || 1) * 0.06
    return [lo - d, hi + d]
  }
  const [xDefLo, xDefHi] = pad(xDataLo, xDataHi, xLog)
  const [yDefLo, yDefHi] = pad(yDataLo, yDataHi, yLog)
  const xLo = style.x_min ?? xDefLo, xHi = style.x_max ?? xDefHi
  const yLo = style.y_min ?? yDefLo, yHi = style.y_max ?? yDefHi

  const sx = (v: number) => {
    if (xLog) {
      if (v <= 0) return NaN
      const a = Math.log10(Math.max(xLo, 1e-15)), b = Math.log10(Math.max(xHi, 1e-14))
      return mL + ((Math.log10(v) - a) / (b - a || 1)) * pW
    }
    return mL + ((v - xLo) / (xHi - xLo || 1)) * pW
  }
  const sy = (v: number) => {
    if (yLog) {
      if (v <= 0) return NaN
      const a = Math.log10(Math.max(yLo, 1e-15)), b = Math.log10(Math.max(yHi, 1e-14))
      return mT + pH - ((Math.log10(v) - a) / (b - a || 1)) * pH
    }
    return mT + pH - ((v - yLo) / (yHi - yLo || 1)) * pH
  }

  const clipId = `clip_${Math.random().toString(36).slice(2, 8)}`
  const g: string[] = []
  g.push(`<defs><clipPath id="${clipId}"><rect x="${mL}" y="${mT}" width="${pW}" height="${pH}"/></clipPath></defs>`)

  // Data + Curves inside clip
  g.push(`<g clip-path="url(#${clipId})">`)
  const perSeries = style.series ?? []
  result.series.forEach((s, i) => {
    const color = perSeries[i]?.color || PALETTE[i % PALETTE.length]
    const marker = perSeries[i]?.marker || DEFAULT_MARKERS[i % DEFAULT_MARKERS.length]

    if (s.fit) {
      const cx = s.fit.curve_x.map((v) => (v === null ? NaN : sx(v)))
      const cy = s.fit.curve_y.map((v) => (v === null ? NaN : sy(v)))
      if (band === 'confidence' || band === 'prediction') {
        const loArr = (band === 'confidence' ? s.fit.conf_low : s.fit.pred_low).map((v) => (v === null ? NaN : sy(v)))
        const hiArr = (band === 'confidence' ? s.fit.conf_high : s.fit.pred_high).map((v) => (v === null ? NaN : sy(v)))
        const polyPts: string[] = []
        for (let j = 0; j < cx.length; j++) if (Number.isFinite(cx[j]) && Number.isFinite(hiArr[j])) polyPts.push(`${cx[j].toFixed(1)},${hiArr[j].toFixed(1)}`)
        for (let j = cx.length - 1; j >= 0; j--) if (Number.isFinite(cx[j]) && Number.isFinite(loArr[j])) polyPts.push(`${cx[j].toFixed(1)},${loArr[j].toFixed(1)}`)
        if (polyPts.length > 2) g.push(`<polygon points="${polyPts.join(' ')}" fill="${color}" fill-opacity="0.12"/>`)
        g.push(`<path d="${polylinePath(cx, loArr)}" fill="none" stroke="${color}" stroke-width="${(lw * 0.5).toFixed(2)}" stroke-dasharray="4,3"/>`)
        g.push(`<path d="${polylinePath(cx, hiArr)}" fill="none" stroke="${color}" stroke-width="${(lw * 0.5).toFixed(2)}" stroke-dasharray="4,3"/>`)
      }
      g.push(`<path d="${polylinePath(cx, cy)}" fill="none" stroke="${color}" stroke-width="${lw}"/>`)
    }
    if (s.fit_alt) {
      const cx = s.fit_alt.curve_x.map((v) => (v === null ? NaN : sx(v)))
      const cy = s.fit_alt.curve_y.map((v) => (v === null ? NaN : sy(v)))
      g.push(`<path d="${polylinePath(cx, cy)}" fill="none" stroke="${color}" stroke-width="${(lw * 0.85).toFixed(2)}" stroke-dasharray="6,4"/>`)
    }

    if (style.points === 'individual') {
      s.points.x.forEach((xv, j) => {
        const px = sx(xv), py = sy(s.points.y[j])
        if (Number.isFinite(px) && Number.isFinite(py)) g.push(markerSvg(marker, px, py, r * 0.85, color))
      })
    } else {
      s.x.forEach((xv, j) => {
        const mv = s.mean[j]
        if (xv === null || mv === null) return
        const px = sx(xv), py = sy(mv)
        if (!Number.isFinite(px) || !Number.isFinite(py)) return
        const ev = s.err[j]
        if (ev !== null && ev > 0) {
          const y1 = sy(mv + ev), y2 = sy(mv - ev)
          if (Number.isFinite(y1) && Number.isFinite(y2)) {
            g.push(`<line x1="${px.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${px.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
            g.push(`<line x1="${(px - 3.5).toFixed(2)}" y1="${y1.toFixed(2)}" x2="${(px + 3.5).toFixed(2)}" y2="${y1.toFixed(2)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
            g.push(`<line x1="${(px - 3.5).toFixed(2)}" y1="${y2.toFixed(2)}" x2="${(px + 3.5).toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
          }
        }
        g.push(markerSvg(marker, px, py, r, color))
      })
    }
  })

  // Global / Shared curves
  const names = result.series.map((s) => s.name)
  for (const gc of result.global_curves ?? []) {
    const idx = Math.max(0, names.indexOf(gc.name))
    const color = perSeries[idx]?.color || PALETTE[idx % PALETTE.length]
    g.push(`<path d="${polylinePath(gc.curve_x.map(sx), gc.curve_y.map(sy))}" fill="none" stroke="${color}" stroke-width="${(lw * 0.85).toFixed(2)}" stroke-dasharray="6,4"/>`)
  }
  if (result.shared_fit) {
    const cx = result.shared_fit.curve_x.map((v) => (v === null ? NaN : sx(v)))
    const cy = result.shared_fit.curve_y.map((v) => (v === null ? NaN : sy(v)))
    g.push(`<path d="${polylinePath(cx, cy)}" fill="none" stroke="#777777" stroke-width="${lw}" stroke-dasharray="6,4"/>`)
  }
  g.push('</g>')

  // Axes (Prism thick bottom & left spines, outward ticks)
  g.push(`<line x1="${mL}" y1="${mT + pH}" x2="${mL + pW}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  g.push(`<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)

  const xTicks = xLog ? logTicks(xLo, xHi) : niceTicks(xLo, xHi, 6)
  for (const tv of xTicks) {
    const px = sx(tv)
    if (px < mL - 1 || px > mL + pW + 1) continue
    g.push(`<line x1="${px.toFixed(2)}" y1="${mT + pH}" x2="${px.toFixed(2)}" y2="${mT + pH + 6}" stroke="#000" stroke-width="2"/>`)
    g.push(`<text x="${px.toFixed(2)}" y="${(mT + pH + 8 + tickFs).toFixed(1)}" text-anchor="middle" font-size="${tickFs}" font-weight="700">${esc(fmtTick(tv, xLog))}</text>`)
  }
  const yTicks = yLog ? logTicks(yLo, yHi) : niceTicks(yLo, yHi, 5)
  for (const tv of yTicks) {
    const py = sy(tv)
    if (py < mT - 1 || py > mT + pH + 1) continue
    g.push(`<line x1="${mL - 6}" y1="${py.toFixed(2)}" x2="${mL}" y2="${py.toFixed(2)}" stroke="#000" stroke-width="2"/>`)
    g.push(`<text x="${mL - 10}" y="${(py + tickFs * 0.36).toFixed(2)}" text-anchor="end" font-size="${tickFs}" font-weight="700">${esc(fmtTick(tv, yLog))}</text>`)
  }

  // Labels & Title
  const xLbl = style.x_label || (result.x_transform === 'log10' ? 'log[X]' : 'X')
  const yLbl = style.y_label || 'Y'
  g.push(`<text x="${mL + pW / 2}" y="${H - 10}" text-anchor="middle" font-size="${axisFs}" font-weight="700">${esc(xLbl)}</text>`)
  g.push(`<text x="${Math.max(14, axisFs + 5)}" y="${mT + pH / 2}" text-anchor="middle" font-size="${axisFs}" font-weight="700" transform="rotate(-90 ${Math.max(14, axisFs + 5)} ${mT + pH / 2})">${esc(yLbl)}</text>`)
  if (style.title) {
    g.push(`<text x="${mL + pW / 2}" y="${Math.round(titleFs + 6)}" text-anchor="middle" font-size="${titleFs}" font-weight="700">${esc(style.title)}</text>`)
  }

  // Legend
  const showLegend = style.legend === null || style.legend === undefined ? result.series.length > 1 : style.legend
  if (showLegend) {
    const rowStep = Math.round(tickFs * 1.55)
    result.series.forEach((s, i) => {
      const color = perSeries[i]?.color || PALETTE[i % PALETTE.length]
      const marker = perSeries[i]?.marker || DEFAULT_MARKERS[i % DEFAULT_MARKERS.length]
      const lx = mL + 14, ly = mT + tickFs + 4 + i * rowStep
      g.push(markerSvg(marker, lx, ly - tickFs * 0.3, Math.max(3.5, tickFs * 0.35), color))
      g.push(`<text x="${lx + 10}" y="${ly}" font-size="${tickFs}" font-weight="700">${esc(s.name)}</text>`)
    })
  }
  return g.join('\n')
}

function drawShapeSvg(sh: ShapeStats, sx: (v: number) => number, sy: (v: number) => number, color: string, lw: number, showOutliers: boolean): string {
  const g: string[] = []
  if (sh.violin) {
    const pts: string[] = []
    for (let i = 0; i < sh.violin.y.length; i++) pts.push(`${sx(sh.x - sh.violin.w[i]).toFixed(1)},${sy(sh.violin.y[i]).toFixed(1)}`)
    for (let i = sh.violin.y.length - 1; i >= 0; i--) pts.push(`${sx(sh.x + sh.violin.w[i]).toFixed(1)},${sy(sh.violin.y[i]).toFixed(1)}`)
    g.push(`<polygon points="${pts.join(' ')}" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="${lw}"/>`)
    const bw = sh.half * 0.5
    g.push(`<line x1="${sx(sh.x - bw).toFixed(1)}" y1="${sy(sh.median).toFixed(1)}" x2="${sx(sh.x + bw).toFixed(1)}" y2="${sy(sh.median).toFixed(1)}" stroke="${color}" stroke-width="${lw}"/>`)
    for (const q of [sh.q1, sh.q3]) {
      g.push(`<line x1="${sx(sh.x - bw * 0.6).toFixed(1)}" y1="${sy(q).toFixed(1)}" x2="${sx(sh.x + bw * 0.6).toFixed(1)}" y2="${sy(q).toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.65).toFixed(2)}" stroke-dasharray="3,2"/>`)
    }
    return g.join('\n')
  }
  const bw = sh.half * 0.8
  const x1 = sx(sh.x - bw), x2 = sx(sh.x + bw), yQ3 = sy(sh.q3), yQ1 = sy(sh.q1)
  g.push(`<rect x="${x1.toFixed(1)}" y="${yQ3.toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${Math.max(1, yQ1 - yQ3).toFixed(1)}" fill="white" stroke="${color}" stroke-width="${lw}"/>`)
  g.push(`<line x1="${x1.toFixed(1)}" y1="${sy(sh.median).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${sy(sh.median).toFixed(1)}" stroke="${color}" stroke-width="${(lw * 1.2).toFixed(2)}"/>`)
  for (const [a, b] of [[sh.q3, sh.hi], [sh.q1, sh.lo]]) {
    g.push(`<line x1="${sx(sh.x).toFixed(1)}" y1="${sy(a).toFixed(1)}" x2="${sx(sh.x).toFixed(1)}" y2="${sy(b).toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
    g.push(`<line x1="${sx(sh.x - bw * 0.4).toFixed(1)}" y1="${sy(b).toFixed(1)}" x2="${sx(sh.x + bw * 0.4).toFixed(1)}" y2="${sy(b).toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
  }
  if (showOutliers) {
    for (const ov of sh.outliers) g.push(markerSvg('circle', sx(sh.x), sy(ov), 3.5, color, true))
  }
  return g.join('\n')
}

function drawGroupsPanel(result: GroupResult, style: Partial<Style>, W: number, H: number): string {
  const rot = style.x_rotation ?? 0
  const fs = style.font_size ?? 12
  const tickFs = Math.max(7, fs - 1)
  const axisFs = fs + 1
  const titleFs = fs + 2.5
  const mL = Math.round(50 + fs * 1.6)
  const mR = 24
  const mT = style.title ? Math.round(24 + titleFs * 1.1) : 22
  const mB = Math.round((rot ? 56 : 36) + fs * 1.6)
  const pW = Math.max(80, W - mL - mR), pH = Math.max(80, H - mT - mB)
  const yLog = style.y_scale === 'log'
  const lw = style.line_width ?? 2
  const r = (style.marker_size ?? 7) * 0.48
  const showPoints = style.points !== 'mean'
  const grouped = result.table_type === 'grouped'
  const nTicks = Math.max(1, result.ticks.x.length)
  const xLo = -0.6, xHi = nTicks - 0.4

  const ys: number[] = []
  for (const s of result.series) {
    s.mean.forEach((m, i) => { if (m !== null) { ys.push(m); if (s.err[i]) ys.push(m + s.err[i]!, m - s.err[i]!) } })
    s.points.y.forEach((v) => ys.push(v))
    s.shapes?.forEach((sh) => { if (sh) ys.push(sh.lo, sh.hi, ...sh.outliers) })
  }
  const allNonNeg = result.series.every((s) => s.mean.every((m) => m === null || m >= 0))
  const yDefLo = yLog ? Math.max(Math.min(...ys.filter((v) => v > 0), 1), 1e-6) : (allNonNeg ? 0 : Math.min(...ys, 0))
  const yDefHi = Math.max(...ys, result.y_extent ?? 1)
  const yLo = style.y_min ?? yDefLo
  const yHi = style.y_max ?? (yDefHi * 1.03)

  const sx = (v: number) => mL + ((v - xLo) / (xHi - xLo)) * pW
  const sy = (v: number) => {
    if (yLog) {
      if (v <= 0) return NaN
      const a = Math.log10(Math.max(yLo, 1e-15)), b = Math.log10(Math.max(yHi, 1e-14))
      return mT + pH - ((Math.log10(v) - a) / (b - a || 1)) * pH
    }
    return mT + pH - ((v - yLo) / (yHi - yLo || 1)) * pH
  }

  const g: string[] = []
  const perSeries = style.series ?? []
  const bw = result.bar_width

  result.series.forEach((s, i) => {
    const color = perSeries[i]?.color || PALETTE[i % PALETTE.length]
    const marker = grouped ? (perSeries[i]?.marker || DEFAULT_MARKERS[i % DEFAULT_MARKERS.length]) : 'circle'

    if (result.plot === 'box' || result.plot === 'violin') {
      for (const sh of s.shapes ?? []) {
        if (sh) g.push(drawShapeSvg(sh, sx, sy, color, lw, !showPoints))
      }
    } else if (result.plot === 'dot') {
      s.x.forEach((xv, j) => {
        const mv = s.mean[j]
        if (mv === null) return
        const py = sy(mv)
        g.push(`<line x1="${sx(xv - bw * 0.35).toFixed(1)}" y1="${py.toFixed(1)}" x2="${sx(xv + bw * 0.35).toFixed(1)}" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="${lw}"/>`)
        const ev = s.err[j]
        if (ev) {
          const y1 = sy(mv + ev), y2 = sy(mv - ev), px = sx(xv)
          g.push(`<line x1="${px.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${px.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
          g.push(`<line x1="${(px - 4).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(px + 4).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
          g.push(`<line x1="${(px - 4).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(px + 4).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
        }
      })
    } else {
      const yZero = sy(Math.max(yLo, 0))
      s.x.forEach((xv, j) => {
        const mv = s.mean[j]
        if (mv === null) return
        const x1 = sx(xv - bw / 2), x2 = sx(xv + bw / 2), ym = sy(mv)
        const top = Math.min(ym, yZero), h = Math.abs(yZero - ym)
        g.push(`<rect x="${x1.toFixed(1)}" y="${top.toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${h.toFixed(1)}" fill="${showPoints ? 'white' : color}" stroke="${color}" stroke-width="${lw}"/>`)
        const ev = s.err[j]
        if (ev) {
          const y1 = sy(mv + ev), y2 = sy(mv - ev), px = sx(xv)
          g.push(`<line x1="${px.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${px.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
          g.push(`<line x1="${(px - 4).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(px + 4).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
          g.push(`<line x1="${(px - 4).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(px + 4).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${(lw * 0.75).toFixed(2)}"/>`)
        }
      })
    }

    if (showPoints) {
      s.points.x.forEach((xv, j) => {
        const px = sx(xv), py = sy(s.points.y[j])
        if (Number.isFinite(px) && Number.isFinite(py)) g.push(markerSvg(marker, px, py, r, color))
      })
    }
  })

  // Significance brackets
  for (const b of result.brackets) {
    const bx1 = sx(b.x1), bx2 = sx(b.x2), by = sy(b.y), by0 = sy(b.y - b.tick)
    g.push(`<path d="M${bx1.toFixed(1)},${by0.toFixed(1)} V${by.toFixed(1)} H${bx2.toFixed(1)} V${by0.toFixed(1)}" fill="none" stroke="#000" stroke-width="1.3"/>`)
    g.push(`<text x="${((bx1 + bx2) / 2).toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle" font-size="${b.label === 'ns' ? Math.max(8, tickFs - 1) : fs + 1}" font-weight="700">${esc(b.label)}</text>`)
  }

  // Axes
  g.push(`<line x1="${mL}" y1="${mT + pH}" x2="${mL + pW}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  g.push(`<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  result.ticks.x.forEach((tx, idx) => {
    const px = sx(tx)
    g.push(`<line x1="${px.toFixed(1)}" y1="${mT + pH}" x2="${px.toFixed(1)}" y2="${mT + pH + 6}" stroke="#000" stroke-width="2"/>`)
    const lbl = esc(result.ticks.labels[idx] ?? '')
    if (rot) {
      g.push(`<text x="${px.toFixed(1)}" y="${(mT + pH + 6 + tickFs).toFixed(1)}" text-anchor="end" font-size="${tickFs}" font-weight="700" transform="rotate(-${rot} ${px.toFixed(1)} ${(mT + pH + 6 + tickFs).toFixed(1)})">${lbl}</text>`)
    } else {
      g.push(`<text x="${px.toFixed(1)}" y="${(mT + pH + 8 + tickFs).toFixed(1)}" text-anchor="middle" font-size="${tickFs}" font-weight="700">${lbl}</text>`)
    }
  })
  const yTicks = yLog ? logTicks(yLo, yHi) : niceTicks(yLo, yHi, 5)
  for (const tv of yTicks) {
    const py = sy(tv)
    if (py < mT - 1 || py > mT + pH + 1) continue
    g.push(`<line x1="${mL - 6}" y1="${py.toFixed(1)}" x2="${mL}" y2="${py.toFixed(1)}" stroke="#000" stroke-width="2"/>`)
    g.push(`<text x="${mL - 10}" y="${(py + tickFs * 0.36).toFixed(1)}" text-anchor="end" font-size="${tickFs}" font-weight="700">${esc(fmtTick(tv, yLog))}</text>`)
  }

  if (style.x_label) g.push(`<text x="${mL + pW / 2}" y="${H - 10}" text-anchor="middle" font-size="${axisFs}" font-weight="700">${esc(style.x_label)}</text>`)
  if (style.y_label) g.push(`<text x="${Math.max(14, axisFs + 5)}" y="${mT + pH / 2}" text-anchor="middle" font-size="${axisFs}" font-weight="700" transform="rotate(-90 ${Math.max(14, axisFs + 5)} ${mT + pH / 2})">${esc(style.y_label)}</text>`)
  if (style.title) g.push(`<text x="${mL + pW / 2}" y="${Math.round(titleFs + 6)}" text-anchor="middle" font-size="${titleFs}" font-weight="700">${esc(style.title)}</text>`)

  const showLegend = style.legend === null || style.legend === undefined ? grouped : style.legend
  if (showLegend) {
    const rowStep = Math.round(tickFs * 1.55)
    result.series.forEach((s, i) => {
      const color = perSeries[i]?.color || PALETTE[i % PALETTE.length]
      const lx = mL + 14, ly = mT + tickFs + 4 + i * rowStep
      g.push(`<rect x="${lx - 5}" y="${ly - tickFs * 0.78}" width="10" height="10" fill="${showPoints ? 'white' : color}" stroke="${color}" stroke-width="1.5"/>`)
      g.push(`<text x="${lx + 10}" y="${ly}" font-size="${tickFs}" font-weight="700">${esc(s.name)}</text>`)
    })
  }
  return g.join('\n')
}

function wrapSvg(body: string, width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${body}
</svg>`
}

export function renderXYToSvg(result: AnalysisResult, style: Partial<Style>): { svg: string; width: number; height: number } {
  const W = style.plot_width && style.plot_width > 0 ? Math.round(style.plot_width) : 480
  const H = style.plot_height && style.plot_height > 0 ? Math.round(style.plot_height) : 380
  return { svg: wrapSvg(drawXYPanel(result, style, W, H), W, H), width: W, height: H }
}

export function renderGroupsToSvg(result: GroupResult, style: Partial<Style>): { svg: string; width: number; height: number } {
  const W = style.plot_width && style.plot_width > 0 ? Math.round(style.plot_width) : 480
  const H = style.plot_height && style.plot_height > 0 ? Math.round(style.plot_height) : 380
  return { svg: wrapSvg(drawGroupsPanel(result, style, W, H), W, H), width: W, height: H }
}

export function renderLayoutToSvg(
  panels: ({ kind: 'xy'; result: AnalysisResult; style: Partial<Style>; label?: string | null }
    | { kind: 'groups'; result: GroupResult; style: Partial<Style>; label?: string | null })[],
  layout: LayoutConfig,
): { svg: string; width: number; height: number } {
  const n = panels.length
  const cols = Math.max(1, Math.min(layout.cols || 2, n))
  const rows = Math.ceil(n / cols)
  const pW = Math.round((layout.panel_width || 4.5) * 100)
  const pH = Math.round((layout.panel_height || 3.6) * 100)
  const topPad = layout.title ? 44 : 12
  const W = cols * pW + 24
  const H = rows * pH + topPad + 16
  const parts: string[] = []
  if (layout.title) {
    parts.push(`<text x="${W / 2}" y="28" text-anchor="middle" font-size="18" font-weight="700">${esc(layout.title)}</text>`)
  }
  panels.forEach((p, idx) => {
    const col = idx % cols, row = Math.floor(idx / cols)
    const ox = 12 + col * pW, oy = topPad + row * pH
    const inner = p.kind === 'groups' ? drawGroupsPanel(p.result, p.style, pW, pH) : drawXYPanel(p.result, p.style, pW, pH)
    parts.push(`<g transform="translate(${ox},${oy})">`)
    parts.push(inner)
    if (p.label) {
      parts.push(`<text x="16" y="24" font-size="18" font-weight="700">${esc(p.label)}</text>`)
    }
    parts.push('</g>')
  })
  return { svg: wrapSvg(parts.join('\n'), W, H), width: W, height: H }
}

/** Convert SVG string to PNG (300 dpi), SVG, or vector PDF Blob directly in the browser. */
export async function exportSvgAs(svg: string, width: number, height: number, format: ExportFormat, dpi = 300): Promise<Blob> {
  if (format === 'svg') return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })

  if (format === 'png') {
    const scale = Math.max(1, dpi / 96)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(new Error('Failed to rasterize SVG'))
        el.src = url
      })
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'),
      )
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  // Vector PDF via jsPDF + svg2pdf.js (dynamically loaded only when user clicks PDF)
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  const parser = new DOMParser()
  const svgEl = parser.parseFromString(svg, 'image/svg+xml').documentElement
  const ptW = (width * 72) / 96
  const ptH = (height * 72) / 96
  const pdf = new jsPDF({ orientation: ptW >= ptH ? 'l' : 'p', unit: 'pt', format: [ptW, ptH] })
  await svg2pdf(svgEl, pdf, { x: 0, y: 0, width: ptW, height: ptH })
  return pdf.output('blob')
}

/** Strip outer opaque white background rectangle from an SVG so it renders transparently. */
export function stripSvgBackground(svg: string): string {
  return svg.replace(
    /<rect\s+width="100%"\s+height="100%"\s+fill="(?:white|#fff|#ffffff)"\s*\/>/i,
    '',
  )
}

/** Rasterize an SVG string to a 300 DPI transparent-background PNG Blob. */
export async function svgToTransparentPngBlob(
  svg: string,
  width: number,
  height: number,
  dpi = 300,
): Promise<Blob> {
  const transparentSvg = stripSvgBackground(svg)
  const scale = Math.max(1, dpi / 96)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const url = URL.createObjectURL(new Blob([transparentSvg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Failed to rasterize SVG'))
      el.src = url
    })
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Transparent PNG export failed'))), 'image/png'),
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Write a PNG Blob directly to the system clipboard. */
export async function copyPngBlobToClipboard(blob: Blob): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new Error('Clipboard image copy is not supported in this browser (HTTPS required).')
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

/** Render an SVG string with a transparent background and copy the PNG to the clipboard. */
export async function copySvgToClipboard(svg: string, width?: number, height?: number, dpi = 300): Promise<void> {
  let w = width
  let h = height
  if (!w || !h) {
    const mw = svg.match(/\bwidth="([\d.]+)"/)
    const mh = svg.match(/\bheight="([\d.]+)"/)
    w = mw ? Number(mw[1]) : 640
    h = mh ? Number(mh[1]) : 460
  }
  const blob = await svgToTransparentPngBlob(svg, w, h, dpi)
  await copyPngBlobToClipboard(blob)
}
