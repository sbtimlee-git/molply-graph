// Pure TypeScript Drug Combination Synergy Engine:
// Supports single or multiple replicate plates -> per-plate blank subtraction & % viability normalization
// -> per-plate & averaged (Mean ± SD) Bliss / HSA / Loewe / ZIP synergy scores + CSV/XLSX import.
import { fitModel } from './fitting'
import { cleanNum } from './math'
import { MODELS } from './models'

export type BlankMode = 'row' | 'mean' | 'fixed' | 'none'
export type SynergyInputMode = 'raw_viability' | 'viability_pct' | 'inhibition_pct'
export type SynergyMethod = 'bliss' | 'hsa' | 'loewe' | 'zip'

export interface SynergyPlate {
  name: string
  raw: string[][]        // rows x cols
  blanks: string[]       // length = rows
  excluded?: string[]    // optional "r:c" keys excluded as outliers
}

export interface SynergyState {
  title: string
  drugRow: string
  rowUnit: string
  drugCol: string
  colUnit: string
  rowDoses: string[]
  colDoses: string[]
  plates: SynergyPlate[]
  activePlate: number
  blankMode: BlankMode
  fixedBlank: string
  inputMode: SynergyInputMode
  method: SynergyMethod
  isSample?: boolean
}

export interface PlateComputed {
  name: string
  blankSubtracted: (number | null)[][]
  viabilityPct: (number | null)[][]
  inhibitionPct: (number | null)[][]
  synergy: (number | null)[][]
  error?: string
}

export interface SynergyResult {
  rowDoses: number[]
  colDoses: number[]
  nReplicates: number
  perPlate: PlateComputed[]
  // Active plate (or mean across replicates when > 1 plate)
  blankSubtracted: (number | null)[][]
  viabilityPct: (number | null)[][]
  viabilitySd: (number | null)[][]
  inhibitionPct: (number | null)[][]
  synergy: (number | null)[][]
  synergySd: (number | null)[][]
  meanScore: number | null
  meanScoreSd: number | null
  maxScore: { value: number; sd: number | null; rowDose: number; colDose: number } | null
  minScore: { value: number; sd: number | null; rowDose: number; colDose: number } | null
  interpretation: string
  ic50Row: number | null
  ic50Col: number | null
  error?: string
}

function num(s: string | undefined): number | null {
  if (s === undefined) return null
  const t = String(s).trim()
  if (!t) return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

/** Fit bounded 4PL inhibition curve (dose > 0 -> inhibition in [0, 100]) for Loewe/ZIP & IC50. */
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
  for (let i = 0; i + 1 < xs.length; i++) {
    if ((ys[i] - 50) * (ys[i + 1] - 50) <= 0 && ys[i + 1] !== ys[i]) {
      const t = (50 - ys[i]) / (ys[i + 1] - ys[i])
      const lx = xs[i] + t * (xs[i + 1] - xs[i])
      return { bottom: 0, top: 100, ec50: Math.pow(10, lx), hill: 1, ok: false }
    }
  }
  return { bottom: 0, top: 100, ec50: NaN, hill: 1, ok: false }
}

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

function computeOnePlate(
  plate: SynergyPlate,
  rowDoses: number[],
  colDoses: number[],
  blankMode: BlankMode,
  fixedBlankStr: string,
  inputMode: SynergyInputMode,
  method: SynergyMethod,
): PlateComputed {
  const R = rowDoses.length, C = colDoses.length
  const ex = new Set(plate.excluded ?? [])
  const raw: (number | null)[][] = Array.from({ length: R }, (_, r) =>
    Array.from({ length: C }, (_, c) => (ex.has(`${r}:${c}`) ? null : num(plate.raw[r]?.[c]))),
  )
  const blankVals = plate.blanks.map(num)
  const validBlanks = blankVals.filter((v): v is number => v !== null)
  const meanBlank = validBlanks.length ? validBlanks.reduce((a, b) => a + b, 0) / validBlanks.length : 0
  const fixedBlank = num(fixedBlankStr) ?? 0

  const blankSubtracted: (number | null)[][] = raw.map((row, r) => {
    const b = blankMode === 'row' ? (blankVals[r] ?? meanBlank)
      : blankMode === 'mean' ? meanBlank
        : blankMode === 'fixed' ? fixedBlank
          : 0
    return row.map((v) => (v === null ? null : v - b))
  })

  const r0 = rowDoses.findIndex((d) => d === 0)
  const c0 = colDoses.findIndex((d) => d === 0)
  const ctrlR = r0 >= 0 ? r0 : 0
  const ctrlC = c0 >= 0 ? c0 : 0
  const ctrlVal = blankSubtracted[ctrlR]?.[ctrlC] ?? null

  const viabilityPct: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  const inhibitionPct: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  const emptySyn: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))

  if (inputMode === 'raw_viability') {
    if (ctrlVal === null || ctrlVal === 0) {
      return {
        name: plate.name, blankSubtracted, viabilityPct, inhibitionPct, synergy: emptySyn,
        error: `${plate.name}: Control well (0, 0) must be non-zero after blank subtraction.`,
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
  } else if (inputMode === 'viability_pct') {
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

  const inhibRow = Array.from({ length: R }, (_, r) => inhibitionPct[r][ctrlC])
  const inhibCol = Array.from({ length: C }, (_, c) => inhibitionPct[ctrlR][c])
  const fitA = method === 'loewe' || method === 'zip' ? fitSingleAgent(rowDoses, inhibRow) : null
  const fitB = method === 'loewe' || method === 'zip' ? fitSingleAgent(colDoses, inhibCol) : null

  const synergy: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const iObs = inhibitionPct[r][c]
      if (iObs === null) continue
      if (rowDoses[r] === 0 || colDoses[c] === 0) { synergy[r][c] = 0; continue }
      const iA = inhibRow[r], iB = inhibCol[c]
      if (iA === null || iB === null) continue

      let expected = 0
      if (method === 'bliss') {
        expected = iA + iB - (iA * iB) / 100
      } else if (method === 'hsa') {
        expected = Math.max(iA, iB)
      } else if (method === 'loewe') {
        if (fitA?.ok && fitB?.ok) {
          let lo = Math.max(0, Math.min(fitA.bottom, fitB.bottom))
          let hi = Math.min(100, Math.max(fitA.top, fitB.top))
          for (let it = 0; it < 40; it++) {
            const mid = 0.5 * (lo + hi)
            const cA = invert4PL(mid, fitA), cB = invert4PL(mid, fitB)
            const ci = (cA > 0 ? rowDoses[r] / cA : Infinity) + (cB > 0 ? colDoses[c] / cB : Infinity)
            if (ci > 1) lo = mid; else hi = mid
          }
          expected = 0.5 * (lo + hi)
        } else {
          expected = Math.max(iA, iB)
        }
      } else {
        const fA = fitA?.ok ? eval4PL(rowDoses[r], fitA) : iA
        const fB = fitB?.ok ? eval4PL(colDoses[c], fitB) : iB
        expected = fA + fB - (fA * fB) / 100
      }
      synergy[r][c] = cleanNum(iObs - expected)
    }
  }
  return { name: plate.name, blankSubtracted, viabilityPct, inhibitionPct, synergy }
}

