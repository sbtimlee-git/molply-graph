// Pure TypeScript Drug Combination Synergy Engine:
// Raw absorbance/luminescence -> Blank subtraction -> % Viability / % Inhibition -> Bliss / HSA / Loewe / ZIP synergy scores.
import { fitModel } from './fitting'
import { cleanNum } from './math'
import { MODELS } from './models'

export type BlankMode = 'row' | 'mean' | 'fixed' | 'none'
export type SynergyInputMode = 'raw_viability' | 'viability_pct' | 'inhibition_pct'
export type SynergyMethod = 'bliss' | 'hsa' | 'loewe' | 'zip'

export interface SynergyState {
  title: string
  drugRow: string
  rowUnit: string
  drugCol: string
  colUnit: string
  rowDoses: string[]
  colDoses: string[]
  raw: string[][]        // rows x cols
  blanks: string[]       // length = rows
  blankMode: BlankMode
  fixedBlank: string
  inputMode: SynergyInputMode
  method: SynergyMethod
}

export interface SynergyResult {
  rowDoses: number[]
  colDoses: number[]
  blankSubtracted: (number | null)[][]
  viabilityPct: (number | null)[][]
  inhibitionPct: (number | null)[][]
  synergy: (number | null)[][]
  meanScore: number | null
  maxScore: { value: number; rowDose: number; colDose: number } | null
  minScore: { value: number; rowDose: number; colDose: number } | null
  interpretation: string
  ic50Row: number | null
  ic50Col: number | null
  error?: string
}

