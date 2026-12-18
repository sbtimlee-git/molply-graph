// Smart spreadsheet workbook parser, automatic data-region detector (including Tecan/plate-reader
// exports with metadata headers & blank columns), and builders for both Editor and Synergy tables.
import { blankProject, defaultGroupName, type Project, type TableFormat, type TableType } from '../project'
import type { SynergyPlate, SynergyState } from './synergy'

export interface CellRect {
  r1: number
  c1: number
  r2: number
  c2: number
}

export type BlankSelection =
  | { kind: 'none' }
  | { kind: 'col'; index: number }
  | { kind: 'row'; index: number }

export interface DetectedRegion {
  rect: CellRect
  blank: BlankSelection
  hasBlankCol: boolean
  isPlateReader: boolean
  hasHeaderRow: boolean
  hasDoseHeaders: boolean
}

export interface WorkbookSheet {
  name: string
  grid: string[][]
  nRows: number
  nCols: number
  note?: string
  detected: DetectedRegion | null
}

export interface ParsedWorkbook {
  fileName: string
  sheets: WorkbookSheet[]
}

export function colLetter(c: number): string {
  let n = c + 1
  let s = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

export function formatRect(rect: CellRect): string {
  const r1 = Math.min(rect.r1, rect.r2)
  const r2 = Math.max(rect.r1, rect.r2)
  const c1 = Math.min(rect.c1, rect.c2)
  const c2 = Math.max(rect.c1, rect.c2)
  return `${colLetter(c1)}${r1 + 1}:${colLetter(c2)}${r2 + 1}`
}

export function normalizeRect(rect: CellRect, maxR: number, maxC: number): CellRect {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const r1 = clamp(Math.min(rect.r1, rect.r2), 0, Math.max(0, maxR - 1))
  const r2 = clamp(Math.max(rect.r1, rect.r2), 0, Math.max(0, maxR - 1))
  const c1 = clamp(Math.min(rect.c1, rect.c2), 0, Math.max(0, maxC - 1))
  const c2 = clamp(Math.max(rect.c1, rect.c2), 0, Math.max(0, maxC - 1))
  return { r1, c1, r2, c2 }
}

function isNumericCell(v: string | undefined): boolean {
  if (!v) return false
  const t = v.trim()
  return t !== '' && Number.isFinite(Number(t))
}

function median(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

function isBackgroundVector(cand: number[], rest: number[], minLen: number): boolean {
  if (cand.length < minLen || rest.length < 4) return false
  const medC = median(cand)
  const maxC = Math.max(...cand)
  const maxR = Math.max(...rest)
  if (!(medC > 0) || !(maxR > 0)) return false
  const madC = median(cand.map((v) => Math.abs(v - medC)))
  return maxC < maxR * 0.28 && madC / medC < 0.15
}

/** Auto-detect a Blank column or row (by explicit 'blank' header or robust median/MAD background check). */
function detectBlankSelection(grid: string[][], rect: CellRect): BlankSelection {
  const { r1, c1, r2, c2 } = rect
  const W = c2 - c1 + 1
  const H = r2 - r1 + 1

  // 1. Explicit 'blank' label above any column in or right next to rect
  if (r1 > 0) {
    for (let c = c2 + 1; c >= Math.max(0, c1 - 1); c--) {
      if (/^blank$/i.test((grid[r1 - 1]?.[c] ?? '').trim())) {
        return { kind: 'col', index: c }
      }
    }
  }
  // Explicit 'blank' label to the left of any row in or right next to rect
  if (c1 > 0) {
    for (let r = r2 + 1; r >= Math.max(0, r1 - 1); r--) {
      if (/^blank$/i.test((grid[r]?.[c1 - 1] ?? '').trim())) {
        return { kind: 'row', index: r }
      }
    }
  }

  // 2. Statistical background check on edge columns (right edge first, then left edge)
  if (W >= 3 && H >= 2) {
    for (const colIdx of [c2, c1]) {
      const cand: number[] = []
      const rest: number[] = []
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          const s = grid[r]?.[c]
          if (!isNumericCell(s)) continue
          if (c === colIdx) cand.push(Number(s))
          else rest.push(Number(s))
        }
      }
      if (isBackgroundVector(cand, rest, Math.max(2, Math.floor(H * 0.7)))) {
        return { kind: 'col', index: colIdx }
      }
    }
  }

  // 3. Statistical background check on edge rows (bottom edge first, then top edge)
  if (H >= 3 && W >= 2) {
    for (const rowIdx of [r2, r1]) {
      const cand: number[] = []
      const rest: number[] = []
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          const s = grid[r]?.[c]
          if (!isNumericCell(s)) continue
          if (r === rowIdx) cand.push(Number(s))
          else rest.push(Number(s))
        }
      }
      if (isBackgroundVector(cand, rest, Math.max(2, Math.floor(W * 0.7)))) {
        return { kind: 'row', index: rowIdx }
      }
    }
  }

  return { kind: 'none' }
}