function meanSdMatrices(mats: (number | null)[][][], R: number, C: number) {
  const meanM: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  const sdM: (number | null)[][] = Array.from({ length: R }, () => new Array(C).fill(null))
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const vals = mats.map((m) => m[r]?.[c]).filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
      if (!vals.length) continue
      const m = vals.reduce((a, b) => a + b, 0) / vals.length
      meanM[r][c] = cleanNum(m)
      if (vals.length > 1) {
        const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (vals.length - 1))
        sdM[r][c] = cleanNum(sd)
      }
    }
  }
  return { meanM, sdM }
}

export function computeSynergy(st: SynergyState): SynergyResult {
  const R = st.rowDoses.length
  const C = st.colDoses.length
  const rowDoses = st.rowDoses.map((s) => num(s) ?? 0)
  const colDoses = st.colDoses.map((s) => num(s) ?? 0)
  const plates = st.plates.length ? st.plates : [{ name: 'Rep 1', raw: [], blanks: [] }]

  const perPlate = plates.map((pl) =>
    computeOnePlate(pl, rowDoses, colDoses, st.blankMode, st.fixedBlank, st.inputMode, st.method),
  )
  const validPlates = perPlate.filter((p) => !p.error)
  const firstErr = perPlate.find((p) => p.error)?.error

  const activeIdx = Math.min(Math.max(0, st.activePlate), perPlate.length - 1)
  const blankSubtracted = perPlate[activeIdx].blankSubtracted

  const src = validPlates.length ? validPlates : perPlate
  const { meanM: viabilityPct, sdM: viabilitySd } = meanSdMatrices(src.map((p) => p.viabilityPct), R, C)
  const { meanM: inhibitionPct } = meanSdMatrices(src.map((p) => p.inhibitionPct), R, C)
  const { meanM: synergy, sdM: synergySd } = meanSdMatrices(src.map((p) => p.synergy), R, C)

  const r0 = rowDoses.findIndex((d) => d === 0)
  const c0 = colDoses.findIndex((d) => d === 0)
  const ctrlR = r0 >= 0 ? r0 : 0
  const ctrlC = c0 >= 0 ? c0 : 0
  const fitA = fitSingleAgent(rowDoses, Array.from({ length: R }, (_, r) => inhibitionPct[r][ctrlC]))
  const fitB = fitSingleAgent(colDoses, Array.from({ length: C }, (_, c) => inhibitionPct[ctrlR][c]))

  // Per-plate mean synergy scores for Mean ± SD summary
  const plateMeans = validPlates.map((pl) => {
    const vals: number[] = []
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      if (rowDoses[r] !== 0 && colDoses[c] !== 0 && pl.synergy[r][c] !== null) vals.push(pl.synergy[r][c]!)
    }
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN
  }).filter(Number.isFinite)

  const comboScores: number[] = []
  let maxScore: SynergyResult['maxScore'] = null
  let minScore: SynergyResult['minScore'] = null
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      if (rowDoses[r] === 0 || colDoses[c] === 0) continue
      const v = synergy[r][c]
      if (v === null) continue
      comboScores.push(v)
      if (!maxScore || v > maxScore.value) maxScore = { value: v, sd: synergySd[r][c], rowDose: rowDoses[r], colDose: colDoses[c] }
      if (!minScore || v < minScore.value) minScore = { value: v, sd: synergySd[r][c], rowDose: rowDoses[r], colDose: colDoses[c] }
    }
  }

  const meanScore = comboScores.length ? comboScores.reduce((a, b) => a + b, 0) / comboScores.length : null
  const meanScoreSd = plateMeans.length > 1
    ? Math.sqrt(plateMeans.reduce((a, b) => a + (b - (meanScore ?? 0)) ** 2, 0) / (plateMeans.length - 1))
    : null
  const interpretation = meanScore === null ? '—'
    : meanScore > 10 ? 'Synergistic (> +10)'
      : meanScore < -10 ? 'Antagonistic (< −10)'
        : 'Additive (−10 to +10)'

  return {
    rowDoses,
    colDoses,
    nReplicates: validPlates.length || plates.length,
    perPlate,
    blankSubtracted,
    viabilityPct,
    viabilitySd,
    inhibitionPct,
    synergy,
    synergySd,
    meanScore: meanScore === null ? null : cleanNum(meanScore),
    meanScoreSd: meanScoreSd === null ? null : cleanNum(meanScoreSd),
    maxScore,
    minScore,
    interpretation,
    ic50Row: cleanNum(fitA.ec50),
    ic50Col: cleanNum(fitB.ec50),
    error: firstErr,
  }
}

/** Empty initial synergy table (5×5 blank grid; auto-resizes on paste or import). */
export function blankSynergyState(): SynergyState {
  const R = 5, C = 5
  return {
    title: '',
    drugRow: 'Drug A',
    rowUnit: 'nM',
    drugCol: 'Drug B',
    colUnit: 'nM',
    rowDoses: Array<string>(R).fill(''),
    colDoses: Array<string>(C).fill(''),
    plates: [{
      name: 'Rep 1',
      raw: Array.from({ length: R }, () => Array<string>(C).fill('')),
      blanks: Array<string>(R).fill(''),
    }],
    activePlate: 0,
    blankMode: 'row',
    fixedBlank: '0',
    inputMode: 'raw_viability',
    method: 'bliss',
  }
}

/**
 * Synthetic 3-replicate combination assay demo (Drug A × Drug B, 7×7 grid).
 * Generated from realistic 4PL single-agent dose–response curves with a clear
 * positive Bliss synergy hotspot in mid-dose combinations + reproducible biological noise.
 */
export function sampleSynergyTriplicateState(): SynergyState {
  const rowDosesNum = [0, 1, 3, 10, 30, 100, 300]
  const colDosesNum = [0, 2, 6, 20, 60, 200, 600]
  const inhib4PL = (d: number, ic50: number, hill: number) =>
    d <= 0 ? 0 : 94 / (1 + Math.pow(ic50 / d, hill))

  // Build ideal viability (%) matrix with a smooth positive synergy peak around (row 3..4, col 3..4)
  const baseViab: number[][] = rowDosesNum.map((dr, r) =>
    colDosesNum.map((dc, c) => {
      const iA = inhib4PL(dr, 45, 1.2)
      const iB = inhib4PL(dc, 140, 1.1)
      const blissExp = iA + iB - (iA * iB) / 100
      let synBump = 0
      if (r > 0 && c > 0) {
        const dPos = ((r - 3.2) ** 2) / 1.8 + ((c - 3.6) ** 2) / 1.9
        const dNeg = ((r - 1.2) ** 2) / 1.1 + ((c - 1.3) ** 2) / 1.2
        synBump = 28 * Math.exp(-dPos) - 7 * Math.exp(-dNeg)
      }
      return Math.max(4, Math.min(102, 100 - (blissExp + synBump)))
    }),
  )

  let seed = 1337
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed / 2147483647) * 2 - 1 // [-1, 1]
  }

  const makeRep = (name: string): SynergyPlate => {
    const blanks = rowDosesNum.map(() => (0.082 + rand() * 0.003).toFixed(4))
    const ctrlNet = 0.96 + rand() * 0.03
    const raw = baseViab.map((row, r) => {
      const b = Number(blanks[r])
      return row.map((vPct) => {
        const noisyPct = Math.max(2, vPct * (1 + rand() * 0.028))
        return (b + ctrlNet * (noisyPct / 100)).toFixed(4)
      })
    })
    return { name, raw, blanks }
  }

  return {
    title: 'Drug A × Drug B (Mean of 3 Replicates)',
    drugRow: 'Drug A',
    rowUnit: 'nM',
    drugCol: 'Drug B',
    colUnit: 'nM',
    rowDoses: rowDosesNum.map(String),
    colDoses: colDosesNum.map(String),
    plates: [makeRep('Rep 1'), makeRep('Rep 2'), makeRep('Rep 3')],
    activePlate: 0,
    blankMode: 'row',
    fixedBlank: '0',
    inputMode: 'raw_viability',
    method: 'bliss',
    isSample: true,
  }
}

