import { useEffect, useMemo, useRef, useState } from 'react'
import { FORMAT_LABELS, TABLE_LABELS, type TableFormat, type TableType } from '../project'
import { useI18n } from '../i18n'
import {
  colLetter, formatRect, normalizeRect,
  type BlankSelection, type CellRect, type EditorImportConfig, type ParsedWorkbook, type SynergyImportConfig,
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
  targetPlateIndex?: number
  targetPlateName?: string
  onConfirmSynergy: (cfg: SynergyImportConfig) => void
}

type Props = EditorModeProps | SynergyModeProps

export function ImportWizardModal(props: Props) {
  const { workbook, mode, onCancel } = props
  const { t, lang } = useI18n()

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
  const defaultBlankFor = (idx: number): BlankSelection =>
    workbook.sheets[idx]?.detected?.blank ?? { kind: 'none' }

  const [rect, setRect] = useState<CellRect>(() => defaultRectFor(firstValidSheetIdx))
  const [blank, setBlank] = useState<BlankSelection>(() => defaultBlankFor(firstValidSheetIdx))
  const [rectEdited, setRectEdited] = useState(false)
  const [blankEdited, setBlankEdited] = useState(false)
  const [transpose, setTranspose] = useState(false)
  const [dragging, setDragging] = useState(false)
  const anchorRef = useRef<{ r: number; c: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Editor-specific options
  const [tableType, setTableType] = useState<TableType>('xy')
  const [format, setFormat] = useState<TableFormat>('replicates')
  const [replicates, setReplicates] = useState(1)
  const [groups, setGroups] = useState(1)
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(false)
  const [firstColIsX, setFirstColIsX] = useState(
    () => !(workbook.sheets[firstValidSheetIdx]?.detected?.isPlateReader),
  )

  // Multi-sheet selection (used for BOTH Table/editor and Matrix/synergy)
  const nonEmptyIndices = useMemo(
    () => workbook.sheets.map((s, i) => (s.detected ? i : -1)).filter((i) => i >= 0),
    [workbook],
  )
  const [selectedSheets, setSelectedSheets] = useState<number[]>(() =>
    nonEmptyIndices.length ? nonEmptyIndices : [0],
  )
  const [useAboveRowAsColDoses, setUseAboveRowAsColDoses] = useState<boolean>(
    () => workbook.sheets[firstValidSheetIdx]?.detected?.hasDoseHeaders ?? false,
  )
  const [useLeftColAsRowDoses, setUseLeftColAsRowDoses] = useState<boolean>(false)

  const selectPreviewSheet = (idx: number) => {
    setPreviewIdx(idx)
    const sh = workbook.sheets[idx]
    if (mode === 'editor' && !rectEdited) {
      setRect(defaultRectFor(idx))
    }
    if (mode === 'editor' && !blankEdited) {
      setBlank(defaultBlankFor(idx))
    }
    if (mode === 'editor') {
      setFirstColIsX(!(sh?.detected?.isPlateReader))
    }
  }

  const normRect = useMemo(
    () => normalizeRect(rect, Math.max(1, sheet?.nRows ?? 1), Math.max(1, sheet?.nCols ?? 1)),
    [rect, sheet],
  )
  const selRows = normRect.r2 - normRect.r1 + 1
  const selCols = normRect.c2 - normRect.c1 + 1

  const blankInsideCols = blank.kind === 'col' && blank.index >= normRect.c1 && blank.index <= normRect.c2 ? 1 : 0
  const blankInsideRows = blank.kind === 'row' && blank.index >= normRect.r1 && blank.index <= normRect.r2 ? 1 : 0
  const rawDataRows = Math.max(1, selRows - blankInsideRows)
  const rawDataCols = Math.max(1, selCols - blankInsideCols)
  const effDataRows = transpose ? rawDataCols : rawDataRows
  const effDataCols = transpose ? rawDataRows : rawDataCols

  // Keep Editor groups synced with effective data width (respecting transpose)
  useEffect(() => {
    if (mode !== 'editor') return
    const yCols = Math.max(1, effDataCols - (tableType !== 'column' && firstColIsX ? 1 : 0))
    const k = format === 'replicates' ? Math.max(1, replicates) : 3
    setGroups(Math.max(1, Math.ceil(yCols / k)))
  }, [mode, effDataCols, tableType, firstColIsX, format, replicates])

  // Auto-scroll preview table to the detected region on open or sheet switch
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const targetRow = Math.max(0, normRect.r1 - 2)
    el.scrollTop = targetRow * 26
  }, [previewIdx]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dragging) return
    const up = () => setDragging(false)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [dragging])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const onCellMouseDown = (r: number, c: number, e: React.MouseEvent) => {
    e.preventDefault()
    setRectEdited(true)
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

  const toggleBlankCol = (c: number) => {
    setBlankEdited(true)
    setBlank((prev) => (prev.kind === 'col' && prev.index === c ? { kind: 'none' } : { kind: 'col', index: c }))
  }
  const toggleBlankRow = (r: number) => {
    setBlankEdited(true)
    setBlank((prev) => (prev.kind === 'row' && prev.index === r ? { kind: 'none' } : { kind: 'row', index: r }))
  }

  const toggleSelectedSheet = (idx: number) => {
    setSelectedSheets((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b),
    )
    selectPreviewSheet(idx)
  }

  const dispRows = Math.min(sheet?.nRows ?? 0, Math.max(60, normRect.r2 + 8), 120)
  const dispCols = Math.min(sheet?.nCols ?? 0, Math.max(16, normRect.c2 + 4), 32)
  const multiSheet = workbook.sheets.length > 1

  const handleConfirm = () => {
    if (mode === 'editor') {
      props.onConfirmEditor({
        sheetIndex: previewIdx,
        sheetIndices: multiSheet ? selectedSheets : [previewIdx],
        useAutoRectPerSheet: !rectEdited,
        useAutoBlankPerSheet: !blankEdited,
        rect: normRect,
        blank,
        transpose,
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
        blank,
        transpose,
        useAboveRowAsColDoses,
        useLeftColAsRowDoses,
        targetPlateIndex: props.targetPlateIndex,
      })
    }
  }

  const blankSummary =
    blank.kind === 'col' ? `Col ${colLetter(blank.index)}`
      : blank.kind === 'row' ? `Row ${blank.index + 1}`
        : 'None'

  const isTargetPlate = mode === 'synergy' && props.targetPlateIndex !== undefined && !multiSheet

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="import-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="import-modal-head">
          <div>
            <h3>{mode === 'synergy' ? t('importTitleSynergy') : t('importTitleEditor')}</h3>
            <span className="import-file-pill">{workbook.fileName}</span>
            <span className="import-range-pill">
              Range: <b>{formatRect(normRect)}</b> ({effDataRows}×{effDataCols}
              {blank.kind !== 'none' ? ` + Blank ${blankSummary}` : ''}
              {transpose ? ' · Transposed' : ''})
            </span>
          </div>
          <button type="button" className="modal-close" onClick={onCancel} aria-label="Close">×</button>
        </div>

        {/* Step 1: Multi-sheet selection (shown whenever workbook has > 1 sheet, for BOTH Table and Matrix) */}
        {multiSheet && (
          <div className="import-section">
            <div className="import-section-head">
              <strong>
                {mode === 'synergy'
                  ? (lang === 'kr'
                    ? `1. Replicate로 불러올 시트 선택 (${selectedSheets.length}개 선택됨 → ${selectedSheets.length} Replicates)`
                    : `1. Select sheets for replicates (${selectedSheets.length} selected → ${selectedSheets.length} Replicates)`)
                  : (lang === 'kr'
                    ? `1. 불러올 데이터 시트 선택 (${selectedSheets.length}개 선택됨 → 좌측 목록에 추가)`
                    : `1. Select data sheets to import (${selectedSheets.length} selected → added to sidebar)`)}
              </strong>
              <div className="import-quick-btns">
                <button type="button" onClick={() => setSelectedSheets(nonEmptyIndices)}>{t('allNonEmpty')}</button>
                <button type="button" onClick={() => setSelectedSheets([])}>{t('clear')}</button>
              </div>
            </div>
            <div className="sheet-pills">
              {workbook.sheets.map((sh, idx) => {
                const empty = sh.nRows === 0 || sh.nCols === 0
                const label = sh.note ? `${sh.name} (${sh.note})` : sh.name
                const checked = selectedSheets.includes(idx)
                return (
                  <div key={idx} className={`sheet-pill ${checked ? 'selected' : ''} ${previewIdx === idx ? 'previewing' : ''} ${empty ? 'empty' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={empty}
                      onChange={() => toggleSelectedSheet(idx)}
                      aria-label={`Select ${label}`}
                    />
                    <button type="button" onClick={() => selectPreviewSheet(idx)} title="Click to preview this sheet">
                      {label}
                      {empty && <small> (empty)</small>}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Step 2: Format / Options + Unified Blank Selector (both Editor & Synergy) */}
        <div className="import-section import-opts">
          <strong>
            {mode === 'editor'
              ? `${multiSheet ? '2. ' : ''}${t('editorFormatHead')}`
              : `${multiSheet ? '2. ' : ''}${t('synergyOptHead')}`}
          </strong>

          {mode === 'editor' ? (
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
                  {(Object.keys(TABLE_LABELS) as TableType[]).map((tKey) => (
                    <option key={tKey} value={tKey}>{TABLE_LABELS[tKey]}</option>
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
                  style={{ width: 58 }}
                />
              </label>
              <label>
                {transpose
                  ? (lang === 'kr' ? '세트당 행 수 (Rows/set)' : 'Rows / set')
                  : (lang === 'kr' ? '세트당 열 수 (Cols/set)' : 'Cols / set')}
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={format === 'replicates' ? replicates : 3}
                  disabled={format !== 'replicates'}
                  onChange={(e) => setReplicates(Math.max(1, +e.target.value || 1))}
                  style={{ width: 58 }}
                />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={firstRowIsHeader}
                  onChange={(e) => setFirstRowIsHeader(e.target.checked)}
                />
                {transpose ? 'First col = header' : 'First row = header'}
              </label>
              {tableType !== 'column' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={firstColIsX}
                    onChange={(e) => setFirstColIsX(e.target.checked)}
                  />
                  {transpose ? 'First row' : 'First col'} = {tableType === 'xy' ? 'X' : 'Row title'}
                </label>
              )}
            </div>
          ) : (
            <div className="import-opts-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={useAboveRowAsColDoses}
                  onChange={(e) => setUseAboveRowAsColDoses(e.target.checked)}
                />
                {t('useAboveColDoses')}
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={useLeftColAsRowDoses}
                  onChange={(e) => setUseLeftColAsRowDoses(e.target.checked)}
                />
                {t('useLeftRowDoses')}
              </label>
            </div>
          )}

          {/* Unified Blank row/column selector + Transpose for BOTH Editor & Synergy */}
          <div className="import-opts-row blank-row">
            <label className="check">
              <input
                type="checkbox"
                checked={transpose}
                onChange={(e) => setTranspose(e.target.checked)}
              />
              {lang === 'kr' ? 'Transpose (행↔열 전환)' : 'Transpose (swap rows ↔ cols)'}
            </label>
            <label>
              Blank
              <select
                value={blank.kind}
                onChange={(e) => {
                  setBlankEdited(true)
                  const k = e.target.value as BlankSelection['kind']
                  if (k === 'none') setBlank({ kind: 'none' })
                  else if (k === 'col') setBlank({ kind: 'col', index: normRect.c2 })
                  else setBlank({ kind: 'row', index: normRect.r2 })
                }}
              >
                <option value="none">{t('blankNone')}</option>
                <option value="col">{t('blankColOpt')}</option>
                <option value="row">{t('blankRowOpt')}</option>
              </select>
            </label>
            {blank.kind === 'col' && (
              <label>
                Blank Col
                <select
                  value={blank.index}
                  onChange={(e) => { setBlankEdited(true); setBlank({ kind: 'col', index: +e.target.value }) }}
                >
                  {Array.from({ length: Math.max(1, sheet?.nCols ?? 1) }, (_, c) => (
                    <option key={c} value={c}>Col {colLetter(c)}</option>
                  ))}
                </select>
              </label>
            )}
            {blank.kind === 'row' && (
              <label>
                Blank Row
                <select
                  value={blank.index}
                  onChange={(e) => { setBlankEdited(true); setBlank({ kind: 'row', index: +e.target.value }) }}
                >
                  {Array.from({ length: Math.max(1, sheet?.nRows ?? 1) }, (_, r) => (
                    <option key={r} value={r}>Row {r + 1}</option>
                  ))}
                </select>
              </label>
            )}
            <span className="blank-tip">{t('blankClickTip')}</span>
          </div>
        </div>

        {/* Step 3: Interactive Preview Grid */}
        <div className="import-section import-preview-sec">
          <div className="import-section-head">
            <strong>
              {multiSheet ? '3. ' : ''}{t('previewTitle')} — <code>{sheet?.name}</code>
              <small style={{ fontWeight: 400, color: '#64748b', marginLeft: 8 }}>
                {t('previewHint')}
              </small>
            </strong>
            <button
              type="button"
              onClick={() => {
                setRect(defaultRectFor(previewIdx))
                setBlank(defaultBlankFor(previewIdx))
                setRectEdited(false)
                setBlankEdited(false)
              }}
            >
              {t('autoDetect')}
            </button>
          </div>

          <div ref={scrollRef} className="preview-grid-wrap">
            {sheet && sheet.nRows > 0 ? (
              <table className="preview-grid">
                <thead>
                  <tr>
                    <th className="pg-rn" />
                    {Array.from({ length: dispCols }, (_, c) => {
                      const isBlankCol = blank.kind === 'col' && blank.index === c
                      const inCol = c >= normRect.c1 && c <= normRect.c2
                      return (
                        <th
                          key={c}
                          className={`pg-clickable ${isBlankCol ? 'pg-hdr-blank' : inCol ? 'pg-hdr-sel' : ''}`}
                          title={lang === 'kr' ? '클릭하여 Blank 열로 지정/해제' : 'Click to toggle Blank column'}
                          onClick={() => toggleBlankCol(c)}
                        >
                          {colLetter(c)}{isBlankCol ? ' · Blank' : ''}
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: dispRows }, (_, r) => {
                    const isBlankRow = blank.kind === 'row' && blank.index === r
                    const inRow = r >= normRect.r1 && r <= normRect.r2
                    return (
                      <tr key={r}>
                        <td
                          className={`pg-rn pg-clickable ${isBlankRow ? 'pg-hdr-blank' : inRow ? 'pg-hdr-sel' : ''}`}
                          title={lang === 'kr' ? '클릭하여 Blank 행으로 지정/해제' : 'Click to toggle Blank row'}
                          onClick={() => toggleBlankRow(r)}
                        >
                          {r + 1}{isBlankRow ? ' B' : ''}
                        </td>
                        {Array.from({ length: dispCols }, (_, c) => {
                          const inSel = inRow && c >= normRect.c1 && c <= normRect.c2
                          const isBlankCell =
                            (blank.kind === 'col' && c === blank.index && inRow) ||
                            (blank.kind === 'row' && r === blank.index && c >= normRect.c1 && c <= normRect.c2)
                          const isHdrCell =
                            inSel && !isBlankCell && mode === 'editor' && firstRowIsHeader &&
                            (transpose ? c === normRect.c1 : r === normRect.r1)
                          const isXCell =
                            inSel && !isBlankCell && !isHdrCell && mode === 'editor' && tableType !== 'column' && firstColIsX &&
                            (transpose ? r === normRect.r1 : c === normRect.c1)
                          let altGroup = false
                          if (inSel && !isBlankCell && !isHdrCell && !isXCell && mode === 'editor' && groups > 1) {
                            const kEff = format === 'replicates' ? Math.max(1, replicates) : 3
                            const xOff = tableType !== 'column' && firstColIsX ? 1 : 0
                            const axisPos = transpose ? (r - normRect.r1) : (c - normRect.c1)
                            const blankBefore =
                              transpose
                                ? (blank.kind === 'row' && blank.index >= normRect.r1 && blank.index < r ? 1 : 0)
                                : (blank.kind === 'col' && blank.index >= normRect.c1 && blank.index < c ? 1 : 0)
                            const gIdx = Math.floor(Math.max(0, axisPos - blankBefore - xOff) / kEff)
                            altGroup = gIdx % 2 === 1
                          }
                          const cls = isBlankCell
                            ? 'pg-blank'
                            : isHdrCell
                              ? 'pg-header'
                              : isXCell
                                ? 'pg-xcol'
                                : inSel
                                  ? (altGroup ? 'pg-sel-alt' : 'pg-sel')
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
                    )
                  })}
                </tbody>
              </table>
            ) : (
              <div className="empty" style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
                {lang === 'kr' ? '빈 시트입니다. 다른 시트를 선택하세요.' : 'Empty sheet. Please select another sheet.'}
              </div>
            )}
          </div>
          <div className="preview-legend">
            <span><i className="leg-box leg-data" /> Data</span>
            {blank.kind !== 'none' && (
              <span>
                <i className="leg-box leg-blank" /> Blank ({blankSummary}
                {mode === 'editor' ? (lang === 'kr' ? ' — 우측 끝 Blank 열로 표시' : ' — placed in rightmost Blank col') : ''})
              </span>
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
          <button type="button" onClick={onCancel}>{t('cancel')}</button>
          <button
            type="button"
            className="primary"
            disabled={multiSheet ? selectedSheets.length === 0 : (!sheet || sheet.nRows === 0)}
            onClick={handleConfirm}
          >
            {mode === 'synergy'
              ? isTargetPlate
                ? (lang === 'kr' ? `확인 (${props.targetPlateName || '현재 Plate'}에 적용)` : `Confirm (Apply to ${props.targetPlateName || 'Plate'})`)
                : (lang === 'kr' ? `확인 (${selectedSheets.length}개 Replicate 적용)` : `Confirm (${selectedSheets.length} Replicates)`)
              : multiSheet && selectedSheets.length > 1
                ? (lang === 'kr' ? `확인 (${selectedSheets.length}개 시트 불러오기)` : `Confirm (${selectedSheets.length} Sheets)`)
                : t('confirmEditor')}
          </button>
        </div>
      </div>
    </div>
  )
}