/**
 * Automatically detect the main numeric data block in a sheet.
 * Handles both instrument exports (Tecan i-control, BioTek, etc. with metadata rows above `<>`)
 * and standard Excel/CSV tables.
 */
export function detectDataRegion(grid: string[][]): { detected: DetectedRegion | null; note?: string } {
  const R = grid.length
  const C = grid.reduce((m, row) => Math.max(m, row.length), 0)
  if (R === 0 || C === 0) return { detected: null }

  // 1. Plate-reader block detector (e.g. Tecan `<>` header row + A..H row labels + numeric wells)
  for (let r = 0; r < R - 1; r++) {
    const row = grid[r]
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '<>' || /^well$/i.test(row[c])) {
        // Find contiguous numeric plate column headers to the right (e.g. 3,4,5,6,7,8,9,10)
        const c1 = c + 1
        let c2 = c1 - 1
        while (c2 + 1 < C && isNumericCell(row[c2 + 1])) c2++
        if (c2 - c1 + 1 >= 2) {
          const r1 = r + 1
          let r2 = r1 - 1
          while (r2 + 1 < R) {
            const nextRow = grid[r2 + 1]
            const rowLbl = (nextRow[c] ?? '').trim()
            let numCount = 0
            for (let cc = c1; cc <= c2; cc++) if (isNumericCell(nextRow[cc])) numCount++
            if (numCount >= Math.max(2, Math.floor((c2 - c1 + 1) * 0.5)) && (/^[A-P]$/i.test(rowLbl) || rowLbl !== '')) {
              r2++
            } else {
              break
            }
          }
          if (r2 - r1 + 1 >= 2) {
            const rect: CellRect = { r1, c1, r2, c2 }
            const blank = detectBlankSelection(grid, rect)
            const note = (grid[r1]?.[c2 + 1] ?? '').trim() || undefined
            return {
              detected: {
                rect,
                blank,
                hasBlankCol: blank.kind === 'col',
                isPlateReader: true,
                hasHeaderRow: false,
                hasDoseHeaders: false,
              },
              note,
            }
          }
        }
      }
    }
  }

  // 2. General dense numeric rectangle detector
  interface Run { r: number; c1: number; c2: number }
  const rowRuns: Run[][] = []
  for (let r = 0; r < R; r++) {
    const runs: Run[] = []
    let c = 0
    while (c < C) {
      if (isNumericCell(grid[r]?.[c])) {
        const start = c
        while (c < C && (isNumericCell(grid[r]?.[c]) || (grid[r]?.[c] === '' && isNumericCell(grid[r]?.[c + 1])))) {
          c++
        }
        let end = c - 1
        while (end >= start && !isNumericCell(grid[r]?.[end])) end--
        if (end >= start) runs.push({ r, c1: start, c2: end })
      } else {
        c++
      }
    }
    rowRuns.push(runs)
  }

  // Merge vertically adjacent overlapping runs into candidate rectangles
  interface Box { r1: number; r2: number; c1: number; c2: number }
  const active: Box[] = []
  const finished: Box[] = []

  for (let r = 0; r < R; r++) {
    const runs = rowRuns[r].filter((run) => run.c2 - run.c1 + 1 >= 2 || C === 1)
    const usedBox = new Set<number>()
    for (const run of runs) {
      let bestIdx = -1
      let bestOverlap = 0
      active.forEach((b, idx) => {
        if (b.r2 !== r - 1) return
        const ov = Math.min(b.c2, run.c2) - Math.max(b.c1, run.c1) + 1
        if (ov > bestOverlap) {
          bestOverlap = ov
          bestIdx = idx
        }
      })
      if (bestIdx >= 0) {
        const b = active[bestIdx]
        b.r2 = r
        b.c1 = Math.min(b.c1, run.c1)
        b.c2 = Math.max(b.c2, run.c2)
        usedBox.add(bestIdx)
      } else {
        active.push({ r1: r, r2: r, c1: run.c1, c2: run.c2 })
        usedBox.add(active.length - 1)
      }
    }
    for (let i = active.length - 1; i >= 0; i--) {
      if (active[i].r2 < r) {
        finished.push(active[i])
        active.splice(i, 1)
      }
    }
  }
  finished.push(...active)

  // Score candidate rectangles by numeric cell count * density
  let bestRect: CellRect | null = null
  let bestScore = -1
  for (const b of finished) {
    const h = b.r2 - b.r1 + 1
    const w = b.c2 - b.c1 + 1
    if (h < 2 && w < 2) continue
    let numCells = 0
    for (let r = b.r1; r <= b.r2; r++) {
      for (let c = b.c1; c <= b.c2; c++) {
        if (isNumericCell(grid[r]?.[c])) numCells++
      }
    }
    const density = numCells / (h * w)
    const score = numCells * density
    if (score > bestScore) {
      bestScore = score
      bestRect = { r1: b.r1, c1: b.c1, r2: b.r2, c2: b.c2 }
    }
  }

  if (!bestRect) return { detected: null }

  // Check if the row above bestRect is a text header row (or dose header row)
  let hasHeaderRow = false
  let hasDoseHeaders = false
  if (bestRect.r1 > 0) {
    const above = grid[bestRect.r1 - 1] ?? []
    let textCount = 0
    let numCount = 0
    for (let c = bestRect.c1; c <= bestRect.c2; c++) {
      const v = (above[c] ?? '').trim()
      if (!v) continue
      if (isNumericCell(v)) numCount++
      else textCount++
    }
    if (textCount >= 1) hasHeaderRow = true
    if (numCount >= 2) hasDoseHeaders = true
  }

  const blank = detectBlankSelection(grid, bestRect)
  const note = (grid[bestRect.r1]?.[bestRect.c2 + 1] ?? '').trim() || undefined
  return {
    detected: {
      rect: bestRect,
      blank,
      hasBlankCol: blank.kind === 'col',
      isPlateReader: false,
      hasHeaderRow,
      hasDoseHeaders,
    },
    note,
  }
}