// ------------------------------------------------------------------ CSV / XLSX Synergy Importer
function parseCsvRows(text: string): string[][] {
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

/**
 * Extract (rowDoses, colDoses, raw, blanks) from a 2D sheet array.
 * Handles both clean matrices and Prism/Excel plates with extra title/fold rows & a trailing 'blank' column.
 */
function parseSheetToPlate(aoa: unknown[][], name: string): {
  rowDoses: string[]; colDoses: string[]; plate: SynergyPlate; hasBlank: boolean
} {
  const grid = aoa.map((r) => r.map((c) => String(c ?? '').trim()))
  // Find header row: first row with >= 2 numeric entries (column doses)
  let hdrRow = -1
  let firstDoseCol = -1
  let blankCol = -1
  for (let r = 0; r < Math.min(grid.length, 8); r++) {
    const row = grid[r]
    const numCols: number[] = []
    let bCol = -1
    for (let c = 0; c < row.length; c++) {
      if (/^blank$/i.test(row[c])) bCol = c
      else if (row[c] !== '' && Number.isFinite(Number(row[c]))) numCols.push(c)
    }
    if (numCols.length >= 2) {
      hdrRow = r
      firstDoseCol = numCols[0]
      blankCol = bCol
      break
    }
  }
  if (hdrRow < 0) throw new Error(`Could not detect dose header row in '${name}'`)

  const colIndices: number[] = []
  const colDoses: string[] = []
  for (let c = firstDoseCol; c < grid[hdrRow].length; c++) {
    if (c === blankCol) continue
    const v = grid[hdrRow][c]
    if (v !== '' && Number.isFinite(Number(v))) { colIndices.push(c); colDoses.push(v) }
  }
  const doseLabelCol = Math.max(0, firstDoseCol - 1)

  const rowDoses: string[] = []
  const raw: string[][] = []
  const blanks: string[] = []
  for (let r = hdrRow + 1; r < grid.length; r++) {
    const row = grid[r]
    const vals = colIndices.map((c) => row[c] ?? '')
    if (!vals.some((v) => v !== '' && Number.isFinite(Number(v)))) continue
    const rd = row[doseLabelCol] ?? ''
    rowDoses.push(rd !== '' && Number.isFinite(Number(rd)) ? rd : String(rowDoses.length))
    raw.push(vals)
    blanks.push(blankCol >= 0 ? (row[blankCol] ?? '') : '')
  }
  if (rowDoses.length < 2 || colDoses.length < 2) {
    throw new Error(`Need at least a 2×2 dose matrix in '${name}'`)
  }
  return { rowDoses, colDoses, plate: { name, raw, blanks }, hasBlank: blankCol >= 0 }
}

/** Import CSV/TSV (1 plate) or multi-sheet XLSX (each sheet = 1 replicate plate!). */
export async function importSynergyFile(file: File, cur: SynergyState): Promise<SynergyState> {
  if (/\.xls[xm]?$/i.test(file.name)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const parsed = wb.SheetNames.map((sn) => {
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1, defval: '' })
      return parseSheetToPlate(aoa, sn)
    })
    const first = parsed[0]
    const R = first.rowDoses.length, C = first.colDoses.length
    const plates: SynergyPlate[] = parsed.map((p) => ({
      name: p.plate.name,
      raw: Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => p.plate.raw[r]?.[c] ?? '')),
      blanks: Array.from({ length: R }, (_, r) => p.plate.blanks[r] ?? ''),
    }))
    return {
      ...cur,
      isSample: undefined,
      title: file.name.replace(/\.[^.]+$/, ''),
      rowDoses: first.rowDoses,
      colDoses: first.colDoses,
      plates,
      activePlate: 0,
      blankMode: first.hasBlank ? 'row' : cur.blankMode === 'row' ? 'none' : cur.blankMode,
    }
  }
  const rows = parseCsvRows(await file.text())
  const p = parseSheetToPlate(rows, 'Rep 1')
  return {
    ...cur,
    isSample: undefined,
    title: file.name.replace(/\.[^.]+$/, ''),
    rowDoses: p.rowDoses,
    colDoses: p.colDoses,
    plates: [p.plate],
    activePlate: 0,
    blankMode: p.hasBlank ? 'row' : cur.blankMode === 'row' ? 'none' : cur.blankMode,
  }
}

/**
 * Paste a tab/newline-separated block from Excel/Sheets into the active synergy plate at (r0, c0),
 * automatically detecting & resizing the matrix dimensions (including full plates with dose headers + blank col).
 */