function num(s: string | undefined): number | null {
  if (s === undefined) return null
  const t = s.trim()
  if (!t) return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

/** Fit 4PL inhibition curve (dose > 0 -> inhibition in [0, 100]) for Loewe/ZIP & IC50. */
function fitSingleAgent(doses: number[], inhib: (number | null)[]): {
  bottom: number; top: number; ec50: number; hill: number; ok: boolean
} {
  const xs: number[] = [], ys: number[] = []
  for (let i = 0; i < doses.length; i++) {
    const d = doses[i], y = inhib[i]
    if (d > 0 && y !== null && Number.isFinite(y)) { xs.push(Math.log10(d)); ys.push(y) }
  }
  if (xs.length >= 4) {
    try {
      const minX = Math.min(...xs), maxX = Math.max(...xs)
      const bounded4PL = {
        ...MODELS['4pl'],
        bounds: [[0, 80, minX - 2, 0.2], [20, 110, maxX + 2, 8]] as [number[], number[]],
      }
      const fit = fitModel(bounded4PL, xs, ys)
      const p: Record<string, number> = {}
      fit.params.forEach((q) => { p[q.name] = q.value ?? 0 })
      const ec50 = Math.pow(10, p.LogEC50)
      if (Number.isFinite(ec50) && ec50 > 0) {
        return { bottom: p.Bottom, top: p.Top, ec50, hill: p.HillSlope, ok: true }
      }
    } catch { /* fallback below */ }
  }
  // Simple interpolation fallback for IC50
  for (let i = 0; i + 1 < xs.length; i++) {
    if ((ys[i] - 50) * (ys[i + 1] - 50) <= 0 && ys[i + 1] !== ys[i]) {
      const t = (50 - ys[i]) / (ys[i + 1] - ys[i])
      const lx = xs[i] + t * (xs[i + 1] - xs[i])
      return { bottom: 0, top: 100, ec50: Math.pow(10, lx), hill: 1, ok: false }
    }
  }
  return { bottom: 0, top: 100, ec50: NaN, hill: 1, ok: false }
}

/** Given 4PL curve (bottom, top, ec50, hill), invert to find dose producing inhibition y. */
function invert4PL(y: number, c: { bottom: number; top: number; ec50: number; hill: number }): number {
  const lo = Math.min(c.bottom, c.top), hi = Math.max(c.bottom, c.top)
  if (y <= lo + 1e-6) return 0
  if (y >= hi - 1e-6) return Infinity
  const ratio = (c.top - y) / (y - c.bottom)
  if (!(ratio > 0)) return Infinity
  const h = Math.abs(c.hill) > 1e-4 ? c.hill : 1
  return c.ec50 * Math.pow(ratio, -1 / h)
}

function eval4PL(dose: number, c: { bottom: number; top: number; ec50: number; hill: number }): number {
  if (dose <= 0) return c.bottom
  return c.bottom + (c.top - c.bottom) / (1 + Math.pow(c.ec50 / dose, c.hill))
}

export function computeSynergy(st: SynergyState): SynergyResult {
  const R = st.rowDoses.length
  const C = st.colDoses.length
  const rowDoses = st.rowDoses.map((s) => num(s) ?? 0)
  const colDoses = st.colDoses.map((s) => num(s) ?? 0)
  const raw: (number | null)[][] = Array.from({ length: R }, (_, r) =>
    Array.from({ length: C }, (_, c) => num(st.raw[r]?.[c])),
  )
  const blankVals = st.blanks.map(num)
  const validBlanks = blankVals.filter((v): v is number => v !== null)
  const meanBlank = validBlanks.length ? validBlanks.reduce((a, b) => a + b, 0) / validBlanks.length : 0
  const fixedBlank = num(st.fixedBlank) ?? 0

  // Step 1: Blank subtraction
  const blankSubtracted: (number | null)[][] = raw.map((row, r) => {
    const b = st.blankMode === 'row' ? (blankVals[r] ?? meanBlank)
      : st.blankMode === 'mean' ? meanBlank
        : st.blankMode === 'fixed' ? fixedBlank
          : 0
    return row.map((v) => (v === null ? null : v - b))
  })

  // Step 2: % Viability & % Inhibition
  const r0 = rowDoses.findIndex((d) => d === 0)
  const c0 = colDoses.findIndex((d) => d === 0)
  const ctrlR = r0 >= 0 ? r0 : 0
  const ctrlC = c0 >= 0 ? c0 : 0
  const ctrlVal = blankSubtracted[ctrlR]?.[ctrlC] ?? null

  const viabilityPct: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  const inhibitionPct: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))

  if (st.inputMode === 'raw_viability') {
    if (ctrlVal === null || ctrlVal === 0) {
      return {
        rowDoses, colDoses, blankSubtracted, viabilityPct, inhibitionPct,
        synergy: Array.from({ length: R }, () => new Array(C).fill(null)),
        meanScore: null, maxScore: null, minScore: null, interpretation: '—',
        ic50Row: null, ic50Col: null,
        error: 'Control well (0, 0) must be a non-zero number after blank subtraction.',
      }
    }
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        const v = blankSubtracted[r][c]
        if (v === null) continue
        const viab = (v / ctrlVal) * 100
        viabilityPct[r][c] = cleanNum(viab)
        inhibitionPct[r][c] = cleanNum(100 - viab)
      }
    }
  } else if (st.inputMode === 'viability_pct') {
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        const v = blankSubtracted[r][c]
        if (v === null) continue
        viabilityPct[r][c] = cleanNum(v)
        inhibitionPct[r][c] = cleanNum(100 - v)
      }
    }
  } else {
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        const v = blankSubtracted[r][c]
        if (v === null) continue
        inhibitionPct[r][c] = cleanNum(v)
        viabilityPct[r][c] = cleanNum(100 - v)
      }
    }
  }

  // Fit single-agent curves (row = Drug A at col 0, col = Drug B at row 0)
  const inhibRow = Array.from({ length: R }, (_, r) => inhibitionPct[r][ctrlC])
  const inhibCol = Array.from({ length: C }, (_, c) => inhibitionPct[ctrlR][c])
  const fitA = fitSingleAgent(rowDoses, inhibRow)
  const fitB = fitSingleAgent(colDoses, inhibCol)

  // Step 3: Synergy matrix
  const synergy: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  const comboScores: number[] = []
  let maxScore: SynergyResult['maxScore'] = null
  let minScore: SynergyResult['minScore'] = null

  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const iObs = inhibitionPct[r][c]
      if (iObs === null) continue
      const isEdge = rowDoses[r] === 0 || colDoses[c] === 0
      if (isEdge) {
        synergy[r][c] = 0
        continue
      }
      const iA = inhibRow[r]
      const iB = inhibCol[c]
      if (iA === null || iB === null) continue

      let expected = 0
      if (st.method === 'bliss') {
        // I_Bliss = I_A + I_B - (I_A * I_B) / 100  (equivalently E_viab = V_A * V_B / 100, S = E_viab - V_obs)
        expected = iA + iB - (iA * iB) / 100
      } else if (st.method === 'hsa') {
        expected = Math.max(iA, iB)
      } else if (st.method === 'loewe') {
        if (fitA.ok && fitB.ok) {
          // Solve cA / C_A(y) + cB / C_B(y) = 1 via bisection on y in [lo, hi]
          const yLo = Math.max(0, Math.min(fitA.bottom, fitB.bottom))
          const yHi = Math.min(100, Math.max(fitA.top, fitB.top))
          let lo = yLo, hi = yHi
          for (let it = 0; it < 40; it++) {
            const mid = 0.5 * (lo + hi)
            const cA = invert4PL(mid, fitA)
            const cB = invert4PL(mid, fitB)
            const ci = (cA > 0 ? rowDoses[r] / cA : Infinity) + (cB > 0 ? colDoses[c] / cB : Infinity)
            if (ci > 1) lo = mid
            else hi = mid
          }
          expected = 0.5 * (lo + hi)
        } else {
          expected = Math.max(iA, iB)
        }
      } else {
        // ZIP: expected = fitted Bliss using smooth 4PL single-agent responses
        const fA = fitA.ok ? eval4PL(rowDoses[r], fitA) : iA
        const fB = fitB.ok ? eval4PL(colDoses[c], fitB) : iB
        expected = fA + fB - (fA * fB) / 100
      }

      const score = iObs - expected
      synergy[r][c] = cleanNum(score)
      if (Number.isFinite(score)) {
        comboScores.push(score)
        if (!maxScore || score > maxScore.value) maxScore = { value: score, rowDose: rowDoses[r], colDose: colDoses[c] }
        if (!minScore || score < minScore.value) minScore = { value: score, rowDose: rowDoses[r], colDose: colDoses[c] }
      }
    }
  }

  const meanScore = comboScores.length ? comboScores.reduce((a, b) => a + b, 0) / comboScores.length : null
  const interpretation = meanScore === null ? '—'
    : meanScore > 10 ? 'Synergistic (> +10)'
      : meanScore < -10 ? 'Antagonistic (< −10)'
        : 'Additive (−10 to +10)'

  return {
    rowDoses,
    colDoses,
    blankSubtracted,
    viabilityPct,
    inhibitionPct,
    synergy,
    meanScore: meanScore === null ? null : cleanNum(meanScore),
    maxScore,
    minScore,
    interpretation,
    ic50Row: cleanNum(fitA.ec50),
    ic50Col: cleanNum(fitB.ec50),
  }
}