function parseCsvToGrid(text: string): string[][] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '').split('\n')
  if (!lines.length) return []
  const sample = lines.slice(0, 5).join('\n')
  const delim = sample.includes('\t') ? '\t' : (sample.split(';').length > sample.split(',').length ? ';' : ',')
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

function normalizeGrid(aoa: unknown[][]): { grid: string[][]; nRows: number; nCols: number } {
  const nRows = aoa.length
  const nCols = aoa.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0)
  const grid = Array.from({ length: nRows }, (_, r) => {
    const src = Array.isArray(aoa[r]) ? aoa[r] : []
    return Array.from({ length: nCols }, (_, c) => {
      const v = src[c]
      if (v === null || v === undefined) return ''
      if (typeof v === 'number') return Number.isFinite(v) ? Number(v.toPrecision(7)).toString() : ''
      return String(v).trim()
    })
  })
  return { grid, nRows, nCols }
}

/** Read an Excel (.xlsx/.xls) or CSV/TSV file into normalized sheets with auto-detected data regions. */
export async function readWorkbookFile(file: File): Promise<ParsedWorkbook> {
  if (/\.xls[xm]?$/i.test(file.name)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const sheets: WorkbookSheet[] = wb.SheetNames.map((name) => {
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '' })
      const { grid, nRows, nCols } = normalizeGrid(aoa)
      const { detected, note } = detectDataRegion(grid)
      return { name, grid, nRows, nCols, note, detected }
    })
    return { fileName: file.name, sheets }
  }
  const rawGrid = parseCsvToGrid(await file.text())
  const { grid, nRows, nCols } = normalizeGrid(rawGrid)
  const { detected, note } = detectDataRegion(grid)
  return {
    fileName: file.name,
    sheets: [{ name: file.name.replace(/\.[^.]+$/, ''), grid, nRows, nCols, note, detected }],
  }
}