export function parsePastedSynergyBlock(
  text: string,
  cur: SynergyState,
  r0: number,
  c0: number,
): SynergyState {
  const block = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((l) => l.split('\t').map((v) => v.trim()))
  if (!block.length) return cur

  const activeIdx = Math.min(Math.max(0, cur.activePlate), Math.max(0, cur.plates.length - 1))
  const curPlate = cur.plates[activeIdx] ?? { name: 'Rep 1', raw: [], blanks: [] }
  const curR = cur.rowDoses.length
  const curC = cur.colDoses.length
  const plateEmpty =
    !!cur.isSample ||
    (curPlate.raw.every((row) => row.every((v) => !v.trim())) &&
      curPlate.blanks.every((v) => !v.trim()))

  const bR = block.length
  const bC = Math.max(...block.map((l) => l.length))

  // Case A: pasting a complete Excel plate (with dose headers + optional 'blank' column) at (0, 0) into an empty/sample plate
  if (plateEmpty && r0 === 0 && c0 === 0 && bR >= 3 && bC >= 3) {
    const firstRow = block[0]
    const hasBlankHdr = firstRow.some((cell) => /^blank$/i.test(cell))
    const cornerNonNum = firstRow[0] === '' || !Number.isFinite(Number(firstRow[0]))
    const restNumericCount = firstRow.slice(1).filter((cell) => cell !== '' && Number.isFinite(Number(cell))).length
    if (hasBlankHdr || (cornerNonNum && restNumericCount >= 2)) {
      try {
        const parsed = parseSheetToPlate(block, cur.isSample ? 'Rep 1' : curPlate.name)
        const R = Math.min(24, parsed.rowDoses.length)
        const C = Math.min(24, parsed.colDoses.length)
        const newPlate: SynergyPlate = {
          name: cur.isSample ? 'Rep 1' : curPlate.name,
          raw: parsed.plate.raw.slice(0, R).map((row) => row.slice(0, C)),
          blanks: parsed.plate.blanks.slice(0, R),
        }
        const plates = cur.isSample
          ? [newPlate]
          : cur.plates.map((pl, idx) =>
              idx === activeIdx
                ? newPlate
                : {
                    ...pl,
                    raw: Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => pl.raw[r]?.[c] ?? '')),
                    blanks: Array.from({ length: R }, (_, r) => pl.blanks[r] ?? ''),
                  },
            )
        return {
          ...cur,
          isSample: undefined,
          title: cur.isSample ? '' : cur.title,
          rowDoses: parsed.rowDoses.slice(0, R),
          colDoses: parsed.colDoses.slice(0, C),
          plates,
          activePlate: cur.isSample ? 0 : activeIdx,
          blankMode: parsed.hasBlank ? 'row' : cur.blankMode,
        }
      } catch {
        // Fall through to raw data block paste
      }
    }
  }

  // Case B: raw data block paste at (r0, c0) — auto-fit if empty/sample at origin, else expand to fit
  const hasColDoses = !cur.isSample && cur.colDoses.some((v) => v.trim() !== '')
  const includeBlankCol =
    cur.blankMode === 'row' &&
    bC >= 2 &&
    ((plateEmpty && r0 === 0 && c0 === 0 && hasColDoses && bC === curC + 1) ||
      (!plateEmpty && c0 + bC === curC + 1))

  let targetR: number
  let targetC: number
  if (plateEmpty && r0 === 0 && c0 === 0) {
    targetR = Math.max(2, Math.min(24, bR))
    targetC = includeBlankCol ? curC : Math.max(2, Math.min(24, bC))
  } else {
    targetR = Math.max(curR, Math.min(24, r0 + bR))
    targetC = includeBlankCol ? curC : Math.max(curC, Math.min(24, c0 + bC))
  }

  const rowDoses = cur.isSample
    ? Array<string>(targetR).fill('')
    : Array.from({ length: targetR }, (_, r) => cur.rowDoses[r] ?? '')
  const colDoses = cur.isSample
    ? Array<string>(targetC).fill('')
    : Array.from({ length: targetC }, (_, c) => cur.colDoses[c] ?? '')
  const basePlates = cur.isSample
    ? [{ name: 'Rep 1', raw: Array.from({ length: targetR }, () => Array<string>(targetC).fill('')), blanks: Array<string>(targetR).fill('') }]
    : cur.plates
  const targetPlateIdx = cur.isSample ? 0 : activeIdx
  const plates: SynergyPlate[] = basePlates.map((pl, idx) => {
    const raw = Array.from({ length: targetR }, (_, r) =>
      Array.from({ length: targetC }, (_, c) => pl.raw[r]?.[c] ?? ''),
    )
    const blanks = Array.from({ length: targetR }, (_, r) => pl.blanks[r] ?? '')
    if (idx === targetPlateIdx) {
      block.forEach((line, dr) => {
        const r = r0 + dr
        if (r >= targetR) return
        line.forEach((cell, dc) => {
          const c = c0 + dc
          if (c < targetC) raw[r][c] = cell
          else if (c === targetC && cur.blankMode === 'row') blanks[r] = cell
        })
      })
    }
    return { ...pl, raw, blanks }
  })

  return {
    ...cur,
    isSample: undefined,
    title: cur.isSample ? '' : cur.title,
    rowDoses,
    colDoses,
    plates,
    activePlate: targetPlateIdx,
  }
}

/** Piecewise-linear RGB colorscale sampler matching Plotly's colorscale interpolation. */
function sampleColorscale(stops: [number, [number, number, number]][], tRaw: number): string {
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

// Exact 5-stop RdBu diverging scale shared with SynergyView.tsx Plotly heatmap/3D surface
const SYN_COLOR_STOPS: [number, [number, number, number]][] = [
  [0, [8, 48, 107]],       // #08306b
  [0.25, [66, 146, 198]],  // #4292c6
  [0.5, [247, 247, 247]],  // #f7f7f7
  [0.75, [239, 101, 72]],  // #ef6548
  [1, [103, 0, 31]],       // #67001f
]

// Exact YlGnBu (reversed: 0% pale yellow -> 100% deep navy) matching Plotly YlGnBu + reversescale: true
const VIAB_COLOR_STOPS: [number, [number, number, number]][] = [
  [0, [255, 255, 217]],    // #ffffd9
  [0.125, [237, 248, 177]],// #edf8b1
  [0.25, [199, 233, 180]], // #c7e9b4
  [0.375, [127, 205, 187]],// #7fcdbb
  [0.5, [65, 182, 196]],   // #41b6c4
  [0.625, [29, 145, 192]], // #1d91c0
  [0.75, [34, 94, 168]],   // #225ea8
  [0.875, [37, 52, 148]],  // #253494
  [1, [8, 29, 88]],        // #081d58
]

export interface SynergySvgLayoutOverride {
  titlePos?: { x: number; y: number } | null
  titleFontSize?: number | null
  cbPos?: { x: number; y: number } | null
  cbLen?: number | null
  cbThickness?: number | null
  cbFontSize?: number | null
}

/** Pure TS vector SVG renderer for the 2D annotated Synergy Heatmap (for instant 300 dpi PNG/SVG/PDF export). */
export function renderSynergyToSvg(
  st: SynergyState,
  res: SynergyResult,
  override?: SynergySvgLayoutOverride,
): { svg: string; width: number; height: number } {
  const R = res.rowDoses.length
  const C = res.colDoses.length
  const showSd = res.nReplicates > 1
  const cell = showSd ? 60 : 52
  const mL = 86, mR = 88, mT = 46, mB = 64
  const pW = C * cell, pH = R * cell
  const W = mL + pW + mR, H = mT + pH + mB

  const flat = res.synergy.flat().filter((v): v is number => v !== null)
  const vMin = flat.length ? Math.min(-10, ...flat) : -15
  const vMax = flat.length ? Math.max(10, ...flat) : 15
  const absMax = Math.max(Math.abs(vMin), Math.abs(vMax), 10)

  const colorFor = (v: number | null): string => {
    if (v === null) return '#eeeeee'
    return sampleColorscale(SYN_COLOR_STOPS, (v / absMax + 1) * 0.5)
  }

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const parts: string[] = []

  const titleText = st.title || `${st.drugRow} × ${st.drugCol}`
  const titleSize = override?.titleFontSize ?? 15
  const tx = override?.titlePos ? Math.max(40, Math.min(W - 40, override.titlePos.x * W)) : mL + pW / 2
  const tyTitle = override?.titlePos ? Math.max(18, Math.min(H - 8, (1 - override.titlePos.y) * H + titleSize * 0.8)) : 26
  parts.push(`<text x="${tx.toFixed(1)}" y="${tyTitle.toFixed(1)}" text-anchor="middle" font-size="${titleSize}" font-weight="700" fill="#0f172a">${esc(titleText)}</text>`)

  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const v = res.synergy[r][c]
      const sd = res.synergySd[r][c]
      const x = mL + c * cell, y = mT + r * cell
      const bg = colorFor(v)
      const dark = v !== null && Math.abs(v / absMax) > 0.55
      const fg = dark ? '#ffffff' : '#1e293b'
      parts.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${bg}"/>`)
      if (v !== null) {
        if (showSd && sd !== null && sd > 0) {
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 - 2}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${fg}">${v.toFixed(1)}</text>`)
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 12}" text-anchor="middle" font-size="9" fill="${fg}" opacity="0.88">±${sd.toFixed(1)}</text>`)
        } else {
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${fg}">${v.toFixed(1)}</text>`)
        }
      }
    }
  }

  for (let r = 0; r < R; r++) {
    const y = mT + r * cell + cell / 2
    parts.push(`<line x1="${mL - 5}" y1="${y}" x2="${mL}" y2="${y}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${mL - 9}" y="${y + 4}" text-anchor="end" font-size="11" font-weight="600" fill="#0f172a">${esc(String(res.rowDoses[r]))}</text>`)
  }
  parts.push(`<text x="20" y="${mT + pH / 2}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a" transform="rotate(-90 20 ${mT + pH / 2})">${esc(st.drugRow)}${st.rowUnit ? ` (${esc(st.rowUnit)})` : ''}</text>`)

  for (let c = 0; c < C; c++) {
    const x = mL + c * cell + cell / 2
    parts.push(`<line x1="${x}" y1="${mT + pH}" x2="${x}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${x}" y="${mT + pH + 19}" text-anchor="middle" font-size="11" font-weight="600" fill="#0f172a">${esc(String(res.colDoses[c]))}</text>`)
  }
  parts.push(`<text x="${mL + pW / 2}" y="${H - 14}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a">${esc(st.drugCol)}${st.colUnit ? ` (${esc(st.colUnit)})` : ''}</text>`)

  const cbW = override?.cbThickness ?? 16
  const cbTickFs = override?.cbFontSize ?? 10.5
  const cbTitleFs = (override?.cbFontSize ?? 10.5) + 1
  const cbH = override?.cbLen ? Math.max(60, Math.min(pH, pH * override.cbLen)) : pH
  const cbX = override?.cbPos ? Math.max(8, Math.min(W - cbW - 48, override.cbPos.x * W)) : mL + pW + 12
  const cbCenterY = override?.cbPos ? Math.max(cbH / 2 + 8, Math.min(H - cbH / 2 - 8, (1 - override.cbPos.y) * H)) : mT + pH / 2
  const cbY = cbCenterY - cbH / 2
  parts.push(`<defs><linearGradient id="synGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#67001f"/>
    <stop offset="25%" stop-color="#ef6548"/>
    <stop offset="50%" stop-color="#f7f7f7"/>
    <stop offset="75%" stop-color="#4292c6"/>
    <stop offset="100%" stop-color="#08306b"/>
  </linearGradient></defs>`)
  parts.push(`<rect x="${cbX.toFixed(1)}" y="${cbY.toFixed(1)}" width="${cbW}" height="${cbH.toFixed(1)}" fill="url(#synGrad)" stroke="#cbd5e1" stroke-width="0.8"/>`)
  for (const [frac, val] of [[0, absMax], [0.25, absMax / 2], [0.5, 0], [0.75, -absMax / 2], [1, -absMax]] as [number, number][]) {
    const ty = cbY + frac * cbH
    parts.push(`<line x1="${(cbX + cbW).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(cbX + cbW + 4).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#000" stroke-width="1.2"/>`)
    parts.push(`<text x="${(cbX + cbW + 7).toFixed(1)}" y="${(ty + cbTickFs * 0.36).toFixed(1)}" font-size="${cbTickFs}" font-weight="600" fill="#0f172a">${val.toFixed(0)}</text>`)
  }
  const cbLabelX = Math.min(W - 12, cbX + cbW + 42)
  parts.push(`<text x="${cbLabelX.toFixed(1)}" y="${cbCenterY.toFixed(1)}" text-anchor="middle" font-size="${cbTitleFs}" font-weight="700" fill="#0f172a" transform="rotate(-90 ${cbLabelX.toFixed(1)} ${cbCenterY.toFixed(1)})">Synergy Score (%)</text>`)

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${parts.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}

