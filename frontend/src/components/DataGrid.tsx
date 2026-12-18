import { useRef, type ClipboardEvent } from 'react'
import { colIndex, defaultGroupName, subcolCount, subcolLabels, type Project } from '../project'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'

interface Props {
  project: Project
  onChange: (p: Project) => void
  onPasteBlock?: (text: string) => void
}

/**
 * Prism-style XY data table: an X column plus one header block per data set,
 * each with fixed sub-columns (Y1…Yn, or Mean/SD/N). Right-click a value to
 * exclude/include it.
 */
export function DataGrid({ project: p, onChange, onPasteBlock }: Props) {
  const { t } = useI18n()
  const tableRef = useRef<HTMLTableElement>(null)
  const excluded = new Set(p.excluded)
  const k = subcolCount(p)
  const labels = subcolLabels(p)
  const width = 1 + p.groups.length * k
  const column = p.tableType === 'column'
  const grouped = p.tableType === 'grouped'
  const showSub = !(column && p.format === 'replicates')

  const setCell = (r: number, c: number, v: string) => {
    const rows = p.rows.map((row) => [...row])
    rows[r][c] = v
    onChange({ ...p, rows })
  }

  const setGroupName = (g: number, name: string) => {
    const groups = [...p.groups]
    groups[g] = name
    onChange({ ...p, groups })
  }

  const toggleExclude = (r: number, c: number) => {
    const key = `${r}:${c}`
    const next = new Set(excluded)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onChange({ ...p, excluded: [...next] })
  }

  const addRow = () => onChange({ ...p, rows: [...p.rows, Array(width).fill('')] })
  const removeRow = () => p.rows.length > 1 && onChange({ ...p, rows: p.rows.slice(0, -1) })

  // Paste a block copied from Excel/Sheets (tab-separated) starting at (r, c).
  // For 2D blocks (≥2 rows × ≥2 cols), opens the preview modal so the user can verify region, format & Blank.
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, r: number, c: number) => {
    const text = e.clipboardData.getData('text').replace(/\r/g, '')
    if (!/[\t\n]/.test(text.trim())) return
    e.preventDefault()
    const block = text.replace(/\n$/, '').split('\n').map((l) => l.split('\t'))
    const maxCols = Math.max(...block.map((l) => l.length))
    if (onPasteBlock && block.length >= 2 && maxCols >= 2) {
      onPasteBlock(text)
      return
    }
    const neededWidth = c + maxCols
    const neededRows = r + block.length
    const tableEmpty = p.rows.every((row) => row.every((v) => !v || !v.trim()))
    const atOrigin = r === 0 && (c === 0 || (column && c === 1))

    let nextGroups = [...p.groups]
    const targetGroups = Math.max(1, Math.ceil((neededWidth - 1) / k))
    if (tableEmpty && atOrigin) {
      nextGroups = Array.from({ length: targetGroups }, (_, g) => p.groups[g] ?? defaultGroupName(g))
    } else if (targetGroups > nextGroups.length) {
      while (nextGroups.length < targetGroups) nextGroups.push(defaultGroupName(nextGroups.length))
    }
    const newWidth = 1 + nextGroups.length * k
    const targetRows = tableEmpty && atOrigin ? Math.max(1, neededRows) : Math.max(p.rows.length, neededRows)

    const rows = Array.from({ length: targetRows }, (_, ri) => {
      const old = p.rows[ri] ?? []
      return Array.from({ length: newWidth }, (_, ci) => old[ci] ?? '')
    })
    block.forEach((line, i) =>
      line.forEach((v, j) => {
        rows[r + i][c + j] = v.trim()
      }),
    )
    onChange({ ...p, groups: nextGroups, rows })
  }

  const cellInput = (r: number, c: number, isX: boolean) => {
    const ex = excluded.has(`${r}:${c}`)
    return (
      <td key={c} className={`${isX ? 'xcol' : ''} ${ex ? 'excluded' : ''} ${!isX && (c - 1) % k === 0 ? 'setstart' : ''}`}>
        <input
          data-nav={`${r}:${c}`}
          value={p.rows[r][c] ?? ''}
          onChange={(e) => setCell(r, c, e.target.value)}
          onPaste={(e) => onPaste(e, r, c)}
          onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, c)}
          onContextMenu={(e) => {
            if (isX) return
            e.preventDefault()
            toggleExclude(r, c)
          }}
          title={ex ? 'Excluded — right-click to include' : undefined}
        />
      </td>
    )
  }

  return (
    <div className="grid-wrap">
      <table ref={tableRef} className="grid">
        <thead>
          <tr>
            <th className="rownum" rowSpan={showSub ? 2 : 1} />
            {!column && (
              <th className="xcol" rowSpan={2}>
                <input value={p.xTitle} onChange={(e) => onChange({ ...p, xTitle: e.target.value })}
                  title={grouped ? 'Row factor name' : 'X column title'} />
                <span className="sub">{grouped ? 'Row label' : 'X'}</span>
              </th>
            )}
            {p.groups.map((name, g) => (
              <th key={g} colSpan={k} className="setstart sethead">
                <input value={name} placeholder={defaultGroupName(g)} onChange={(e) => setGroupName(g, e.target.value)}
                  title={column ? 'Group name' : 'Data set name'} />
              </th>
            ))}
          </tr>
          {showSub && <tr className="subhead">
            {p.groups.map((_, g) =>
              labels.map((l, s) => (
                <th key={`${g}-${s}`} className={s === 0 ? 'setstart' : ''}>{l}</th>
              )),
            )}
          </tr>}
        </thead>
        <tbody>
          {p.rows.map((_, r) => (
            <tr key={r}>
              <td className="rownum">{r + 1}</td>
              {!column && cellInput(r, 0, true)}
              {p.groups.map((_, g) => labels.map((_, s) => cellInput(r, colIndex(p, g, s), false)))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid-actions">
        <button onClick={addRow}>+ Row</button>
        <button onClick={removeRow}>− Row</button>
        <span className="hint">{t('pasteHintEditor')}</span>
      </div>
    </div>
  )
}