/** Parse tab/newline-separated clipboard text into a 1-sheet ParsedWorkbook for the preview modal. */
export function readClipboardTextToWorkbook(text: string, label = 'Clipboard (Paste)'): ParsedWorkbook {
  const rawGrid = parseCsvToGrid(text)
  const { grid, nRows, nCols } = normalizeGrid(rawGrid)
  const { detected, note } = detectDataRegion(grid)
  return {
    fileName: label,
    sheets: [{ name: 'Pasted Data', grid, nRows, nCols, note, detected }],
  }
}

export function extractRect(grid: string[][], rect: CellRect): string[][] {
  const r1 = Math.min(rect.r1, rect.r2)
  const r2 = Math.max(rect.r1, rect.r2)
  const c1 = Math.min(rect.c1, rect.c2)
  const c2 = Math.max(rect.c1, rect.c2)
  const out: string[][] = []
  for (let r = r1; r <= r2; r++) {
    const row: string[] = []
    for (let c = c1; c <= c2; c++) {
      row.push(grid[r]?.[c] ?? '')
    }
    out.push(row)
  }
  return out
}

export interface EditorImportConfig {
  sheetIndex: number
  /** Optional multiple sheet indices to import at once in Table (Editor) mode. */
  sheetIndices?: number[]
  /** When importing multiple sheets and user kept auto-detect, use each sheet's own auto-detected rect/blank. */
  useAutoRectPerSheet?: boolean
  useAutoBlankPerSheet?: boolean
  rect: CellRect
  blank: BlankSelection
  transpose?: boolean
  tableType: TableType
  format: TableFormat
  groups: number
  replicates: number
  firstRowIsHeader: boolean
  firstColIsX: boolean
}

function transpose2D(mat: string[][]): string[][] {
  const R = mat.length
  const C = mat.reduce((m, r) => Math.max(m, r.length), 0)
  return Array.from({ length: C }, (_, c) => Array.from({ length: R }, (_, r) => mat[r]?.[c] ?? ''))
}