/** Pure TS vector SVG renderer for the 2D % Heatmap (exact YlGnBu colorscale matching on-screen view). */
export function renderViabilityToSvg(
  st: SynergyState,
  res: SynergyResult,
  override?: SynergySvgLayoutOverride,
): { svg: string; width: number; height: number } {
  const R = res.rowDoses.length
  const C = res.colDoses.length
  const showSd = res.nReplicates > 1
  const cell = showSd ? 60 : 52
  const mL = 86, mR = 80, mT = 46, mB = 64
  const pW = C * cell, pH = R * cell
  const W = mL + pW + mR, H = mT + pH + mB

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const parts: string[] = []
  const titleText = `${st.title || 'Dose–response'} — %${showSd ? ` (n=${res.nReplicates})` : ''}`
  const titleSize = override?.titleFontSize ?? 15
  const tx = override?.titlePos ? Math.max(40, Math.min(W - 40, override.titlePos.x * W)) : mL + pW / 2
  const tyTitle = override?.titlePos ? Math.max(18, Math.min(H - 8, (1 - override.titlePos.y) * H + titleSize * 0.8)) : 26
  parts.push(`<text x="${tx.toFixed(1)}" y="${tyTitle.toFixed(1)}" text-anchor="middle" font-size="${titleSize}" font-weight="700" fill="#0f172a">${esc(titleText)}</text>`)

  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const v = res.viabilityPct[r][c]
      const sd = res.viabilitySd[r][c]
      const x = mL + c * cell, y = mT + r * cell
      const bg = v === null ? '#eeeeee' : sampleColorscale(VIAB_COLOR_STOPS, v / 100)
      const fg = v !== null && v > 55 ? '#ffffff' : '#0f172a'
      parts.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${bg}"/>`)
      if (v !== null) {
        if (showSd && sd !== null && sd > 0) {
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 - 2}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${fg}">${v.toFixed(1)}</text>`)
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 12}" text-anchor="middle" font-size="9" fill="${fg}" opacity="0.88">±${sd.toFixed(1)}</text>`)
        } else {
          parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${fg}">${v.toFixed(1)}</text>`)
        }
      }
    }
  }

  for (let r = 0; r < R; r++) {
    const y = mT + r * cell + cell / 2
    parts.push(`<line x1="${mL - 5}" y1="${y}" x2="${mL}" y2="${y}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${mL - 9}" y="${y + 4}" text-anchor="end" font-size="11" font-weight="600" fill="#0f172a">${esc(String(res.rowDoses[r]))}</text>`)
  }
  parts.push(`<text x="20" y="${mT + pH / 2}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a" transform="rotate(-90 20 ${mT + pH / 2})">${esc(st.drugRow)}${st.rowUnit ? ` (${esc(st.rowUnit)})` : ''}</text>`)

  for (let c = 0; c < C; c++) {
    const x = mL + c * cell + cell / 2
    parts.push(`<line x1="${x}" y1="${mT + pH}" x2="${x}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.5"/>`)
    parts.push(`<text x="${x}" y="${mT + pH + 19}" text-anchor="middle" font-size="11" font-weight="600" fill="#0f172a">${esc(String(res.colDoses[c]))}</text>`)
  }
  parts.push(`<text x="${mL + pW / 2}" y="${H - 14}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a">${esc(st.drugCol)}${st.colUnit ? ` (${esc(st.colUnit)})` : ''}</text>`)

  const cbW = override?.cbThickness ?? 16
  const cbTickFs = override?.cbFontSize ?? 10.5
  const cbTitleFs = (override?.cbFontSize ?? 10.5) + 1
  const cbH = override?.cbLen ? Math.max(60, Math.min(pH, pH * override.cbLen)) : pH
  const cbX = override?.cbPos ? Math.max(8, Math.min(W - cbW - 38, override.cbPos.x * W)) : mL + pW + 12
  const cbCenterY = override?.cbPos ? Math.max(cbH / 2 + 16, Math.min(H - cbH / 2 - 8, (1 - override.cbPos.y) * H)) : mT + pH / 2
  const cbY = cbCenterY - cbH / 2
  parts.push(`<defs><linearGradient id="viabGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#081d58"/>
    <stop offset="25%" stop-color="#225ea8"/>
    <stop offset="50%" stop-color="#41b6c4"/>
    <stop offset="75%" stop-color="#c7e9b4"/>
    <stop offset="100%" stop-color="#ffffd9"/>
  </linearGradient></defs>`)
  parts.push(`<rect x="${cbX.toFixed(1)}" y="${cbY.toFixed(1)}" width="${cbW}" height="${cbH.toFixed(1)}" fill="url(#viabGrad)" stroke="#cbd5e1" stroke-width="0.8"/>`)
  for (const [frac, val] of [[0, 100], [0.2, 80], [0.4, 60], [0.6, 40], [0.8, 20], [1, 0]] as [number, number][]) {
    const ty = cbY + frac * cbH
    parts.push(`<line x1="${(cbX + cbW).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(cbX + cbW + 4).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#000" stroke-width="1.2"/>`)
    parts.push(`<text x="${(cbX + cbW + 7).toFixed(1)}" y="${(ty + cbTickFs * 0.36).toFixed(1)}" font-size="${cbTickFs}" font-weight="600" fill="#0f172a">${val}</text>`)
  }
  parts.push(`<text x="${(cbX + cbW / 2).toFixed(1)}" y="${(cbY - 8).toFixed(1)}" text-anchor="middle" font-size="${cbTitleFs}" font-weight="700" fill="#0f172a">%</text>`)

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${parts.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}

