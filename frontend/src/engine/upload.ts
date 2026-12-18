// Native CSV/TSV parser + lazy SheetJS (.xlsx/.xls) reader.
import type { Grid, Num } from '../api'

function parseCsvText(text: string): string[][] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim().length > 0)
  if (lines.length === 0) return []
  // Sniff delimiter from first line
  const first = lines[0]
  const delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',')
  return lines.map((line) => {
    const out: string[] = []
    let cur = '', inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++ }
        else inQ = !inQ
      } else if (ch === delim && !inQ) {
        out.push(cur.trim()); cur = ''
      } else {
        cur += ch
      }
    }
    out.push(cur.trim())
    return out
  })
}

function toNum(v: unknown): Num {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' && v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export async function parseUploadFile(file: File): Promise<Grid> {
  if (/\.xls[xm]?$/i.test(file.name)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const sheet = wb.Sheets[wb.SheetNames[0]]
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const nonEmpty = aoa.filter((r) => r.some((c) => String(c ?? '').trim() !== ''))
    if (nonEmpty.length === 0) throw new Error('Spreadsheet is empty')
    const columns = nonEmpty[0].map((c, i) => String(c ?? '').trim() || `Col ${i + 1}`)
    const rows = nonEmpty.slice(1).map((r) => columns.map((_, j) => toNum(r[j])))
    return { columns, rows }
  }
  const table = parseCsvText(await file.text())
  if (table.length === 0) throw new Error('File is empty')
  const columns = table[0].map((c, i) => c || `Col ${i + 1}`)
  const rows = table.slice(1).map((r) => columns.map((_, j) => toNum(r[j])))
  return { columns, rows }
}
