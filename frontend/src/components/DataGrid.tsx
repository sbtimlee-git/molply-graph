import { useMemo, useRef, type ClipboardEvent } from 'react'
import {
  colIndex, computeEditorDerivedRows, defaultGroupName, resolveEditorPctRefRow, subcolCount, subcolLabels,
  type EditorBlankMode, type EditorDataMode, type Project,
} from '../project'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'

interface Props {
  project: Project
  onChange: (p: Project) => void
  onPasteBlock?: (text: string) => void
}

/**
 * Prism-style XY/Column/Grouped data table with optional rightmost Blank column
 * and non-destructive Raw+Blank -> Blank Sub. -> % preprocessing tabs.
 */
export function DataGrid({ project: p, onChange, onPasteBlock }: Props) {
  const { t, lang } = useI18n()
  const tableRef = useRef<HTMLTableElement>(null)
  const excluded = new Set(p.excluded)
  const k = subcolCount(p)
  const labels = subcolLabels(p)
  const width = 1 + p.groups.length * k
  const column = p.tableType === 'column'
  const grouped = p.tableType === 'grouped'
  const showSub = !(column && p.format === 'replicates')

  const blankMode: EditorBlankMode = p.blankMode ?? 'none'
  const dataMode: EditorDataMode = p.editorDataMode ?? 'raw'
  const showBlankCol = blankMode !== 'none'

  const derivedRows = useMemo(
    () => (dataMode === 'raw' ? p.rows : computeEditorDerivedRows(p, dataMode)),
    [p, dataMode],
  )
  const pctRef = useMemo(
    () => (dataMode === 'pct' ? resolveEditorPctRefRow(p) : { autoRow: 0, activeRow: 0 }),
    [p, dataMode],
  )

  const setCell = (r: number, c: number, v: string) => {
    const rows = p.rows.map((row) => [...row])
    rows[r][c] = v
    onChange({ ...p, rows })
  }

  const setBlankCell = (r: number, v: string) => {
    const blanks = Array.from({ length: p.rows.length }, (_, i) => (i === r ? v : (p.blanks?.[i] ?? '')))
    onChange({ ...p, blanks })
  }

  const setBlankMode = (nextMode: EditorBlankMode) => {
    const blanks = nextMode === 'none'
      ? p.blanks
      : Array.from({ length: p.rows.length }, (_, i) => p.blanks?.[i] ?? '')
    onChange({ ...p, blankMode: nextMode, blanks })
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

  const addRow = () => onChange({
    ...p,
    rows: [...p.rows, Array(width).fill('')],
    blanks: showBlankCol ? [...Array.from({ length: p.rows.length }, (_, i) => p.blanks?.[i] ?? ''), ''] : p.blanks,
  })
  const removeRow = () => p.rows.length > 1 && onChange({
    ...p,
    rows: p.rows.slice(0, -1),
    blanks: p.blanks ? p.blanks.slice(0, -1) : undefined,
  })

  // Paste a block copied from Excel/Sheets (tab-separated) starting at (r, c).
  // For 2D blocks (≥2 rows × ≥2 cols), opens the preview modal so the user can verify region, transpose & Blank.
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
    if (dataMode !== 'raw') {
      return (
        <td
          key={c}
          className={`${isX ? 'xcol' : ''} ${ex ? 'excluded' : ''} ${!isX && (c - 1) % k === 0 ? 'setstart' : ''} readonly-cell`}
          onContextMenu={(e) => {
            if (isX) return
            e.preventDefault()
            toggleExclude(r, c)
          }}
          title={!isX ? (ex ? (lang === 'kr' ? '제외됨 — 우클릭으로 다시 포함' : 'Excluded — right-click to include') : (lang === 'kr' ? '우클릭으로 튀는 값 제외' : 'Right-click to exclude outlier')) : undefined}
        >
          <span>{derivedRows[r]?.[c] ?? ''}</span>
        </td>
      )
    }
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
      <div className="editor-step-bar">
        <div className="step-tabs" style={{ marginBottom: 0 }}>
          {([
            ['raw', showBlankCol ? '1. Raw + Blank' : '1. Raw'],
            ['blank_sub', '2. Blank Sub.'],
            ['pct', '3. %'],
          ] as [EditorDataMode, string][]).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={dataMode === id ? 'active' : ''}
              onClick={() => onChange({ ...p, editorDataMode: id })}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          {dataMode === 'pct' && (<>
            <label className="editor-blank-sel" title={lang === 'kr' ? '% 정규화(100%) 기준 행 선택' : 'Select baseline row for 100% normalization'}>
              {lang === 'kr' ? '100% 기준' : '100% ref'}
              <select
                value={typeof p.pctRefRow === 'number' ? String(p.pctRefRow) : 'auto'}
                onChange={(e) => {
                  const v = e.target.value
                  onChange({ ...p, pctRefRow: v === 'auto' ? 'auto' : Number(v) })
                }}
              >
                <option value="auto">
                  {lang === 'kr' ? `자동 (Row ${pctRef.autoRow + 1})` : `Auto (Row ${pctRef.autoRow + 1})`}
                </option>
                {p.rows.map((row, ri) => {
                  const xTxt = !column && row[0]?.trim() ? ` (${row[0].trim()})` : ''
                  return (
                    <option key={ri} value={String(ri)}>
                      Row {ri + 1}{xTxt}
                    </option>
                  )
                })}
              </select>
            </label>
            <label className="editor-blank-sel" title={lang === 'kr' ? '열별(각 열 기준 행 = 100%) 또는 세트 평균 기준 선택' : 'Normalize each column individually or by data-set mean'}>
              <select
                value={p.pctNormScope ?? 'col'}
                onChange={(e) => onChange({ ...p, pctNormScope: e.target.value as 'col' | 'group' })}
              >
                <option value="col">{lang === 'kr' ? '열별 (각 100%)' : 'Per column (100%)'}</option>
                <option value="group">{lang === 'kr' ? '세트 평균 (100%)' : 'Group mean (100%)'}</option>
              </select>
            </label>
          </>)}
          <label className="editor-blank-sel">
            Blank
            <select value={blankMode} onChange={(e) => setBlankMode(e.target.value as EditorBlankMode)}>
              <option value="none">{lang === 'kr' ? '없음' : 'None'}</option>
              <option value="row">{lang === 'kr' ? '행별 Blank 열' : 'Per-row col'}</option>
              <option value="mean">{lang === 'kr' ? 'Blank 평균' : 'Mean of blanks'}</option>
            </select>
          </label>
        </div>
      </div>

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
            {showBlankCol && dataMode === 'raw' && (
              <th className="blank-hd setstart" rowSpan={showSub ? 2 : 1}>blank</th>
            )}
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
          {p.rows.map((_, r) => {
            const isRef = dataMode === 'pct' && r === pctRef.activeRow
            return (
              <tr key={r} className={isRef ? 'ref-row' : undefined}>
                <td className="rownum" title={isRef ? '100% baseline row' : undefined}>
                  {r + 1}{isRef ? ' ★' : ''}
                </td>
                {!column && cellInput(r, 0, true)}
                {p.groups.map((_, g) => labels.map((_, s) => cellInput(r, colIndex(p, g, s), false)))}
                {showBlankCol && dataMode === 'raw' && (
                  <td className="blank-cell setstart">
                    <input
                      data-nav={`${r}:${width}`}
                      value={p.blanks?.[r] ?? ''}
                      placeholder="blank"
                      onChange={(e) => setBlankCell(r, e.target.value)}
                      onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, width)}
                    />
                  </td>
                )}
              </tr>
            )
          })}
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