// ------------------------------------------------------------------ 3D Smooth Bicubic Surface
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t, t3 = t2 * t
  return 0.5 * (
    2 * p1 +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  )
}

function interp1D(arr: number[], u: number): number {
  const n = arr.length
  if (n === 0) return NaN
  if (n === 1) return arr[0]
  const i = Math.min(Math.max(Math.floor(u), 0), n - 2)
  const t = u - i
  const p0 = arr[Math.max(0, i - 1)]
  const p1 = arr[i]
  const p2 = arr[i + 1]
  const p3 = arr[Math.min(n - 1, i + 2)]
  return catmullRom(p0, p1, p2, p3, t)
}

/** Smoothly upsample an R×C matrix into a curved 3D surface grid preserving original [0..C-1] × [0..R-1] coordinates. */
export function upsampleBicubic(zIn: number[][], factor = 8): { x: number[]; y: number[]; z: number[][] } {
  const R = zIn.length
  const C = zIn[0]?.length ?? 0
  if (R < 2 || C < 2) {
    return { x: Array.from({ length: C }, (_, i) => i), y: Array.from({ length: R }, (_, i) => i), z: zIn }
  }
  // Fill any missing (blank/excluded) NaN cells from finite neighbor average instead of coercing to 0
  const clean: number[][] = zIn.map((row) => row.map((v) => (Number.isFinite(v) ? v : NaN)))
  for (let pass = 0; pass < R + C; pass++) {
    let changed = false
    const next = clean.map((row) => [...row])
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        if (Number.isFinite(clean[r][c])) continue
        const nbrs: number[] = []
        if (r > 0 && Number.isFinite(clean[r - 1][c])) nbrs.push(clean[r - 1][c])
        if (r + 1 < R && Number.isFinite(clean[r + 1][c])) nbrs.push(clean[r + 1][c])
        if (c > 0 && Number.isFinite(clean[r][c - 1])) nbrs.push(clean[r][c - 1])
        if (c + 1 < C && Number.isFinite(clean[r][c + 1])) nbrs.push(clean[r][c + 1])
        if (nbrs.length) {
          next[r][c] = nbrs.reduce((a, b) => a + b, 0) / nbrs.length
          changed = true
        }
      }
    }
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) clean[r][c] = next[r][c]
    if (!changed) break
  }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (!Number.isFinite(clean[r][c])) clean[r][c] = 0
  const nX = (C - 1) * factor + 1
  const nY = (R - 1) * factor + 1
  const x = Array.from({ length: nX }, (_, i) => i / factor)
  const y = Array.from({ length: nY }, (_, i) => i / factor)

  // Interpolate along columns for each original row
  const tmp: number[][] = clean.map((row) => x.map((ux) => interp1D(row, ux)))
  // Interpolate along rows for each fine column
  const z: number[][] = Array.from({ length: nY }, () => new Array<number>(nX))
  for (let cx = 0; cx < nX; cx++) {
    const col = tmp.map((row) => row[cx])
    for (let ry = 0; ry < nY; ry++) z[ry][cx] = interp1D(col, y[ry])
  }
  return { x, y, z }
}

// ------------------------------------------------------------------ Slice Dose-Response Comparison
export interface SliceSeries {
  name: string
  mean: (number | null)[]
  sd: (number | null)[]
  sem: (number | null)[]
  n: number[]
  replicates: (number | null)[][] // doses x plates
  curveX: number[]
  curveY: number[]
  ic50: number | null
  hillSlope: number | null
  rSquared: number | null
}

export interface SliceComparison {
  axis: 'col' | 'row'
  varyingDrug: string
  varyingUnit: string
  fixedDrug: string
  fixedUnit: string
  fixedDose: number
  fixedLabel: string
  normalizeToZero: boolean
  doses: number[]
  doseLabels: string[]
  xPlot: number[]
  ctrl: SliceSeries
  combo: SliceSeries
  foldShift: number | null
}

