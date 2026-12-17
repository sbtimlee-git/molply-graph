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

export interface DetectedRegion {
  rect: CellRect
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

function detectBlankColumn(grid: string[][], rect: CellRect): boolean {
  const { r1, c1, r2, c2 } = rect
  const W = c2 - c1 + 1
  const H = r2 - r1 + 1
  if (W < 3 || H < 2) return false

  // Explicit 'blank' header directly above the last column
  const hdr = (grid[r1 - 1]?.[c2] ?? '').trim()
  if (/^blank$/i.test(hdr)) return true

  // Statistical background/blank detector:
  // Last column is positive, very flat (CV < 12%), and much lower than the max of the rest (< 35%)
  const lastVals: number[] = []
  const restVals: number[] = []
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const s = grid[r]?.[c]
      if (!isNumericCell(s)) continue
      const v = Number(s)
      if (c === c2) lastVals.push(v)
      else restVals.push(v)
    }
  }
  if (lastVals.length < Math.max(2, Math.floor(H * 0.7)) || restVals.length < 4) return false
  const median = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b)
    return s[Math.floor(s.length / 2)]
  }
  const medLast = median(lastVals)
  const maxLast = Math.max(...lastVals)
  const maxRest = Math.max(...restVals)
  if (!(medLast > 0) || !(maxRest > 0)) return false
  const madLast = median(lastVals.map((v) => Math.abs(v - medLast)))
  return maxLast < maxRest * 0.28 && madLast / medLast < 0.15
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
            const hasBlankCol = detectBlankColumn(grid, rect)
            const note = (grid[r1]?.[c2 + 1] ?? '').trim() || undefined
            return {
              detected: {
                rect,
                hasBlankCol,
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

  const hasBlankCol = detectBlankColumn(grid, bestRect)
  const note = (grid[bestRect.r1]?.[bestRect.c2 + 1] ?? '').trim() || undefined
  return {
    detected: {
      rect: bestRect,
      hasBlankCol,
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
  rect: CellRect
  tableType: TableType
  format: TableFormat
  groups: number
  replicates: number
  firstRowIsHeader: boolean
  firstColIsX: boolean
}

export function buildEditorProjectFromSelection(
  wb: ParsedWorkbook,
  cfg: EditorImportConfig,
): Project {
  const sheet = wb.sheets[cfg.sheetIndex]
  const rawBlock = extractRect(sheet.grid, cfg.rect)
  const headerRow = cfg.firstRowIsHeader && rawBlock.length > 1 ? rawBlock[0] : null
  const dataRows = headerRow ? rawBlock.slice(1) : rawBlock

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
      const lbl = headerRow[xOffset + g * k]
      if (lbl) proj.groups[g] = lbl
      else proj.groups[g] = defaultGroupName(g)
    }
  } else if (cfg.rect.r1 > 0) {
    // Opportunistically pull column labels from the row right above selection if non-numeric text
    const above = sheet.grid[cfg.rect.r1 - 1] ?? []
    for (let g = 0; g < nGroups; g++) {
      const lbl = (above[cfg.rect.c1 + xOffset + g * k] ?? '').trim()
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

  proj.title = `${wb.fileName.replace(/\.[^.]+$/, '')} — ${sheet.note || sheet.name}`
  return proj
}

export interface SynergyImportConfig {
  sheetIndices: number[]
  rect: CellRect
  lastColIsBlank: boolean
  useAboveRowAsColDoses: boolean
  useLeftColAsRowDoses: boolean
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

  const totalCols = c2 - c1 + 1
  const dataCols = cfg.lastColIsBlank && totalCols >= 3 ? totalCols - 1 : totalCols
  const dataRows = Math.max(2, Math.min(24, r2 - r1 + 1))
  const clampedCols = Math.max(2, Math.min(24, dataCols))

  const refSheet = chosen[0]
  const colDoses = Array.from({ length: clampedCols }, (_, c) => {
    if (cfg.useAboveRowAsColDoses && r1 > 0) {
      return refSheet.grid[r1 - 1]?.[c1 + c] ?? ''
    }
    return cur.colDoses.length === clampedCols ? (cur.colDoses[c] ?? '') : ''
  })
  const rowDoses = Array.from({ length: dataRows }, (_, r) => {
    if (cfg.useLeftColAsRowDoses && c1 > 0) {
      return refSheet.grid[r1 + r]?.[c1 - 1] ?? ''
    }
    return cur.rowDoses.length === dataRows ? (cur.rowDoses[r] ?? '') : ''
  })

  const plates: SynergyPlate[] = chosen.map((sh) => {
    const raw = Array.from({ length: dataRows }, (_, r) =>
      Array.from({ length: clampedCols }, (_, c) => sh.grid[r1 + r]?.[c1 + c] ?? ''),
    )
    const blanks = Array.from({ length: dataRows }, (_, r) =>
      cfg.lastColIsBlank && totalCols >= 3 ? (sh.grid[r1 + r]?.[c1 + clampedCols] ?? '') : '',
    )
    return {
      name: sh.note ? `${sh.name} (${sh.note})` : sh.name,
      raw,
      blanks,
    }
  })

  return {
    ...cur,
    title: wb.fileName.replace(/\.[^.]+$/, ''),
    rowDoses,
    colDoses,
    plates,
    activePlate: 0,
    blankMode: cfg.lastColIsBlank && totalCols >= 3 ? 'row' : (cur.blankMode === 'row' ? 'none' : cur.blankMode),
  }
}