/** Exact dataset from the user's screenshots: PKC412 × CBS201133 with per-row blank column. */
export function sampleSynergyState(): SynergyState {
  return {
    title: 'PKC412 × CBS201133 (Bliss Synergy)',
    drugRow: 'PKC412',
    rowUnit: 'nM',
    drugCol: 'CBS201133',
    colUnit: 'nM',
    rowDoses: ['0', '0.3125', '0.625', '1.25', '2.5', '5', '10'],
    colDoses: ['0', '12.5', '25', '50', '100', '200', '400'],
    raw: [
      ['0.7447', '0.7263', '0.6895', '0.5603', '0.5667', '0.429', '0.2481'],
      ['0.6505', '0.6602', '0.6393', '0.5991', '0.5251', '0.3831', '0.2304'],
      ['0.6088', '0.6036', '0.6303', '0.5135', '0.4113', '0.3141', '0.2061'],
      ['0.5069', '0.5035', '0.5206', '0.4527', '0.3475', '0.2789', '0.185'],
      ['0.4516', '0.4643', '0.4647', '0.3774', '0.2858', '0.2409', '0.168'],
      ['0.2819', '0.2774', '0.269', '0.2484', '0.2148', '0.1736', '0.1405'],
      ['0.1676', '0.1747', '0.1734', '0.1432', '0.1439', '0.1231', '0.1214'],
    ],
    blanks: ['0.086', '0.0871', '0.0872', '0.0879', '0.0881', '0.0879', '0.0886'],
    blankMode: 'row',
    fixedBlank: '0',
    inputMode: 'raw_viability',
    method: 'bliss',
  }
}