export function computeSliceDoseResponse(
  st: SynergyState,
  res: SynergyResult,
  axis: 'col' | 'row',
  fixedIdx: number,
  normalizeToZero: boolean,
): SliceComparison {
  // axis === 'col': fix Column drug at fixedIdx (vs 0), vary Row drug across rows
  // axis === 'row': fix Row drug at fixedIdx (vs 0), vary Column drug across cols
  const varyingDrug = axis === 'col' ? st.drugRow : st.drugCol
  const varyingUnit = axis === 'col' ? st.rowUnit : st.colUnit
  const fixedDrug = axis === 'col' ? st.drugCol : st.drugRow
  const fixedUnit = axis === 'col' ? st.colUnit : st.rowUnit
  const doses = axis === 'col' ? res.rowDoses : res.colDoses
  const doseLabels = axis === 'col' ? st.rowDoses : st.colDoses
  const fixedDoses = axis === 'col' ? res.colDoses : res.rowDoses
  const fixedLabels = axis === 'col' ? st.colDoses : st.rowDoses

  const zeroFixedIdx = Math.max(0, fixedDoses.findIndex((d) => d === 0))
  const safeFixedIdx = Math.min(Math.max(0, fixedIdx), fixedDoses.length - 1)
  const zeroVarIdx = doses.findIndex((d) => d === 0)

  const posDoses = doses.filter((d) => d > 0)
  const minPos = posDoses.length ? Math.min(...posDoses) : 1
  const maxPos = posDoses.length ? Math.max(...posDoses) : 10
  const logMin = Math.log10(minPos)
  const logMax = Math.log10(maxPos)
  // Place dose = 0 neatly to the left of minPos on the log10 axis (Prism / reference plot style)
  const zeroX = logMin - Math.max(0.65, (logMax - logMin) * 0.22)
  const xPlot = doses.map((d) => (d > 0 ? Math.log10(d) : zeroX))

  const validPlates = res.perPlate.filter((p) => !p.error)
  const plates = validPlates.length ? validPlates : res.perPlate

  const buildSeries = (fIdx: number, label: string): SliceSeries => {
    const replicates: (number | null)[][] = doses.map((_, vi) =>
      plates.map((pl) => {
        const v = axis === 'col' ? pl.viabilityPct[vi]?.[fIdx] : pl.viabilityPct[fIdx]?.[vi]
        if (v === null || v === undefined) return null
        if (!normalizeToZero || zeroVarIdx < 0) return v
        const base = axis === 'col' ? pl.viabilityPct[zeroVarIdx]?.[fIdx] : pl.viabilityPct[fIdx]?.[zeroVarIdx]
        if (base === null || base === undefined || base === 0) return v
        return (v / base) * 100
      }),
    )

    const mean: (number | null)[] = []
    const sd: (number | null)[] = []
    const sem: (number | null)[] = []
    const nArr: number[] = []
    const fitX: number[] = []
    const fitY: number[] = []

    replicates.forEach((vals, vi) => {
      const ok = vals.filter((v): v is number => v !== null && Number.isFinite(v))
      nArr.push(ok.length)
      if (!ok.length) { mean.push(null); sd.push(null); sem.push(null); return }
      const m = ok.reduce((a, b) => a + b, 0) / ok.length
      const s = ok.length > 1 ? Math.sqrt(ok.reduce((a, b) => a + (b - m) ** 2, 0) / (ok.length - 1)) : null
      mean.push(cleanNum(m))
      sd.push(s === null ? null : cleanNum(s))
      sem.push(s === null ? null : cleanNum(s / Math.sqrt(ok.length)))
      if (doses[vi] > 0) {
        const lx = Math.log10(doses[vi])
        for (const yv of ok) { fitX.push(lx); fitY.push(yv) }
      }
    })

    let curveX: number[] = [], curveY: number[] = []
    let ic50: number | null = null, hillSlope: number | null = null, rSquared: number | null = null

    if (fitX.length >= 4) {
      try {
        const boundedInhib = {
          ...MODELS['inhibitor_ic50'],
          bounds: [[-10, 80, logMin - 2, 0.2], [30, 115, logMax + 2, 8]] as [number[], number[]],
        }
        const fit = fitModel(boundedInhib, fitX, fitY, {
          xRange: [zeroX, logMax + (logMax - logMin) * 0.05],
          nCurve: 160,
        })
        curveX = fit.curve_x.map((v) => v ?? NaN)
        curveY = fit.curve_y.map((v) => v ?? NaN)
        const p: Record<string, number> = {}
        fit.params.forEach((q) => { p[q.name] = q.value ?? NaN })
        ic50 = cleanNum(Math.pow(10, p.LogIC50))
        hillSlope = cleanNum(p.HillSlope)
        rSquared = fit.r_squared
      } catch { /* leave curve empty if fit fails */ }
    }

    return { name: label, mean, sd, sem, n: nArr, replicates, curveX, curveY, ic50, hillSlope, rSquared }
  }

  const unitSuffix = fixedUnit ? ` ${fixedUnit}` : ''
  const ctrl = buildSeries(zeroFixedIdx, `${fixedDrug} ${fixedLabels[zeroFixedIdx] || '0'}${unitSuffix}`)
  const combo = buildSeries(safeFixedIdx, `${fixedDrug} ${fixedLabels[safeFixedIdx] || fixedDoses[safeFixedIdx]}${unitSuffix}`)
  const foldShift = ctrl.ic50 && combo.ic50 && combo.ic50 > 0 ? cleanNum(ctrl.ic50 / combo.ic50) : null

  return {
    axis,
    varyingDrug,
    varyingUnit,
    fixedDrug,
    fixedUnit,
    fixedDose: fixedDoses[safeFixedIdx],
    fixedLabel: fixedLabels[safeFixedIdx] || String(fixedDoses[safeFixedIdx]),
    normalizeToZero,
    doses,
    doseLabels,
    xPlot,
    ctrl,
    combo,
    foldShift,
  }
}

/**
 * Scan all non-zero fixed doses along both axes ('col' and 'row') and return
 * the slice (row or column) with the highest average (mean) synergy score.
 */
export function findBestPositiveSynergySlice(
  res: SynergyResult,
): { axis: 'col' | 'row'; fixedIdx: number; meanSynergy: number | null; peakSynergy: number | null } | null {
  const R = res.rowDoses.length
  const C = res.colDoses.length

  interface Cand { axis: 'col' | 'row'; fixedIdx: number; mean: number; peak: number }
  const cands: Cand[] = []

  // Fix column c (vary rows)
  for (let c = 0; c < C; c++) {
    if (!(res.colDoses[c] > 0)) continue
    const vals: number[] = []
    for (let r = 0; r < R; r++) {
      if (!(res.rowDoses[r] > 0)) continue
      const v = res.synergy[r]?.[c]
      if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v)
    }
    if (!vals.length) continue
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length
    const peak = Math.max(...vals)
    cands.push({ axis: 'col', fixedIdx: c, mean, peak })
  }

  // Fix row r (vary cols)
  for (let r = 0; r < R; r++) {
    if (!(res.rowDoses[r] > 0)) continue
    const vals: number[] = []
    for (let c = 0; c < C; c++) {
      if (!(res.colDoses[c] > 0)) continue
      const v = res.synergy[r]?.[c]
      if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v)
    }
    if (!vals.length) continue
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length
    const peak = Math.max(...vals)
    cands.push({ axis: 'row', fixedIdx: r, mean, peak })
  }

  if (!cands.length) return null
  const best = cands.reduce((a, b) =>
    b.mean > a.mean + 1e-9 || (Math.abs(b.mean - a.mean) <= 1e-9 && b.peak > a.peak) ? b : a,
  )

  return {
    axis: best.axis,
    fixedIdx: best.fixedIdx,
    meanSynergy: cleanNum(best.mean),
    peakSynergy: cleanNum(best.peak),
  }
}

/**
 * Scan all non-zero fixed doses along both axes ('col' and 'row') and return
 * the slice that produces the largest IC50 fold shift (ctrl.ic50 / combo.ic50).
 * Prefers well-fitted curves (R² > 0.5) and falls back to any valid shift or peak synergy.
 */