export function buildEditorProjectFromSelection(
  wb: ParsedWorkbook,
  cfg: EditorImportConfig,
): Project {
  const sheet = wb.sheets[cfg.sheetIndex]
  const r1 = Math.min(cfg.rect.r1, cfg.rect.r2)
  const r2 = Math.max(cfg.rect.r1, cfg.rect.r2)
  const c1 = Math.min(cfg.rect.c1, cfg.rect.c2)
  const c2 = Math.max(cfg.rect.c1, cfg.rect.c2)

  // Keep track of original sheet row/col indices while excluding any selected blank row/col
  const rowIndices: number[] = []
  for (let r = r1; r <= r2; r++) {
    if (cfg.blank.kind === 'row' && r === cfg.blank.index) continue
    rowIndices.push(r)
  }
  const colIndices: number[] = []
  for (let c = c1; c <= c2; c++) {
    if (cfg.blank.kind === 'col' && c === cfg.blank.index) continue
    colIndices.push(c)
  }

  let mat: string[][] = rowIndices.map((r) => colIndices.map((c) => sheet.grid[r]?.[c] ?? ''))
  let rawBlanks: string[] = []
  let blankMatchesRows = false
  if (cfg.blank.kind === 'col') {
    const bCol = cfg.blank.index
    rawBlanks = rowIndices.map((r) => sheet.grid[r]?.[bCol] ?? '')
    blankMatchesRows = !cfg.transpose
  } else if (cfg.blank.kind === 'row') {
    const bRow = cfg.blank.index
    rawBlanks = colIndices.map((c) => sheet.grid[bRow]?.[c] ?? '')
    blankMatchesRows = !!cfg.transpose
  }

  if (cfg.transpose) {
    mat = transpose2D(mat)
  }

  const headerRow = cfg.firstRowIsHeader && mat.length > 1 ? mat[0] : null
  const dataRows = headerRow ? mat.slice(1) : mat
  const dataBlanks = headerRow && blankMatchesRows ? rawBlanks.slice(1) : rawBlanks

  const k = cfg.format === 'replicates' ? Math.max(1, cfg.replicates) : 3
  const nGroups = Math.max(1, cfg.groups)
  const nRows = Math.max(1, dataRows.length)

  const proj = blankProject({
    tableType: cfg.tableType,
    format: cfg.format,
    groups: nGroups,
    replicates: cfg.format === 'replicates' ? k : 3,
    rows: nRows,
  })

  const xOffset = cfg.firstColIsX ? 1 : 0
  if (headerRow) {
    if (cfg.firstColIsX && headerRow[0]) proj.xLabel = headerRow[0]
    for (let g = 0; g < nGroups; g++) {
      const lbl = (headerRow[xOffset + g * k] ?? '').trim()
      proj.groups[g] = lbl || defaultGroupName(g)
    }
  } else if (!cfg.transpose && r1 > 0) {
    const above = sheet.grid[r1 - 1] ?? []
    for (let g = 0; g < nGroups; g++) {
      const colI = colIndices[xOffset + g * k]
      const lbl = colI !== undefined ? (above[colI] ?? '').trim() : ''
      if (lbl && !isNumericCell(lbl) && lbl !== '<>') proj.groups[g] = lbl
    }
  }

  const width = 1 + nGroups * k
  proj.rows = dataRows.map((srcRow, ri) => {
    const out = Array<string>(width).fill('')
    if (cfg.firstColIsX) {
      out[0] = srcRow[0] ?? ''
    } else if (cfg.tableType === 'xy') {
      out[0] = String(ri + 1)
    } else if (cfg.tableType === 'grouped') {
      out[0] = `Row ${ri + 1}`
    }
    for (let ci = 0; ci < nGroups * k; ci++) {
      out[1 + ci] = srcRow[xOffset + ci] ?? ''
    }
    return out
  })

  // Store blanks non-destructively in proj.blanks so user can inspect Raw+Blank, Blank Sub., and %
  if (cfg.blank.kind !== 'none') {
    const nonEmptyB = dataBlanks.filter((v) => v.trim() !== '')
    proj.blanks = Array.from({ length: nRows }, (_, r) =>
      blankMatchesRows ? (dataBlanks[r] ?? '') : (nonEmptyB[r] ?? nonEmptyB[0] ?? ''),
    )
    proj.blankMode = blankMatchesRows ? 'row' : 'mean'
    proj.editorDataMode = 'raw'
  } else {
    proj.blanks = undefined
    proj.blankMode = 'none'
    proj.editorDataMode = 'raw'
  }

  proj.title = `${wb.fileName.replace(/\.[^.]+$/, '')} — ${sheet.note || sheet.name}`
  return proj
}

/** Build one Project per selected sheet when importing a multi-sheet workbook into Table mode. */
export function buildEditorProjectsFromSelection(
  wb: ParsedWorkbook,
  cfg: EditorImportConfig,
): { name: string; project: Project }[] {
  const indices = cfg.sheetIndices?.length ? cfg.sheetIndices : [cfg.sheetIndex]
  const out: { name: string; project: Project }[] = []
  for (const idx of indices) {
    const sh = wb.sheets[idx]
    if (!sh || sh.nRows === 0 || sh.nCols === 0) continue
    const useAutoR = !!cfg.useAutoRectPerSheet && idx !== cfg.sheetIndex && !!sh.detected
    const useAutoB = !!cfg.useAutoBlankPerSheet && idx !== cfg.sheetIndex && !!sh.detected
    const rect = normalizeRect(useAutoR ? sh.detected!.rect : cfg.rect, sh.nRows, sh.nCols)
    const blank = useAutoB ? sh.detected!.blank : cfg.blank
    // Recompute groups if auto-detected rect on another sheet has a different effective column count
    let groups = cfg.groups
    if (useAutoR) {
      const selR = rect.r2 - rect.r1 + 1
      const selC = rect.c2 - rect.c1 + 1
      const bInC = blank.kind === 'col' && blank.index >= rect.c1 && blank.index <= rect.c2 ? 1 : 0
      const bInR = blank.kind === 'row' && blank.index >= rect.r1 && blank.index <= rect.r2 ? 1 : 0
      const effCols = cfg.transpose ? Math.max(1, selR - bInR) : Math.max(1, selC - bInC)
      const yCols = Math.max(1, effCols - (cfg.tableType !== 'column' && cfg.firstColIsX ? 1 : 0))
      const k = cfg.format === 'replicates' ? Math.max(1, cfg.replicates) : 3
      groups = Math.max(1, Math.ceil(yCols / k))
    }
    const project = buildEditorProjectFromSelection(wb, {
      ...cfg,
      sheetIndex: idx,
      rect,
      blank,
      groups,
    })
    const name = sh.note ? `${sh.name} (${sh.note})` : sh.name
    out.push({ name, project })
  }
  return out
}

