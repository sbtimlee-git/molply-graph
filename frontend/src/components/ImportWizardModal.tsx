import { useEffect, useMemo, useRef, useState } from 'react'
import { FORMAT_LABELS, TABLE_LABELS, type TableFormat, type TableType } from '../project'
import {
  colLetter, formatRect, normalizeRect,
  type CellRect, type EditorImportConfig, type ParsedWorkbook, type SynergyImportConfig,
} from '../engine/spreadsheetImport'

interface BaseProps {
  workbook: ParsedWorkbook
  onCancel: () => void
}

interface EditorModeProps extends BaseProps {
  mode: 'editor'
  onConfirmEditor: (cfg: EditorImportConfig) => void
}

interface SynergyModeProps extends BaseProps {
  mode: 'synergy'
  onConfirmSynergy: (cfg: SynergyImportConfig) => void
}

type Props = EditorModeProps | SynergyModeProps

export function ImportWizardModal(props: Props) {
  const { workbook, mode, onCancel } = props

  const firstValidSheetIdx = useMemo(() => {
    const idx = workbook.sheets.findIndex((s) => s.detected !== null)
    return idx >= 0 ? idx : 0
  }, [workbook])

  // Currently previewed sheet
  const [previewIdx, setPreviewIdx] = useState(firstValidSheetIdx)
  const sheet = workbook.sheets[previewIdx] ?? workbook.sheets[0]

  // Selected rectangular region (0-indexed inclusive)
  const defaultRectFor = (idx: number): CellRect => {
    const sh = workbook.sheets[idx]
    if (sh?.detected) return sh.detected.rect
    return { r1: 0, c1: 0, r2: Math.max(0, (sh?.nRows ?? 1) - 1), c2: Math.max(0, (sh?.nCols ?? 1) - 1) }
  }
  const [rect, setRect] = useState<CellRect>(() => defaultRectFor(firstValidSheetIdx))
  const [dragging, setDragging] = useState(false)
  const anchorRef = useRef<{ r: number; c: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Editor-specific options
  const [tableType, setTableType] = useState<TableType>('xy')
  const [format, setFormat] = useState<TableFormat>('replicates')
  const [replicates, setReplicates] = useState(1)
  const [groups, setGroups] = useState(1)
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(false)
  const [firstColIsX, setFirstColIsX] = useState(true)

  // Synergy-specific options
  const nonEmptyIndices = useMemo(
    () => workbook.sheets.map((s, i) => (s.detected ? i : -1)).filter((i) => i >= 0),
    [workbook],
  )
  const [selectedSheets, setSelectedSheets] = useState<number[]>(() =>
    nonEmptyIndices.length ? nonEmptyIndices : [0],
  )
  const [lastColIsBlank, setLastColIsBlank] = useState<boolean>(
    () => workbook.sheets[firstValidSheetIdx]?.detected?.hasBlankCol ?? false,
  )
  const [useAboveRowAsColDoses, setUseAboveRowAsColDoses] = useState<boolean>(
    () => workbook.sheets[firstValidSheetIdx]?.detected?.hasDoseHeaders ?? false,
  )
  const [useLeftColAsRowDoses, setUseLeftColAsRowDoses] = useState<boolean>(false)

  // Sync rect & smart defaults when switching preview sheet (in editor mode)
  const selectPreviewSheet = (idx: number) => {
    setPreviewIdx(idx)
    const sh = workbook.sheets[idx]
    if (mode === 'editor') {
      const nextRect = defaultRectFor(idx)
      setRect(nextRect)
      setFirstColIsX(!(sh?.detected?.isPlateReader))
      setFirstRowIsHeader(false)
    }
  }

  // Keep groups synced with selected region width in Editor mode
  const normRect = useMemo(
    () => normalizeRect(rect, Math.max(1, sheet?.nRows ?? 1), Math.max(1, sheet?.nCols ?? 1)),
    [rect, sheet],
  )
  const selRows = normRect.r2 - normRect.r1 + 1
  const selCols = normRect.c2 - normRect.c1 + 1

  useEffect(() => {
    if (mode !== 'editor') return
    const yCols = Math.max(1, selCols - (firstColIsX ? 1 : 0))
    const k = format === 'replicates' ? Math.max(1, replicates) : 3
    setGroups(Math.max(1, Math.ceil(yCols / k)))
  }, [mode, selCols, firstColIsX, format, replicates])

  // Auto-scroll preview table to the detected region on open or sheet switch
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const targetRow = Math.max(0, normRect.r1 - 2)
    el.scrollTop = targetRow * 26
  }, [previewIdx]) // eslint-disable-line react-hooks/exhaustive-deps

  // End drag anywhere on window
  useEffect(() => {
    if (!dragging) return
    const up = () => setDragging(false)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [dragging])

  // Escape closes modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const onCellMouseDown = (r: number, c: number, e: React.MouseEvent) => {
    e.preventDefault()
    if (e.shiftKey && anchorRef.current) {
      setRect({ r1: anchorRef.current.r, c1: anchorRef.current.c, r2: r, c2: c })
      return
    }
    anchorRef.current = { r, c }
    setRect({ r1: r, c1: c, r2: r, c2: c })
    setDragging(true)
  }

  const onCellMouseEnter = (r: number, c: number) => {
    if (!dragging || !anchorRef.current) return
    setRect({ r1: anchorRef.current.r, c1: anchorRef.current.c, r2: r, c2: c })
  }

  const toggleSynergySheet = (idx: number) => {
    setSelectedSheets((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b),
    )
    setPreviewIdx(idx)
  }

  const handleConfirm = () => {
    if (mode === 'editor') {
      props.onConfirmEditor({
        sheetIndex: previewIdx,
        rect: normRect,
        tableType,
        format,
        groups: Math.max(1, groups),
        replicates: format === 'replicates' ? Math.max(1, replicates) : 3,
        firstRowIsHeader,
        firstColIsX: tableType === 'column' ? false : firstColIsX,
      })
    } else {
      props.onConfirmSynergy({
        sheetIndices: selectedSheets,
        rect: normRect,
        lastColIsBlank,
        useAboveRowAsColDoses,
        useLeftColAsRowDoses,
      })
    }
  }

  // Cap preview display at 120 rows × 32 cols for instant rendering
  const dispRows = Math.min(sheet?.nRows ?? 0, Math.max(60, normRect.r2 + 8), 120)
  const dispCols = Math.min(sheet?.nCols ?? 0, Math.max(16, normRect.c2 + 4), 32)

  const synDataCols = lastColIsBlank && selCols >= 3 ? selCols - 1 : selCols

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="import-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="import-modal-head">
          <div>
            <h3>{mode === 'synergy' ? 'Synergy Data Import' : 'Spreadsheet Data Import'}</h3>
            <span className="import-file-pill">{workbook.fileName}</span>
            <span className="import-range-pill">
              Range: <b>{formatRect(normRect)}</b> ({selRows} rows × {selCols} cols)
            </span>
          </div>
          <button type="button" className="modal-close" onClick={onCancel} aria-label="Close">×</button>
        </div>

        {/* Step 1: Sheet selection */}
        <div className="import-section">
          <div className="import-section-head">
            <strong>
              {mode === 'synergy'
                ? `1. Replicate로 불러올 시트 선택 (${selectedSheets.length}개 선택됨 → ${selectedSheets.length} Replicates)`
                : '1. 불러올 시트 선택'}
            </strong>
            {mode === 'synergy' && (
              <div className="import-quick-btns">
                <button type="button" onClick={() => setSelectedSheets(nonEmptyIndices)}>All non-empty</button>
                <button type="button" onClick={() => setSelectedSheets([])}>Clear</button>
              </div>
            )}
          </div>
          <div className="sheet-pills">
            {workbook.sheets.map((sh, idx) => {
              const empty = sh.nRows === 0 || sh.nCols === 0
              const label = sh.note ? `${sh.name} (${sh.note})` : sh.name
              if (mode === 'synergy') {
                const checked = selectedSheets.includes(idx)
                return (
                  <div key={idx} className={`sheet-pill ${checked ? 'selected' : ''} ${previewIdx === idx ? 'previewing' : ''} ${empty ? 'empty' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={empty}
                      onChange={() => toggleSynergySheet(idx)}
                      aria-label={`Select ${label}`}
                    />
                    <button type="button" onClick={() => setPreviewIdx(idx)} title="Click to preview this sheet">
                      {label}
                      {empty && <small> (empty)</small>}
                    </button>
                  </div>
                )
              }
              return (
                <button
                  key={idx}
                  type="button"
                  disabled={empty}
                  className={`sheet-pill-btn ${previewIdx === idx ? 'active' : ''} ${empty ? 'empty' : ''}`}
                  onClick={() => selectPreviewSheet(idx)}
                >
                  {label}
                  {empty && <small> (empty)</small>}
                </button>
              )
            })}
          </div>
        </div>

        {/* Step 2: Format / Options */}
        {mode === 'editor' ? (
          <div className="import-section import-opts">
            <strong>2. Input Data 형식 확인</strong>
            <div className="import-opts-row">
              <label>
                Table type
                <select
                  value={tableType}
                  onChange={(e) => {
                    const next = e.target.value as TableType
                    setTableType(next)
                    if (next === 'column') setFirstColIsX(false)
                  }}
                >
                  {(Object.keys(TABLE_LABELS) as TableType[]).map((t) => (
                    <option key={t} value={t}>{TABLE_LABELS[t]}</option>
                  ))}
                </select>
              </label>
              <label>
                Data set format
                <select value={format} onChange={(e) => setFormat(e.target.value as TableFormat)}>
                  {(Object.keys(FORMAT_LABELS) as TableFormat[]).map((f) => (
                    <option key={f} value={f}>{FORMAT_LABELS[f]}</option>
                  ))}
                </select>
              </label>
              <label>
                Data sets
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={groups}
                  onChange={(e) => setGroups(Math.max(1, +e.target.value || 1))}
                  style={{ width: 60 }}
                />
              </label>
              <label>
                Cols / set
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={format === 'replicates' ? replicates : 3}
                  disabled={format !== 'replicates'}
                  onChange={(e) => setReplicates(Math.max(1, +e.target.value || 1))}
                  style={{ width: 60 }}
                />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={firstRowIsHeader}
                  onChange={(e) => setFirstRowIsHeader(e.target.checked)}
                />
                First row = header
              </label>
              {tableType !== 'column' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={firstColIsX}
                    onChange={(e) => setFirstColIsX(e.target.checked)}
                  />
                  First col = {tableType === 'xy' ? 'X' : 'Row title'}
                </label>
              )}
            </div>
          </div>
        ) : (
          <div className="import-section import-opts">
            <strong>2. Synergy 데이터 영역 옵션</strong>
            <div className="import-opts-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={lastColIsBlank}
                  onChange={(e) => setLastColIsBlank(e.target.checked)}
                />
                마지막 열을 Blank로 사용 ({lastColIsBlank && selCols >= 3 ? `${selRows}×${synDataCols} + Blank` : `${selRows}×${selCols}`})
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={useAboveRowAsColDoses}
                  onChange={(e) => setUseAboveRowAsColDoses(e.target.checked)}
                />
                선택 영역 바로 위 행을 Col 농도로 사용
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={useLeftColAsRowDoses}
                  onChange={(e) => setUseLeftColAsRowDoses(e.target.checked)}
                />
                선택 영역 바로 왼쪽 열을 Row 농도로 사용
              </label>
            </div>
          </div>
        )}

        {/* Step 3: Interactive Preview Grid */}
        <div className="import-section import-preview-sec">
          <div className="import-section-head">
            <strong>
              3. 데이터 영역 미리보기 — <code>{sheet?.name}</code>
              <small style={{ fontWeight: 400, color: '#64748b', marginLeft: 8 }}>
                (드래그하거나 Shift+클릭으로 영역을 직접 변경할 수 있습니다)
              </small>
            </strong>
            <button
              type="button"
              onClick={() => {
                setRect(defaultRectFor(previewIdx))
                if (mode === 'synergy') setLastColIsBlank(sheet?.detected?.hasBlankCol ?? false)
              }}
            >
              Auto-detect
            </button>
          </div>

          <div ref={scrollRef} className="preview-grid-wrap">
            {sheet && sheet.nRows > 0 ? (
              <table className="preview-grid">
                <thead>
                  <tr>
                    <th className="pg-rn" />
                    {Array.from({ length: dispCols }, (_, c) => (
                      <th key={c} className={c >= normRect.c1 && c <= normRect.c2 ? 'pg-hdr-sel' : ''}>
                        {colLetter(c)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: dispRows }, (_, r) => (
                    <tr key={r}>
                      <td className={`pg-rn ${r >= normRect.r1 && r <= normRect.r2 ? 'pg-hdr-sel' : ''}`}>
                        {r + 1}
                      </td>
                      {Array.from({ length: dispCols }, (_, c) => {
                        const inSel = r >= normRect.r1 && r <= normRect.r2 && c >= normRect.c1 && c <= normRect.c2
                        const isBlankCell = inSel && mode === 'synergy' && lastColIsBlank && selCols >= 3 && c === normRect.c2
                        const isHdrCell = inSel && mode === 'editor' && firstRowIsHeader && r === normRect.r1
                        const isXCell = inSel && !isHdrCell && mode === 'editor' && tableType !== 'column' && firstColIsX && c === normRect.c1
                        const cls = isBlankCell
                          ? 'pg-blank'
                          : isHdrCell
                            ? 'pg-header'
                            : isXCell
                              ? 'pg-xcol'
                              : inSel
                                ? 'pg-sel'
                                : ''
                        const val = sheet.grid[r]?.[c] ?? ''
                        return (
                          <td
                            key={c}
                            className={cls}
                            title={val}
                            onMouseDown={(e) => onCellMouseDown(r, c, e)}
                            onMouseEnter={() => onCellMouseEnter(r, c)}
                          >
                            {val}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty" style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
                빈 시트입니다. 다른 시트를 선택하세요.
              </div>
            )}
          </div>
          <div className="preview-legend">
            <span><i className="leg-box leg-data" /> Data</span>
            {mode === 'synergy' && lastColIsBlank && selCols >= 3 && (
              <span><i className="leg-box leg-blank" /> Blank column</span>
            )}
            {mode === 'editor' && firstRowIsHeader && (
              <span><i className="leg-box leg-hdr" /> Header row</span>
            )}
            {mode === 'editor' && tableType !== 'column' && firstColIsX && (
              <span><i className="leg-box leg-x" /> {tableType === 'xy' ? 'X column' : 'Row title'}</span>
            )}
          </div>
        </div>

        <div className="import-modal-foot">
          <button type="button" onClick={onCancel}>취소</button>
          <button
            type="button"
            className="primary"
            disabled={mode === 'synergy' ? selectedSheets.length === 0 : !sheet || sheet.nRows === 0}
            onClick={handleConfirm}
          >
            {mode === 'synergy'
              ? `확인 (${selectedSheets.length}개 Replicate 적용)`
              : '확인 및 데이터 적용'}
          </button>
        </div>
      </div>
    </div>
  )
}