export function findBestSlice(
  st: SynergyState,
  res: SynergyResult,
  normalizeToZero: boolean,
): { axis: 'col' | 'row'; fixedIdx: number; foldShift: number | null } | null {
  let bestGood: { axis: 'col' | 'row'; fixedIdx: number; foldShift: number } | null = null
  let bestAny: { axis: 'col' | 'row'; fixedIdx: number; foldShift: number } | null = null

  const axes: ('col' | 'row')[] = ['col', 'row']
  for (const axis of axes) {
    const fixedDoses = axis === 'col' ? res.colDoses : res.rowDoses
    for (let i = 0; i < fixedDoses.length; i++) {
      if (!(fixedDoses[i] > 0)) continue
      const slice = computeSliceDoseResponse(st, res, axis, i, normalizeToZero)
      if (slice.foldShift !== null && Number.isFinite(slice.foldShift) && slice.foldShift > 0) {
        const goodFit =
          (slice.ctrl.rSquared ?? 0) > 0.5 && (slice.combo.rSquared ?? 0) > 0.5
        if (goodFit && (!bestGood || slice.foldShift > bestGood.foldShift)) {
          bestGood = { axis, fixedIdx: i, foldShift: slice.foldShift }
        }
        if (!bestAny || slice.foldShift > bestAny.foldShift) {
          bestAny = { axis, fixedIdx: i, foldShift: slice.foldShift }
        }
      }
    }
  }
  if (bestGood) return bestGood
  if (bestAny) return bestAny

  let bestSyn = -Infinity
  let fallback: { axis: 'col' | 'row'; fixedIdx: number; foldShift: null } | null = null
  for (let r = 0; r < res.rowDoses.length; r++) {
    for (let c = 0; c < res.colDoses.length; c++) {
      if (res.rowDoses[r] <= 0 || res.colDoses[c] <= 0) continue
      const v = res.synergy[r]?.[c]
      if (v !== null && v !== undefined && v > bestSyn) {
        bestSyn = v
        fallback = { axis: 'col', fixedIdx: c, foldShift: null }
      }
    }
  }
  return fallback
}

/** Pure TS vector SVG renderer for the Slice Dose-Response comparison graph. */
export function renderSliceToSvg(
  slice: SliceComparison,
  errKind: 'sd' | 'sem',
  title: string,
  override?: SynergySvgLayoutOverride,
): { svg: string; width: number; height: number } {
  const W = 540, H = 400
  const mL = 68, mR = 24, mT = 40, mB = 56
  const pW = W - mL - mR, pH = H - mT - mB
  const xLo = Math.min(...slice.xPlot) - 0.18
  const xHi = Math.max(...slice.xPlot) + 0.18
  const yLo = 0, yHi = 112
  const sx = (v: number) => mL + ((v - xLo) / (xHi - xLo || 1)) * pW
  const sy = (v: number) => mT + pH - ((v - yLo) / (yHi - yLo)) * pH
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  const g: string[] = []
  // Light grid
  for (const yt of [0, 20, 40, 60, 80, 100]) {
    g.push(`<line x1="${mL}" y1="${sy(yt).toFixed(1)}" x2="${mL + pW}" y2="${sy(yt).toFixed(1)}" stroke="#e2e8f0" stroke-width="0.8"/>`)
  }

  const drawSeries = (ser: SliceSeries, color: string, square: boolean) => {
    if (ser.curveX.length > 1) {
      const pts = ser.curveX.map((cx, i) => `${i === 0 ? 'M' : 'L'}${sx(cx).toFixed(1)},${sy(ser.curveY[i]).toFixed(1)}`).join(' ')
      g.push(`<path d="${pts}" fill="none" stroke="${color}" stroke-width="2.2"/>`)
    }
    const errs = errKind === 'sd' ? ser.sd : ser.sem
    ser.mean.forEach((mv, i) => {
      if (mv === null) return
      const px = sx(slice.xPlot[i]), py = sy(mv)
      const ev = errs[i]
      if (ev && ev > 0) {
        const y1 = sy(mv + ev), y2 = sy(mv - ev)
        g.push(`<line x1="${px.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${px.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="1.4"/>`)
        g.push(`<line x1="${(px - 3.5).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(px + 3.5).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${color}" stroke-width="1.4"/>`)
        g.push(`<line x1="${(px - 3.5).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(px + 3.5).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="1.4"/>`)
      }
      if (square) {
        g.push(`<rect x="${(px - 4).toFixed(1)}" y="${(py - 4).toFixed(1)}" width="8" height="8" fill="${color}"/>`)
      } else {
        g.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.2" fill="${color}"/>`)
      }
    })
  }

  drawSeries(slice.ctrl, '#000000', false)
  drawSeries(slice.combo, '#E41A1C', true)

  // Axes
  g.push(`<line x1="${mL}" y1="${mT + pH}" x2="${mL + pW}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  g.push(`<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${mT + pH}" stroke="#000" stroke-width="2"/>`)
  slice.xPlot.forEach((xv, i) => {
    const px = sx(xv)
    g.push(`<line x1="${px.toFixed(1)}" y1="${mT + pH}" x2="${px.toFixed(1)}" y2="${mT + pH + 5}" stroke="#000" stroke-width="1.8"/>`)
    g.push(`<text x="${px.toFixed(1)}" y="${mT + pH + 19}" text-anchor="middle" font-size="11" font-weight="700">${esc(slice.doseLabels[i] || String(slice.doses[i]))}</text>`)
  })
  for (const yt of [0, 20, 40, 60, 80, 100]) {
    const py = sy(yt)
    g.push(`<line x1="${mL - 5}" y1="${py.toFixed(1)}" x2="${mL}" y2="${py.toFixed(1)}" stroke="#000" stroke-width="1.8"/>`)
    g.push(`<text x="${mL - 9}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="700">${yt}</text>`)
  }

  // Labels & legend
  g.push(`<text x="${mL + pW / 2}" y="${H - 12}" text-anchor="middle" font-size="12.5" font-weight="700">${esc(slice.varyingDrug)} Concentration${slice.varyingUnit ? ` (${esc(slice.varyingUnit)})` : ''}</text>`)
  g.push(`<text x="18" y="${mT + pH / 2}" text-anchor="middle" font-size="12.5" font-weight="700" transform="rotate(-90 18 ${mT + pH / 2})">${slice.normalizeToZero ? 'Relative (%)' : '%'}</text>`)
  const titleSize = override?.titleFontSize ?? 14
  const tx = override?.titlePos ? Math.max(40, Math.min(W - 40, override.titlePos.x * W)) : mL + pW / 2
  const tyTitle = override?.titlePos ? Math.max(18, Math.min(H - 8, (1 - override.titlePos.y) * H + titleSize * 0.8)) : 22
  g.push(`<text x="${tx.toFixed(1)}" y="${tyTitle.toFixed(1)}" text-anchor="middle" font-size="${titleSize}" font-weight="700">${esc(title)}</text>`)

  const lx = mL + pW - 190, ly = mT + 14
  g.push(`<rect x="${lx - 10}" y="${ly - 12}" width="194" height="46" fill="white" fill-opacity="0.9" stroke="#cbd5e1" rx="4"/>`)
  g.push(`<line x1="${lx}" y1="${ly}" x2="${lx + 18}" y2="${ly}" stroke="#000" stroke-width="2"/><circle cx="${lx + 9}" cy="${ly}" r="3.5" fill="#000"/><text x="${lx + 24}" y="${ly + 4}" font-size="11" font-weight="700">${esc(slice.ctrl.name)}</text>`)
  g.push(`<line x1="${lx}" y1="${ly + 20}" x2="${lx + 18}" y2="${ly + 20}" stroke="#E41A1C" stroke-width="2"/><rect x="${lx + 5.5}" y="${ly + 16.5}" width="7" height="7" fill="#E41A1C"/><text x="${lx + 24}" y="${ly + 24}" font-size="11" font-weight="700">${esc(slice.combo.name)}</text>`)

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
<rect width="100%" height="100%" fill="white"/>
${g.join('\n')}
</svg>`
  return { svg, width: W, height: H }
}