export interface SynergyImportConfig {
  sheetIndices: number[]
  rect: CellRect
  blank: BlankSelection
  transpose?: boolean
  useAboveRowAsColDoses: boolean
  useLeftColAsRowDoses: boolean
  /** When pasting into a single active plate (e.g. Rep 2), update only that plate instead of replacing all plates. */
  targetPlateIndex?: number
}

export function buildSynergyStateFromSelection(
  wb: ParsedWorkbook,
  cfg: SynergyImportConfig,
  cur: SynergyState,
): SynergyState {
  const chosen = cfg.sheetIndices.map((i) => wb.sheets[i]).filter(Boolean)
  if (!chosen.length) return cur

  const r1 = Math.min(cfg.rect.r1, cfg.rect.r2)
  const r2 = Math.max(cfg.rect.r1, cfg.rect.r2)
  const c1 = Math.min(cfg.rect.c1, cfg.rect.c2)
  const c2 = Math.max(cfg.rect.c1, cfg.rect.c2)

  const rowIndices: number[] = []
  for (let r = r1; r <= r2; r++) {
    if (cfg.blank.kind === 'row' && r === cfg.blank.index) continue
    rowIndices.push(r)
  }
  const colIndices: number[] = []
  for (let c = c1; c <= c2; c++) {
    if (cfg.blank.kind === 'col' && c === cfg.blank.index) continue
    colIndices.push(c)
  }

  const origRows = Math.max(2, Math.min(24, rowIndices.length))
  const origCols = Math.max(2, Math.min(24, colIndices.length))
  const useRows = rowIndices.slice(0, origRows)
  const useCols = colIndices.slice(0, origCols)

  const dataRows = cfg.transpose ? origCols : origRows
  const clampedCols = cfg.transpose ? origRows : origCols

  const refSheet = chosen[0]
  const origColDoses = Array.from({ length: origCols }, (_, c) => {
    const cIdx = useCols[c]
    if (cfg.useAboveRowAsColDoses && r1 > 0 && cIdx !== undefined) {
      return refSheet.grid[r1 - 1]?.[cIdx] ?? ''
    }
    return ''
  })
  const origRowDoses = Array.from({ length: origRows }, (_, r) => {
    const rIdx = useRows[r]
    if (cfg.useLeftColAsRowDoses && c1 > 0 && rIdx !== undefined) {
      return refSheet.grid[rIdx]?.[c1 - 1] ?? ''
    }
    return ''
  })

  // Only preserve existing doses when pasting an additional replicate into the user's OWN non-sample dataset.
  // Never let example doses linger when importing a new file or pasting over the built-in example.
  const keepExistingDoses = cfg.targetPlateIndex !== undefined && !cur.isSample
  const rawColDoses = cfg.transpose ? origRowDoses : origColDoses
  const rawRowDoses = cfg.transpose ? origColDoses : origRowDoses
  const colDoses = rawColDoses.some((v) => v.trim() !== '')
    ? rawColDoses
    : keepExistingDoses && cur.colDoses.length === clampedCols
      ? cur.colDoses.slice(0, clampedCols)
      : Array<string>(clampedCols).fill('')
  const rowDoses = rawRowDoses.some((v) => v.trim() !== '')
    ? rawRowDoses
    : keepExistingDoses && cur.rowDoses.length === dataRows
      ? cur.rowDoses.slice(0, dataRows)
      : Array<string>(dataRows).fill('')

  // Determine effective blank orientation after optional transpose
  const effBlankKind: BlankSelection['kind'] =
    cfg.blank.kind === 'none' ? 'none'
      : cfg.transpose
        ? (cfg.blank.kind === 'col' ? 'row' : 'col')
        : cfg.blank.kind

  const buildPlate = (sh: WorkbookSheet, fallbackName?: string): SynergyPlate => {
    let raw = Array.from({ length: origRows }, (_, r) => {
      const rIdx = useRows[r]
      return Array.from({ length: origCols }, (_, c) => {
        const cIdx = useCols[c]
        return rIdx !== undefined && cIdx !== undefined ? (sh.grid[rIdx]?.[cIdx] ?? '') : ''
      })
    })
    if (cfg.transpose) raw = transpose2D(raw)

    let blanks: string[]
    if (cfg.blank.kind === 'col') {
      const bCol = cfg.blank.index
      const vals = useRows.map((rIdx) => sh.grid[rIdx]?.[bCol] ?? '')
      if (effBlankKind === 'col') {
        blanks = Array.from({ length: dataRows }, (_, r) => vals[r] ?? '')
      } else {
        const nonEmpty = vals.filter((v) => v.trim() !== '')
        blanks = Array.from({ length: dataRows }, (_, r) => nonEmpty[r] ?? nonEmpty[0] ?? '')
      }
    } else if (cfg.blank.kind === 'row') {
      const bRow = cfg.blank.index
      const vals = useCols.map((cIdx) => sh.grid[bRow]?.[cIdx] ?? '')
      if (effBlankKind === 'col') {
        blanks = Array.from({ length: dataRows }, (_, r) => vals[r] ?? '')
      } else {
        const nonEmpty = vals.filter((v) => v.trim() !== '')
        blanks = Array.from({ length: dataRows }, (_, r) => nonEmpty[r] ?? nonEmpty[0] ?? '')
      }
    } else {
      blanks = Array<string>(dataRows).fill('')
    }
    return {
      name: fallbackName ?? (sh.note ? `${sh.name} (${sh.note})` : sh.name),
      raw,
      blanks,
    }
  }

  const nextBlankMode =
    effBlankKind === 'col' ? 'row'
      : effBlankKind === 'row' ? 'mean'
        : (cur.blankMode === 'row' || cur.blankMode === 'mean' ? 'none' : cur.blankMode)

  // If pasting into a specific active plate of the user's OWN dataset (not over example), keep other plates!
  if (cfg.targetPlateIndex !== undefined && chosen.length === 1 && !cur.isSample) {
    const tIdx = Math.min(Math.max(0, cfg.targetPlateIndex), cur.plates.length - 1)
    const plates = cur.plates.map((pl, idx) => {
      if (idx === tIdx) return buildPlate(chosen[0], pl.name)
      return {
        ...pl,
        raw: Array.from({ length: dataRows }, (_, r) =>
          Array.from({ length: clampedCols }, (_, c) => pl.raw[r]?.[c] ?? ''),
        ),
        blanks: Array.from({ length: dataRows }, (_, r) => pl.blanks[r] ?? ''),
      }
    })
    return {
      ...cur,
      isSample: undefined,
      rowDoses,
      colDoses,
      plates,
      activePlate: tIdx,
      blankMode: nextBlankMode,
    }
  }

  const plates: SynergyPlate[] = chosen.map((sh, i) =>
    buildPlate(sh, wb.fileName === 'Clipboard (Paste)' ? `Rep ${i + 1}` : undefined),
  )
  return {
    ...cur,
    isSample: undefined,
    title: wb.fileName === 'Clipboard (Paste)' ? (cur.isSample ? '' : cur.title) : wb.fileName.replace(/\.[^.]+$/, ''),
    rowDoses,
    colDoses,
    plates,
    activePlate: 0,
    blankMode: nextBlankMode,
  }
}