/** Pure TS vector SVG renderer for the 2D annotated Synergy Heatmap (for instant 300 dpi PNG/SVG/PDF export). */
export function renderSynergyToSvg(st: SynergyState, res: SynergyResult): { svg: string; width: number; height: number } {
  const R = res.rowDoses.length
  const C = res.colDoses.length
  const cell = 52
  const mL = 86, mR = 92, mT = 46, mB = 64
  const pW = C * cell, pH = R * cell
  const W = mL + pW + mR, H = mT + pH + mB

  const flat = res.synergy.flat().filter((v): v is number => v !== null)
  const vMin = flat.length ? Math.min(-10, ...flat) : -15
  const vMax = flat.length ? Math.max(10, ...flat) : 15
  const absMax = Math.max(Math.abs(vMin), Math.abs(vMax), 10)

  // Diverging RdBu_r colormap centered at 0: blue (-absMax) -> #f7f7f7 (0) -> dark red (+absMax)
  const colorFor = (v: number | null): string => {
    if (v === null) return '#eeeeee'
    const t = Math.max(-1, Math.min(1, v / absMax))
    const lerp = (a: number, b: number, f: number) => Math.round(a + (b - a) * f)
    if (t < 0) {
      const f = -t
      return `rgb(${lerp(247, 8, f)},${lerp(247, 48, f)},${lerp(247, 107, f)})`
    }
    return `rgb(${lerp(247, 103, t)},${lerp(247, 0, t)},${lerp(247, 31, t)})`
  }

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const parts: string[] = []

  if (st.title) {
    parts.push(`<text x="${mL + pW / 2}" y="26" text-anchor="middle" font-size="15" font-weight="700">${esc(st.title)}</text>`)
  }

  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const v = res.synergy[r][c]
      const x = mL + c * cell, y = mT + r * cell
      const bg = colorFor(v)
      const dark = v !== null && Math.abs(v / absMax) > 0.55
      parts.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${bg}"/>`)
      if (v !== null) {
        parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${dark ? '#ffffff' : '#1e293b'}">${v.toFixed(1)}</text>`)
      }
    }
  }

  // Row ticks & label
  for (let r = 0; r < R; r++) {
    const y = mT + r * cell + cell / 2
    parts.push(`<line x1="${mL - 5}" y1="${y}" x2="${mL}" y2="${y}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${mL - 9}" y="${y + 4}" text-anchor="end" font-size="11" font-weight="600">${esc(String(res.rowDoses[r]))}</text>`)
  }
  parts.push(`<text x="20" y="${mT + pH / 2}" text-anchor="middle" font-size="12.5" font-weight="700" transform="rotate(-90 20 ${mT + pH / 2})">${esc(st.drugRow)}${st.rowUnit ? ` (${esc(st.rowUnit)})` : ''}</text>`)

  // Col ticks & label
  for (let c = 0; c < C; c++) {
    const x = mL + c * cell + cell / 2
    parts.push(`<line x1="${x}" y1="${mT + pH}" x2="${x}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${x}" y="${mT + pH + 19}" text-anchor="middle" font-size="11" font-weight="600">${esc(String(res.colDoses[c]))}</text>`)
  }
  parts.push(`<text x="${mL + pW / 2}" y="${H - 14}" text-anchor="middle" font-size="12.5" font-weight="700">${esc(st.drugCol)}${st.colUnit ? ` (${esc(st.colUnit)})` : ''}</text>`)

  // Colorbar
  const cbX = mL + pW + 18, cbW = 16
  parts.push(`<defs><linearGradient id="synGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="rgb(103,0,31)"/>
    <stop offset="50%" stop-color="rgb(247,247,247)"/>
    <stop offset="100%" stop-color="rgb(8,48,107)"/>
  </linearGradient></defs>`)
  parts.push(`<rect x="${cbX}" y="${mT}" width="${cbW}" height="${pH}" fill="url(#synGrad)" stroke="#cbd5e1" stroke-width="0.8"/>`)
  for (const [frac, val] of [[0, absMax], [0.25, absMax / 2], [0.5, 0], [0.75, -absMax / 2], [1, -absMax]] as [number, number][]) {
    const ty = mT + frac * pH
    parts.push(`<line x1="${cbX + cbW}" y1="${ty}" x2="${cbX + cbW + 4}" y2="${ty}" stroke="#000" stroke-width="1.2"/>`)
    parts.push(`<text x="${cbX + cbW + 7}" y="${ty + 4}" font-size="10.5" font-weight="600">${val.toFixed(0)}</text>`)
  }
  parts.push(`<text x="${W - 14}" y="${mT + pH / 2}" text-anchor="middle" font-size="11.5" font-weight="700" transform="rotate(-90 ${W - 14} ${mT + pH / 2})">Synergy Score (%)</text>`)

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${parts.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}
