import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { ExportFormat } from '../api'
import { copyPngBlobToClipboard, copySvgToClipboard, exportSvgAs } from '../engine/export'
import {
  blankSynergyState, computeGeneralMatrix, computeSliceDoseResponse, computeSynergy,
  findBestPositiveSynergySlice, findBestSlice, getPlotlyMatrixColorscale, importSynergyFile,
  parsePastedSynergyBlock, renderGeneralMatrixToSvg, renderSliceToSvg, renderSynergyToSvg,
  renderViabilityToSvg, sampleBufferScreeningState, sampleExpressionContourState,
  sampleGeneticInteractionState, samplePrimerMatrixState, sampleSynergyTriplicateState,
  upsampleBicubic, type BlankMode, type MatrixColorscale, type MatrixMode,
  type SynergyInputMode, type SynergyMethod, type SynergyPlate, type SynergyState,
  type SynergySvgLayoutOverride,
} from '../engine/synergy'
import {
  detectGroupOutliers, detectSpatialPlateOutliers,
  type OutlierSensitivity, type OutlierSuspect,
} from '../engine/outliers'
import { GraphSizeBar } from './GraphSizeBar'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'
import type { ViewExportActions } from '../viewActions'

const IS_DEV = import.meta.env.VITE_EDITION === 'dev'
const BASE_3D_EYE = { x: 1.55, y: 1.55, z: 1.05 }

const DEFAULT_3D = {
  titleX: 0.45,
  titleY: 0.90,
  titleFontSize: 15,
  cbX: 0.75,
  cbY: 0.48,
  cbLen: 0.44,
  cbThickness: 14,
  cbFontSize: 11,
} as const

const DEFAULT_2D = {
  titleX: 0.5,
  titleY: 0.96,
  titleFontSize: 15,
  cbX: 1.01,
  cbY: 0.5,
  cbLen: 0.92,
  cbThickness: 14,
  cbFontSize: 11,
} as const

const DEFAULT_SLICE_TITLE = {
  titleX: 0.5,
  titleY: 0.96,
  titleFontSize: 14.5,
} as const

interface BoxRect {
  left: number
  top: number
  width: number
  height: number
}

interface CustomPlotLayout {
  titlePos?: { x: number; y: number }
  titleFontSize?: number
  cbPos?: { x: number; y: number }
  cbLen?: number
  cbThickness?: number
  cbFontSize?: number
}

interface Props {
  state: SynergyState
  onChange: (next: SynergyState) => void
  onDownload: (blob: Blob, filename: string) => void
  onError: (msg: string) => void
  onImportFile?: (file: File) => void
  onPasteBlock?: (text: string, targetPlateIndex: number, targetPlateName: string) => void
  actionsRef?: MutableRefObject<ViewExportActions | null>
  sidebarOpen?: boolean
}

type StepTab = 'raw' | 'blank' | 'viab' | 'syn'
type PlotMode = 'heatmap2d' | 'contour' | 'surface3d' | 'viab2d' | 'slice'

function fmt(v: number | null, dec = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  return Number(v.toFixed(dec)).toString()
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function SynergyView({
  state, onChange, onDownload, onError, onImportFile, onPasteBlock, actionsRef, sidebarOpen = true,
}: Props) {
  const { t, lang } = useI18n()
  const isGeneral = IS_DEV && state.matrixMode === 'general'
  const [step, setStep] = useState<StepTab>('raw')
  const [plotMode, setPlotMode] = useState<PlotMode>('heatmap2d')
  const [nRows, setNRows] = useState(state.rowDoses.length)
  const [nCols, setNCols] = useState(state.colDoses.length)
  const [aggMode, setAggMode] = useState<'single' | 'average'>(() => (state.plates.length > 1 ? 'average' : 'single'))
  const [copiedFlash, setCopiedFlash] = useState(false)
  const [scanOutliers, setScanOutliers] = useState(false)
  const [sensitivity, setSensitivity] = useState<OutlierSensitivity>('standard')
  const [platesOpen, setPlatesOpen] = useState(true)
  const [examplesOpen, setExamplesOpen] = useState(false)

  // Global graph dimensions & font size (applies to preview & exported SVG/PNG/PDF + clipboard copy)
  const [plotWidth, setPlotWidth] = useState(0) // 0 = auto fit container
  const [plotHeight, setPlotHeight] = useState(470)
  const [baseFontSize, setBaseFontSize] = useState(12)

  // 3D Surface & Contour controls (smooth bicubic + independent X/Y/Z axis scaling)
  const [smooth3d, setSmooth3d] = useState(true)
  const [smoothContour, setSmoothContour] = useState(true)
  const [scaleX, setScaleX] = useState(1.2)
  const [scaleY, setScaleY] = useState(1.2)
  const [scaleZ, setScaleZ] = useState(0.7)
  const [zMinStr, setZMinStr] = useState('')
  const [zMaxStr, setZMaxStr] = useState('')
  const camera3dRef = useRef<Record<string, unknown> | null>(null)

  // Interactive selectable, draggable & resizable Title and Colorbar per plot mode (manual only, never auto-adjusted on zoom)
  const [customLayouts, setCustomLayouts] = useState<Partial<Record<PlotMode, CustomPlotLayout>>>({})
  const customLayoutsRef = useRef(customLayouts)
  customLayoutsRef.current = customLayouts
  const [layoutResetTick, setLayoutResetTick] = useState(0)
  const [selectedEl, setSelectedEl] = useState<'title' | 'colorbar' | null>(null)
  const [handleBoxes, setHandleBoxes] = useState<{ title: BoxRect | null; colorbar: BoxRect | null }>({
    title: null,
    colorbar: null,
  })
  const curCustom = customLayouts[plotMode] ?? {}
  const hasCustomLayout = !!(
    curCustom.titlePos || curCustom.titleFontSize !== undefined ||
    curCustom.cbPos || curCustom.cbLen !== undefined ||
    curCustom.cbThickness !== undefined || curCustom.cbFontSize !== undefined
  )

  // Slice Dose-Response comparison controls: defaults to best positive synergy slice; max IC50 shift via button
  const [sliceAxis, setSliceAxis] = useState<'col' | 'row'>('col')
  const [sliceIdx, setSliceIdx] = useState(1)
  const [sliceAutoMode, setSliceAutoMode] = useState<'pos_synergy' | 'max_shift' | 'manual'>('pos_synergy')
  const [sliceNorm, setSliceNorm] = useState(true)
  const [sliceErr, setSliceErr] = useState<'sd' | 'sem'>('sd')

  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const synTableRef = useRef<HTMLTableElement>(null)

  useEffect(() => {
    setNRows(state.rowDoses.length)
    setNCols(state.colDoses.length)
  }, [state.rowDoses.length, state.colDoses.length])

  useEffect(() => {
    setAggMode(state.plates.length > 1 ? 'average' : 'single')
  }, [state.plates.length])

  useEffect(() => {
    setSliceAutoMode('pos_synergy')
  }, [state.plates, state.rowDoses, state.colDoses, state.inputMode, state.blankMode, aggMode])

  useEffect(() => {
    setSelectedEl(null)
  }, [plotMode])

  useEffect(() => {
    if (isGeneral) {
      if (plotMode === 'viab2d' || plotMode === 'slice') setPlotMode('heatmap2d')
      if (step === 'viab' || step === 'syn') setStep('raw')
    } else if (plotMode === 'contour') {
      setPlotMode('heatmap2d')
    }
  }, [isGeneral, plotMode, step])

  const activeIdx = Math.min(Math.max(0, state.activePlate), Math.max(0, state.plates.length - 1))
  const activePlate: SynergyPlate = state.plates[activeIdx] ?? { name: 'Rep 1', raw: [], blanks: [] }
  const effectiveState = useMemo<SynergyState>(
    () => (aggMode === 'single' ? { ...state, plates: [activePlate], activePlate: 0 } : state),
    [aggMode, state, activePlate],
  )
  const hasData = useMemo(
    () => effectiveState.plates.some((pl) => pl.raw.some((row) => row.some((v) => v.trim() !== '' && Number.isFinite(Number(v))))),
    [effectiveState.plates],
  )
  const result = useMemo(() => computeSynergy(effectiveState), [effectiveState])
  const generalRes = useMemo(() => (isGeneral ? computeGeneralMatrix(effectiveState) : null), [isGeneral, effectiveState])
  const multiRep = aggMode === 'average' && (isGeneral ? (generalRes?.nReplicates ?? 1) : result.nReplicates) > 1

  const synSuspects = useMemo<OutlierSuspect[]>(() => {
    if (!IS_DEV || !scanOutliers || !hasData || isGeneral) return []
    const allRes = aggMode === 'single' ? computeSynergy(state) : result
    const R = state.rowDoses.length
    const C = state.colDoses.length
    if (state.plates.length >= 3 && allRes.perPlate.length >= 3) {
      const out: OutlierSuspect[] = []
      for (let r = 0; r < R; r++) {
        for (let c = 0; c < C; c++) {
          const items: { idx: number; val: number }[] = []
          allRes.perPlate.forEach((pl, pIdx) => {
            const v = pl.viabilityPct[r]?.[c]
            if (v !== null && v !== undefined && Number.isFinite(v)) items.push({ idx: pIdx, val: v })
          })
          for (const hit of detectGroupOutliers(items, sensitivity)) {
            out.push({
              key: `${hit.idx}:${r}:${c}`,
              plateIdx: hit.idx,
              row: r,
              col: c,
              value: hit.val,
              othersMean: hit.othersMean,
              reason: hit.reason,
              score: hit.score,
            })
          }
        }
      }
      return out
    }
    const mat = allRes.perPlate[activeIdx]?.viabilityPct
    return mat ? detectSpatialPlateOutliers(mat, activeIdx, sensitivity) : []
  }, [scanOutliers, hasData, aggMode, state, result, sensitivity, activeIdx])

  const activeSuspectMap = useMemo(
    () => new Map(synSuspects.filter((s) => s.plateIdx === activeIdx).map((s) => [`${s.row}:${s.col}`, s])),
    [synSuspects, activeIdx],
  )
  const totalExcludedSyn = useMemo(
    () => state.plates.reduce((acc, pl) => acc + (pl.excluded?.length ?? 0), 0),
    [state.plates],
  )

  const bestPosSlice = useMemo(
    () => (hasData && plotMode === 'slice' ? findBestPositiveSynergySlice(result) : null),
    [hasData, plotMode, result],
  )
  const bestShiftSlice = useMemo(
    () => (hasData && plotMode === 'slice' ? findBestSlice(effectiveState, result, sliceNorm) : null),
    [hasData, plotMode, effectiveState, result, sliceNorm],
  )

  const autoTarget = sliceAutoMode === 'pos_synergy'
    ? bestPosSlice
    : sliceAutoMode === 'max_shift'
      ? bestShiftSlice
      : null
  const effectiveAxis = autoTarget ? autoTarget.axis : sliceAxis
  const fixedDoses = effectiveAxis === 'col' ? result.colDoses : result.rowDoses
  const fixedLabels = effectiveAxis === 'col' ? state.colDoses : state.rowDoses
  const nonZeroFixed = fixedDoses
    .map((d, i) => ({ d, i, label: fixedLabels[i] || String(d) }))
    .filter((o) => o.d > 0)
  const targetIdx = autoTarget ? autoTarget.fixedIdx : sliceIdx
  const safeSliceIdx = nonZeroFixed.some((o) => o.i === targetIdx)
    ? targetIdx
    : (nonZeroFixed[Math.min(3, Math.max(0, nonZeroFixed.length - 1))]?.i ?? 1)

  const sliceData = useMemo(
    () => (hasData && plotMode === 'slice' ? computeSliceDoseResponse(effectiveState, result, effectiveAxis, safeSliceIdx, sliceNorm) : null),
    [hasData, effectiveState, result, plotMode, effectiveAxis, safeSliceIdx, sliceNorm],
  )

  const currentSliceMeanSyn = useMemo(() => {
    if (!hasData || plotMode !== 'slice') return null
    const vals: number[] = []
    if (effectiveAxis === 'col') {
      for (let r = 0; r < result.rowDoses.length; r++) {
        if (!(result.rowDoses[r] > 0)) continue
        const v = result.synergy[r]?.[safeSliceIdx]
        if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v)
      }
    } else {
      for (let c = 0; c < result.colDoses.length; c++) {
        if (!(result.colDoses[c] > 0)) continue
        const v = result.synergy[safeSliceIdx]?.[c]
        if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v)
      }
    }
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null
  }, [hasData, plotMode, effectiveAxis, safeSliceIdx, result])

  const sliceTitle = sliceData
    ? `${sliceData.normalizeToZero ? 'Normalized ' : ''}${sliceData.varyingDrug} Dose–Response (${sliceData.fixedDrug} 0 vs ${sliceData.fixedLabel}${sliceData.fixedUnit ? ` ${sliceData.fixedUnit}` : ''})`
    : ''

  /** Measure rendered Plotly SVG bounding boxes of Title and Colorbar so drag handles align pixel-accurately. */
  const measureHandles = useCallback(() => {
    const wrap = wrapRef.current
    const el = plotRef.current
    if (!wrap || !el || !hasData) {
      setHandleBoxes({ title: null, colorbar: null })
      return
    }
    const wRect = wrap.getBoundingClientRect()
    const toBox = (node: Element | null): BoxRect | null => {
      if (!node) return null
      const r = node.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) return null
      return {
        left: r.left - wRect.left,
        top: r.top - wRect.top,
        width: r.width,
        height: r.height,
      }
    }
    const titleNode = el.querySelector('.gtitle')
    const cbNode = el.querySelector('.colorbar') ?? el.querySelector('.infolayer g[class^="cb"]')
    setHandleBoxes({
      title: toBox(titleNode),
      colorbar: plotMode === 'slice' ? null : toBox(cbNode),
    })
  }, [hasData, plotMode])

  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => requestAnimationFrame(measureHandles))
    ro.observe(el)
    return () => ro.disconnect()
  }, [measureHandles])

  /** Read the current effective layout values of Title and Colorbar. */
  const getCurrentElementCoords = useCallback(() => {
    const c = customLayoutsRef.current[plotMode] ?? {}
    const fsTitle = baseFontSize + 3
    const fsCb = Math.max(8, baseFontSize - 1)
    if (plotMode === 'surface3d') {
      return {
        titlePos: c.titlePos ?? { x: DEFAULT_3D.titleX, y: DEFAULT_3D.titleY },
        titleFontSize: c.titleFontSize ?? fsTitle,
        cbPos: c.cbPos ?? { x: DEFAULT_3D.cbX, y: DEFAULT_3D.cbY },
        cbLen: c.cbLen ?? DEFAULT_3D.cbLen,
        cbThickness: c.cbThickness ?? DEFAULT_3D.cbThickness,
        cbFontSize: c.cbFontSize ?? fsCb,
      }
    }
    if (plotMode === 'slice') {
      return {
        titlePos: c.titlePos ?? { x: DEFAULT_SLICE_TITLE.titleX, y: DEFAULT_SLICE_TITLE.titleY },
        titleFontSize: c.titleFontSize ?? (baseFontSize + 2.5),
        cbPos: { x: DEFAULT_2D.cbX, y: DEFAULT_2D.cbY },
        cbLen: DEFAULT_2D.cbLen,
        cbThickness: DEFAULT_2D.cbThickness,
        cbFontSize: fsCb,
      }
    }
    return {
      titlePos: c.titlePos ?? { x: DEFAULT_2D.titleX, y: DEFAULT_2D.titleY },
      titleFontSize: c.titleFontSize ?? fsTitle,
      cbPos: c.cbPos ?? { x: DEFAULT_2D.cbX, y: DEFAULT_2D.cbY },
      cbLen: c.cbLen ?? DEFAULT_2D.cbLen,
      cbThickness: c.cbThickness ?? DEFAULT_2D.cbThickness,
      cbFontSize: c.cbFontSize ?? fsCb,
    }
  }, [plotMode, baseFontSize])

  useEffect(() => {
    if (!hasData || !plotRef.current) return
    const id = requestAnimationFrame(() => {
      if (plotRef.current) {
        Plotly.Plots.resize(plotRef.current)
        requestAnimationFrame(measureHandles)
      }
    })
    return () => cancelAnimationFrame(id)
  }, [plotWidth, plotHeight, hasData, measureHandles])

  const getPlotSizeInfo = () => {
    const el = plotRef.current as (HTMLDivElement & {
      _fullLayout?: { _size?: { w?: number; h?: number } }
    }) | null
    const fullW = Math.max(120, el?.clientWidth ?? 600)
    const fullH = Math.max(120, el?.clientHeight ?? 460)
    const paperW = Math.max(100, el?._fullLayout?._size?.w ?? (plotMode === 'surface3d' ? fullW - 14 : fullW - 98))
    const paperH = Math.max(100, el?._fullLayout?._size?.h ?? (plotMode === 'surface3d' ? fullH - 32 : fullH - 108))
    return { fullW, fullH, paperW, paperH }
  }

  const getLive3dCamera = useCallback((el: HTMLDivElement) => {
    const gd = el as unknown as {
      _fullLayout?: { scene?: { _scene?: { getCamera?: () => Record<string, unknown> } } }
    }
    return gd._fullLayout?.scene?._scene?.getCamera?.() ?? camera3dRef.current ?? { eye: BASE_3D_EYE }
  }, [])

  const applyColorbarPatch = useCallback((el: HTMLDivElement, patch: Record<string, unknown>) => {
    if (plotMode === 'surface3d') {
      const liveCam = getLive3dCamera(el)
      camera3dRef.current = liveCam
      return Plotly.update(el, patch, { 'scene.camera': liveCam } as Record<string, unknown>, [0])
    }
    return Plotly.restyle(el, patch, [0])
  }, [plotMode, getLive3dCamera])

  const startDragElement = (kind: 'title' | 'colorbar', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setSelectedEl(kind)
    const el = plotRef.current
    if (!el) return
    const target = e.currentTarget
    try { target.setPointerCapture(e.pointerId) } catch { /* ignore */ }

    const startClientX = e.clientX
    const startClientY = e.clientY
    const init = getCurrentElementCoords()
    const startPos = kind === 'title' ? init.titlePos : init.cbPos
    const { fullW, fullH, paperW, paperH } = getPlotSizeInfo()
    let latestPos = startPos
    let moved = false
    let rafId = 0

    const applyPos = (nx: number, ny: number) => {
      if (kind === 'title') {
        void Plotly.relayout(el, { 'title.x': nx, 'title.y': ny } as Record<string, unknown>).then(measureHandles)
      } else {
        void applyColorbarPatch(el, { 'colorbar.x': nx, 'colorbar.y': ny }).then(measureHandles)
      }
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX
      const dy = ev.clientY - startClientY
      if (!moved && Math.hypot(dx, dy) < 2) return
      moved = true
      const nx = kind === 'title'
        ? clamp(startPos.x + dx / fullW, 0.04, 0.96)
        : clamp(startPos.x + dx / paperW, -0.05, 1.15)
      const ny = kind === 'title'
        ? clamp(startPos.y - dy / fullH, 0.04, 0.99)
        : clamp(startPos.y - dy / paperH, 0.08, 0.95)
      latestPos = { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) }
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          applyPos(latestPos.x, latestPos.y)
        })
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (rafId) cancelAnimationFrame(rafId)
      if (!moved) return
      applyPos(latestPos.x, latestPos.y)
      setCustomLayouts((prev) => ({
        ...prev,
        [plotMode]: {
          ...(prev[plotMode] ?? {}),
          ...(kind === 'title' ? { titlePos: latestPos } : { cbPos: latestPos }),
        },
      }))
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startResizeColorbar = (edge: 'top' | 'bottom', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setSelectedEl('colorbar')
    const el = plotRef.current
    if (!el) return
    const startClientY = e.clientY
    const init = getCurrentElementCoords()
    const startLen = init.cbLen
    const { paperH } = getPlotSizeInfo()
    let latestLen = startLen
    let moved = false
    let rafId = 0

    const applyLen = (len: number) => {
      void applyColorbarPatch(el, { 'colorbar.len': len }).then(measureHandles)
    }

    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startClientY
      if (!moved && Math.abs(dy) < 2) return
      moved = true
      const delta = (edge === 'bottom' ? dy : -dy) * 2 / paperH
      latestLen = Number(clamp(startLen + delta, 0.15, 0.96).toFixed(4))
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          applyLen(latestLen)
        })
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (rafId) cancelAnimationFrame(rafId)
      if (!moved) return
      applyLen(latestLen)
      setCustomLayouts((prev) => ({
        ...prev,
        [plotMode]: { ...(prev[plotMode] ?? {}), cbLen: latestLen },
      }))
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // Live inspector edit actions (direct Plotly relayout/update — preserves live 3D zoom & zero WebGL rebuild!)
  const updateTitleFontSize = (nextSize: number) => {
    const fs = Math.round(clamp(nextSize, 9, 32))
    setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), titleFontSize: fs } }))
    if (plotRef.current) {
      void Plotly.relayout(plotRef.current, { 'title.font.size': fs } as Record<string, unknown>).then(() => requestAnimationFrame(measureHandles))
    }
  }

  const centerTitleX = () => {
    const cur = getCurrentElementCoords()
    const defX = plotMode === 'surface3d' ? DEFAULT_3D.titleX : DEFAULT_2D.titleX
    const nextPos = { x: defX, y: cur.titlePos.y }
    setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), titlePos: nextPos } }))
    if (plotRef.current) {
      void Plotly.relayout(plotRef.current, { 'title.x': nextPos.x } as Record<string, unknown>).then(() => requestAnimationFrame(measureHandles))
    }
  }

  const updateCbLen = (nextLen: number) => {
    const len = Number(clamp(nextLen, 0.15, 0.96).toFixed(2))
    setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), cbLen: len } }))
    if (plotRef.current) {
      void applyColorbarPatch(plotRef.current, { 'colorbar.len': len }).then(() => requestAnimationFrame(measureHandles))
    }
  }

  const updateCbThickness = (nextThick: number) => {
    const th = Math.round(clamp(nextThick, 8, 30))
    setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), cbThickness: th } }))
    if (plotRef.current) {
      void applyColorbarPatch(plotRef.current, { 'colorbar.thickness': th }).then(() => requestAnimationFrame(measureHandles))
    }
  }

  const updateCbFontSize = (nextSize: number) => {
    const fs = Math.round(clamp(nextSize, 8, 22))
    setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), cbFontSize: fs } }))
    if (plotRef.current) {
      void applyColorbarPatch(plotRef.current, {
        'colorbar.tickfont.size': fs,
        'colorbar.title.font.size': fs + 1,
      }).then(() => requestAnimationFrame(measureHandles))
    }
  }

  const resetSelectedElement = () => {
    if (!selectedEl) return
    setCustomLayouts((prev) => {
      const cur = { ...(prev[plotMode] ?? {}) }
      if (selectedEl === 'title') {
        delete cur.titlePos
        delete cur.titleFontSize
      } else {
        delete cur.cbPos
        delete cur.cbLen
        delete cur.cbThickness
        delete cur.cbFontSize
      }
      return { ...prev, [plotMode]: cur }
    })
    setLayoutResetTick((n) => n + 1)
  }

  // Keyboard arrow nudge when Title or Colorbar is selected
  useEffect(() => {
    if (!selectedEl || !hasData) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setSelectedEl(null); return }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      e.preventDefault()
      const stepDelta = e.shiftKey ? 0.003 : 0.012
      const dx = e.key === 'ArrowRight' ? stepDelta : e.key === 'ArrowLeft' ? -stepDelta : 0
      const dy = e.key === 'ArrowUp' ? stepDelta : e.key === 'ArrowDown' ? -stepDelta : 0
      const cur = getCurrentElementCoords()
      const el = plotRef.current
      if (!el) return
      if (selectedEl === 'title') {
        const nextPos = {
          x: Number(clamp(cur.titlePos.x + dx, 0.04, 0.96).toFixed(4)),
          y: Number(clamp(cur.titlePos.y + dy, 0.04, 0.99).toFixed(4)),
        }
        void Plotly.relayout(el, { 'title.x': nextPos.x, 'title.y': nextPos.y } as Record<string, unknown>).then(measureHandles)
        setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), titlePos: nextPos } }))
      } else {
        const nextPos = {
          x: Number(clamp(cur.cbPos.x + dx, -0.05, 1.15).toFixed(4)),
          y: Number(clamp(cur.cbPos.y + dy, 0.08, 0.95).toFixed(4)),
        }
        void applyColorbarPatch(el, { 'colorbar.x': nextPos.x, 'colorbar.y': nextPos.y }).then(measureHandles)
        setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), cbPos: nextPos } }))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedEl, hasData, plotMode, getCurrentElementCoords, applyColorbarPatch, measureHandles])

  const resetCurrentElementPositions = () => {
    setCustomLayouts((prev) => {
      const next = { ...prev }
      delete next[plotMode]
      return next
    })
    setSelectedEl(null)
    setLayoutResetTick((n) => n + 1)
  }

  // Render Plotly 2D Heatmap, Contour, Smooth 3D Surface, % Heatmap, or Slice Dose-Response Curve
  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    const gdClean = el as unknown as { removeAllListeners?: (ev: string) => void }
    gdClean.removeAllListeners?.('plotly_relayout')
    if (!hasData) {
      Plotly.purge(el)
      setHandleBoxes({ title: null, colorbar: null })
      return
    }
    const fs = baseFontSize || 12
    const plotW = plotWidth > 0 ? plotWidth : undefined
    const plotH = plotHeight || 470
    const custom = customLayoutsRef.current[plotMode] ?? {}
    const titleFsDefault = fs + 3
    const cbFsDefault = Math.max(8, fs - 1)
    const axisTitleFont = { size: fs + 1.5, family: 'Arial, Helvetica, sans-serif', color: '#0f172a' }
    const axisTickFont = { size: fs, family: 'Arial, Helvetica, sans-serif', color: '#0f172a' }
    const mL2d = Math.round(56 + fs * 1.6)
    const mT2d = Math.round(32 + fs * 1.4)
    const mB2d = Math.round(44 + fs * 1.5)

    // ---- General 2D Matrix / Heatmap / Contour / 3D Surface Mode ----
    if (isGeneral && generalRes) {
      const xLabels = generalRes.colLabels
      const yLabels = generalRes.rowLabels
      const xIdx = xLabels.map((_, i) => i)
      const yIdx = yLabels.map((_, i) => i)
      const z = generalRes.values.map((row) => row.map((v) => v ?? NaN))
      const flat = z.flat().filter(Number.isFinite)
      const dataMin = flat.length ? Math.min(...flat) : 0
      const dataMax = flat.length ? Math.max(...flat) : 1
      const zLoUser = zMinStr.trim() !== '' && Number.isFinite(Number(zMinStr)) ? Number(zMinStr) : undefined
      const zHiUser = zMaxStr.trim() !== '' && Number.isFinite(Number(zMaxStr)) ? Number(zMaxStr) : undefined
      let zLo = zLoUser ?? dataMin
      let zHi = zHiUser ?? dataMax
      if (state.centerZero && zLoUser === undefined && zHiUser === undefined) {
        const absM = Math.max(Math.abs(dataMin), Math.abs(dataMax), 1e-6)
        zLo = -absM
        zHi = absM
      }
      if (zHi <= zLo) zHi = zLo + 1

      const scaleKey: MatrixColorscale = state.colorscale ?? 'viridis'
      const cscale = getPlotlyMatrixColorscale(scaleKey, !!state.reverseScale)
      const zLabel = state.zLabel?.trim() || 'Value'
      const cbFs = custom.cbFontSize ?? cbFsDefault

      if (plotMode === 'surface3d') {
        const surf = smooth3d ? upsampleBicubic(z, 8) : { x: xIdx, y: yIdx, z }
        const activeCam = (camera3dRef.current ?? { eye: BASE_3D_EYE }) as Record<string, unknown>
        void Plotly.react(el, [{
          type: 'surface',
          x: surf.x,
          y: surf.y,
          z: surf.z,
          colorscale: cscale,
          cmin: zLo,
          cmax: zHi,
          lighting: { ambient: 0.65, diffuse: 0.75, specular: 0.2, roughness: 0.65 },
          contours: { z: { show: true, usecolormap: true, highlightcolor: '#475569', project: { z: true } } },
          colorbar: {
            title: { text: zLabel, side: 'right', font: { size: cbFs + 1, color: '#0f172a' } },
            thickness: custom.cbThickness ?? DEFAULT_3D.cbThickness,
            len: custom.cbLen ?? DEFAULT_3D.cbLen,
            lenmode: 'fraction',
            y: custom.cbPos?.y ?? DEFAULT_3D.cbY,
            yanchor: 'middle',
            x: custom.cbPos?.x ?? DEFAULT_3D.cbX,
            xanchor: 'left',
            xpad: 2,
            tickfont: { size: cbFs, color: '#0f172a' },
          },
        } as unknown as Plotly.Data], {
          width: plotW,
          height: plotH,
          title: {
            text: state.title || `${state.drugRow} × ${state.drugCol}`,
            font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
            xref: 'container', yref: 'container',
            x: custom.titlePos?.x ?? DEFAULT_3D.titleX, xanchor: 'center',
            y: custom.titlePos?.y ?? DEFAULT_3D.titleY, yanchor: 'top',
          },
          uirevision: 'synergy-3d-cam',
          scene: {
            domain: { x: [0.06, 0.84], y: [0.02, 0.92] },
            aspectmode: 'manual',
            aspectratio: { x: scaleX, y: scaleY, z: scaleZ },
            xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}`, font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
            yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}`, font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels },
            zaxis: { title: { text: zLabel, font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, ...(zLoUser !== undefined || zHiUser !== undefined ? { range: [zLo, zHi] } : {}) },
            camera: activeCam,
          },
          margin: { l: 10, r: 8, t: 24, b: 4 },
          paper_bgcolor: '#ffffff',
        }, { responsive: !plotW, displaylogo: false, scrollZoom: true }).then(() => requestAnimationFrame(measureHandles))

        const gd = el as unknown as {
          on?: (ev: string, fn: (d: Record<string, unknown>) => void) => void
          _fullLayout?: { scene?: { _scene?: { getCamera?: () => Record<string, unknown> } } }
        }
        gd.on?.('plotly_relayout', (evData) => {
          const cam = (evData['scene.camera'] as Record<string, unknown> | undefined)
            ?? gd._fullLayout?.scene?._scene?.getCamera?.()
          if (cam) camera3dRef.current = cam
        })
        return
      }

      if (plotMode === 'contour') {
        const surf = smoothContour ? upsampleBicubic(z, 6) : { x: xIdx, y: yIdx, z }
        void Plotly.react(el, [{
          type: 'contour',
          z: surf.z,
          x: surf.x,
          y: surf.y,
          colorscale: cscale,
          zmin: zLo,
          zmax: zHi,
          contours: {
            coloring: 'heatmap',
            showlabels: true,
            labelfont: { size: Math.max(9, fs - 1.5), color: '#ffffff', family: 'Arial, sans-serif' },
          },
          line: { smoothing: 0.85, color: 'rgba(255,255,255,0.45)', width: 1 },
          colorbar: {
            title: { text: zLabel, font: { size: cbFs + 1, color: '#0f172a' } },
            tickfont: { size: cbFs, color: '#0f172a' },
            thickness: custom.cbThickness ?? DEFAULT_2D.cbThickness,
            len: custom.cbLen ?? DEFAULT_2D.cbLen,
            lenmode: 'fraction',
            x: custom.cbPos?.x ?? DEFAULT_2D.cbX,
            xanchor: 'left',
            xpad: 4,
            y: custom.cbPos?.y ?? DEFAULT_2D.cbY,
            yanchor: 'middle',
          },
          hovertemplate: `${zLabel}: %{z:.2f}<extra></extra>`,
        } as unknown as Plotly.Data], {
          width: plotW,
          height: plotH,
          title: {
            text: state.title || `${state.drugRow} × ${state.drugCol}`,
            font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
            xref: 'container', yref: 'container',
            x: custom.titlePos?.x ?? DEFAULT_2D.titleX, xanchor: 'center',
            y: custom.titlePos?.y ?? DEFAULT_2D.titleY, yanchor: 'top',
          },
          xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}`, font: axisTitleFont, standoff: 10 }, tickfont: axisTickFont, automargin: true, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
          yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}`, font: axisTitleFont, standoff: 12 }, tickfont: axisTickFont, automargin: true, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
          margin: { l: mL2d + 16, r: 24, t: mT2d, b: mB2d },
          paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
        }, { responsive: !plotW, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
        return
      }

      // General 2D Annotated Heatmap
      const showVals = state.showValues !== false
      const fmtCell = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))
      const annotations: Partial<Plotly.Annotations>[] = []
      if (showVals) {
        z.forEach((row, r) => row.forEach((v, c) => {
          if (!Number.isFinite(v)) return
          const sd = generalRes.sd[r][c]
          const normT = (v - zLo) / (zHi - zLo || 1)
          const darkText = scaleKey === 'rdbu'
            ? Math.abs(normT - 0.5) < 0.28
            : scaleKey === 'viridis' || scaleKey === 'plasma'
              ? (state.reverseScale ? normT < 0.45 : normT > 0.58)
              : (state.reverseScale ? normT > 0.48 : normT < 0.52)
          const text = multiRep && sd !== null && sd > 0 ? `<b>${fmtCell(v)}</b><br><sub>±${fmtCell(sd)}</sub>` : fmtCell(v)
          annotations.push({
            x: c, y: r, text, showarrow: false,
            font: { size: Math.max(8, fs - (multiRep ? 1.5 : 0.5)), color: darkText ? '#0f172a' : '#ffffff', family: 'Arial, sans-serif' },
          })
        }))
      }
      void Plotly.react(el, [{
        type: 'heatmap', z, x: xIdx, y: yIdx,
        colorscale: cscale, zmin: zLo, zmax: zHi,
        ...(state.centerZero ? { zmid: 0 } : {}),
        colorbar: {
          title: { text: zLabel, font: { size: cbFs + 1, color: '#0f172a' } },
          tickfont: { size: cbFs, color: '#0f172a' },
          thickness: custom.cbThickness ?? DEFAULT_2D.cbThickness,
          len: custom.cbLen ?? DEFAULT_2D.cbLen,
          lenmode: 'fraction',
          x: custom.cbPos?.x ?? DEFAULT_2D.cbX,
          xanchor: 'left',
          xpad: 4,
          y: custom.cbPos?.y ?? DEFAULT_2D.cbY,
          yanchor: 'middle',
        },
        hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>${zLabel}: %{z:.3g}<extra></extra>`,
        customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
      } as unknown as Plotly.Data], {
        width: plotW,
        height: plotH,
        title: {
          text: state.title || `${state.drugRow} × ${state.drugCol}`,
          font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? DEFAULT_2D.titleX, xanchor: 'center',
          y: custom.titlePos?.y ?? DEFAULT_2D.titleY, yanchor: 'top',
        },
        xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}`, font: axisTitleFont, standoff: 10 }, tickfont: axisTickFont, automargin: true, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
        yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}`, font: axisTitleFont, standoff: 12 }, tickfont: axisTickFont, automargin: true, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
        annotations,
        margin: { l: mL2d + 16, r: 24, t: mT2d, b: mB2d },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: !plotW, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
      return
    }

    // ---- Synergy Mode ----
    const xLabels = state.colDoses.map((d, i) => d || String(result.colDoses[i]))
    const yLabels = state.rowDoses.map((d, i) => d || String(result.rowDoses[i]))
    const xIdx = xLabels.map((_, i) => i)
    const yIdx = yLabels.map((_, i) => i)
    const synColorscale: [number, string][] = [
      [0, '#08306b'], [0.25, '#4292c6'], [0.5, '#f7f7f7'], [0.75, '#ef6548'], [1, '#67001f'],
    ]

    if (plotMode === 'slice' && sliceData) {
      const makeErr = (ser: typeof sliceData.ctrl) => {
        const arr = (sliceErr === 'sd' ? ser.sd : ser.sem).map((v) => v ?? 0)
        return arr.some((v) => v > 0) ? { type: 'data' as const, array: arr, visible: true, thickness: 1.5, width: 4 } : undefined
      }
      const traces: Plotly.Data[] = []
      if (sliceData.ctrl.curveX.length) {
        traces.push({
          type: 'scatter', mode: 'lines', x: sliceData.ctrl.curveX, y: sliceData.ctrl.curveY,
          name: `${sliceData.ctrl.name} (4PL Fit)`, line: { color: '#000000', width: 2.4 }, hoverinfo: 'skip',
        })
      }
      if (sliceData.combo.curveX.length) {
        traces.push({
          type: 'scatter', mode: 'lines', x: sliceData.combo.curveX, y: sliceData.combo.curveY,
          name: `${sliceData.combo.name} (4PL Fit)`, line: { color: '#E41A1C', width: 2.4 }, hoverinfo: 'skip',
        })
      }
      traces.push({
        type: 'scatter', mode: 'markers', x: sliceData.xPlot, y: sliceData.ctrl.mean,
        error_y: makeErr(sliceData.ctrl),
        name: `${sliceData.ctrl.name} (Data)`,
        marker: { color: '#000000', symbol: 'circle', size: 8 },
        customdata: sliceData.doseLabels,
        hovertemplate: `${sliceData.varyingDrug}: %{customdata}<br>Value: %{y:.1f}%<extra>${sliceData.ctrl.name}</extra>`,
      })
      traces.push({
        type: 'scatter', mode: 'markers', x: sliceData.xPlot, y: sliceData.combo.mean,
        error_y: makeErr(sliceData.combo),
        name: `${sliceData.combo.name} (Data)`,
        marker: { color: '#E41A1C', symbol: 'square', size: 8 },
        customdata: sliceData.doseLabels,
        hovertemplate: `${sliceData.varyingDrug}: %{customdata}<br>Value: %{y:.1f}%<extra>${sliceData.combo.name}</extra>`,
      })

      void Plotly.react(el, traces, {
        width: plotW,
        height: plotH,
        title: {
          text: sliceTitle,
          font: { size: custom.titleFontSize ?? (fs + 2.5), color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? DEFAULT_SLICE_TITLE.titleX, xanchor: 'center',
          y: custom.titlePos?.y ?? DEFAULT_SLICE_TITLE.titleY, yanchor: 'top',
        },
        xaxis: {
          title: { text: `${sliceData.varyingDrug} Concentration${sliceData.varyingUnit ? ` (${sliceData.varyingUnit})` : ''}`, font: axisTitleFont },
          tickfont: axisTickFont,
          tickmode: 'array', tickvals: sliceData.xPlot, ticktext: sliceData.doseLabels,
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.5, gridcolor: '#e2e8f0',
        },
        yaxis: {
          title: { text: sliceData.normalizeToZero ? 'Relative (%)' : '%', font: axisTitleFont },
          tickfont: axisTickFont,
          range: [0, 112],
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.5, gridcolor: '#e2e8f0',
        },
        legend: { x: 0.98, y: 0.98, xanchor: 'right', yanchor: 'top', font: { size: Math.max(9, fs - 0.5) }, bgcolor: 'rgba(255,255,255,0.88)', bordercolor: '#e2e8f0', borderwidth: 1 },
        margin: { l: mL2d, r: 22, t: mT2d, b: mB2d },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: !plotW, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
      return
    }

    if (plotMode === 'viab2d') {
      const z = result.viabilityPct.map((row) => row.map((v) => v ?? NaN))
      const annotations: Partial<Plotly.Annotations>[] = []
      z.forEach((row, r) => row.forEach((v, c) => {
        if (!Number.isFinite(v)) return
        const sd = result.viabilitySd[r][c]
        const text = multiRep && sd !== null && sd > 0 ? `${v.toFixed(1)}<br><sub>±${sd.toFixed(1)}</sub>` : v.toFixed(1)
        annotations.push({
          x: c, y: r, text, showarrow: false,
          font: { size: Math.max(8, fs - (multiRep ? 1.5 : 1)), color: v > 55 ? '#ffffff' : '#0f172a', family: 'Arial, sans-serif' },
        })
      }))
      const cbFs = custom.cbFontSize ?? cbFsDefault
      void Plotly.react(el, [{
        type: 'heatmap', z, x: xIdx, y: yIdx,
        colorscale: 'YlGnBu', zmin: 0, zmax: 100, reversescale: true,
        colorbar: {
          title: { text: '%', font: { size: cbFs + 1, color: '#0f172a' } },
          tickfont: { size: cbFs, color: '#0f172a' },
          thickness: custom.cbThickness ?? DEFAULT_2D.cbThickness,
          len: custom.cbLen ?? DEFAULT_2D.cbLen,
          lenmode: 'fraction',
          x: custom.cbPos?.x ?? DEFAULT_2D.cbX,
          xanchor: 'left',
          xpad: 4,
          y: custom.cbPos?.y ?? DEFAULT_2D.cbY,
          yanchor: 'middle',
        },
        hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>%: %{z:.1f}%<extra></extra>`,
        customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
      } as unknown as Plotly.Data], {
        width: plotW,
        height: plotH,
        title: {
          text: `${state.title || 'Dose–response'} — %${multiRep ? ` (n=${result.nReplicates})` : ''}`,
          font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? DEFAULT_2D.titleX, xanchor: 'center',
          y: custom.titlePos?.y ?? DEFAULT_2D.titleY, yanchor: 'top',
        },
        xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}`, font: axisTitleFont }, tickfont: axisTickFont, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
        yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}`, font: axisTitleFont }, tickfont: axisTickFont, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
        annotations,
        margin: { l: mL2d, r: 24, t: mT2d, b: mB2d },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: !plotW, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
      return
    }

    const z = result.synergy.map((row) => row.map((v) => v ?? NaN))
    const flat = z.flat().filter(Number.isFinite)
    const absMax = Math.max(10, ...flat.map((v) => Math.abs(v)))

    if (plotMode === 'surface3d') {
      const surf = smooth3d ? upsampleBicubic(z, 8) : { x: xIdx, y: yIdx, z }
      const zLoNum = zMinStr.trim() !== '' && Number.isFinite(Number(zMinStr)) ? Number(zMinStr) : undefined
      const zHiNum = zMaxStr.trim() !== '' && Number.isFinite(Number(zMaxStr)) ? Number(zMaxStr) : undefined
      const zRange = zLoNum !== undefined || zHiNum !== undefined
        ? [zLoNum ?? Math.min(-absMax, ...flat), zHiNum ?? Math.max(absMax, ...flat)]
        : undefined

      const interpDose = (doses: number[], labels: string[], u: number): string => {
        const n = doses.length
        if (!n) return ''
        const clamped = Math.min(Math.max(u, 0), n - 1)
        const nearest = Math.round(clamped)
        if (Math.abs(clamped - nearest) < 1e-6) return labels[nearest] || String(doses[nearest])
        const i = Math.min(Math.floor(clamped), n - 2)
        const tVal = clamped - i
        const a = doses[i], b = doses[i + 1]
        const v = a > 0 && b > 0 ? a * Math.pow(b / a, tVal) : a + (b - a) * tVal
        return Number(v.toPrecision(3)).toString()
      }
      const xHover = surf.x.map((ux) => interpDose(result.colDoses, xLabels, ux))
      const yHover = surf.y.map((uy) => interpDose(result.rowDoses, yLabels, uy))
      const colUnit = state.colUnit ? ` ${state.colUnit}` : ''
      const rowUnit = state.rowUnit ? ` ${state.rowUnit}` : ''
      const hoverText = surf.z.map((row, ry) =>
        row.map((zv, cx) => {
          const zTxt = Number.isFinite(zv) ? `${zv >= 0 ? '+' : ''}${zv.toFixed(2)}%` : '—'
          return `${state.drugCol}: ${xHover[cx]}${colUnit}<br>${state.drugRow}: ${yHover[ry]}${rowUnit}<br>Synergy: ${zTxt}`
        }),
      )

      const activeCam = (camera3dRef.current ?? { eye: BASE_3D_EYE }) as Record<string, unknown>
      const cbFs = custom.cbFontSize ?? cbFsDefault

      void Plotly.react(el, [{
        type: 'surface',
        x: surf.x,
        y: surf.y,
        z: surf.z,
        text: hoverText,
        hoverinfo: 'text',
        colorscale: synColorscale,
        cmin: -absMax,
        cmax: absMax,
        lighting: { ambient: 0.65, diffuse: 0.75, specular: 0.2, roughness: 0.65 },
        contours: {
          z: { show: true, usecolormap: true, highlightcolor: '#475569', project: { z: true } },
        },
        colorbar: {
          title: { text: 'Synergy (%)', side: 'right', font: { size: cbFs + 1, color: '#0f172a' } },
          thickness: custom.cbThickness ?? DEFAULT_3D.cbThickness,
          len: custom.cbLen ?? DEFAULT_3D.cbLen,
          lenmode: 'fraction',
          y: custom.cbPos?.y ?? DEFAULT_3D.cbY,
          yanchor: 'middle',
          x: custom.cbPos?.x ?? DEFAULT_3D.cbX,
          xanchor: 'left',
          xpad: 2,
          tickfont: { size: cbFs, color: '#0f172a' },
        },
      } as unknown as Plotly.Data], {
        width: plotW,
        height: plotH,
        title: {
          text: state.title || `${state.drugRow} × ${state.drugCol} (${state.method.toUpperCase()})`,
          font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? DEFAULT_3D.titleX,
          xanchor: 'center',
          y: custom.titlePos?.y ?? DEFAULT_3D.titleY,
          yanchor: 'top',
        },
        uirevision: 'synergy-3d-cam',
        hoverlabel: { align: 'left' },
        scene: {
          domain: { x: [0.06, 0.84], y: [0.02, 0.92] },
          aspectmode: 'manual',
          aspectratio: { x: scaleX, y: scaleY, z: scaleZ },
          xaxis: { title: { text: `${state.drugCol} (${state.colUnit})`, font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
          yaxis: { title: { text: `${state.drugRow} (${state.rowUnit})`, font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels },
          zaxis: { title: { text: 'Synergy (%)', font: { size: fs + 1 } }, tickfont: { size: Math.max(9, fs - 1) }, ...(zRange ? { range: zRange } : {}) },
          camera: activeCam,
        },
        margin: { l: 10, r: 8, t: 24, b: 4 },
        paper_bgcolor: '#ffffff',
      }, { responsive: !plotW, displaylogo: false, scrollZoom: true }).then(() => requestAnimationFrame(measureHandles))

      // Passively store 3D camera only — ZERO restyle/relayout/setState during wheel zoom so zooming is smooth & title/colorbar stay fixed
      const gd = el as unknown as {
        on?: (ev: string, fn: (d: Record<string, unknown>) => void) => void
        _fullLayout?: { scene?: { _scene?: { getCamera?: () => Record<string, unknown> } } }
      }
      gd.on?.('plotly_relayout', (evData) => {
        const cam = (evData['scene.camera'] as Record<string, unknown> | undefined)
          ?? gd._fullLayout?.scene?._scene?.getCamera?.()
        if (cam) camera3dRef.current = cam
      })
      return
    }

    // Default: 2D annotated diverging Synergy Heatmap
    const annotations: Partial<Plotly.Annotations>[] = []
    z.forEach((row, r) => row.forEach((v, c) => {
      if (!Number.isFinite(v)) return
      const sd = result.synergySd[r][c]
      const dark = Math.abs(v / absMax) > 0.55
      const text = multiRep && sd !== null && sd > 0 ? `<b>${v.toFixed(1)}</b><br><sub>±${sd.toFixed(1)}</sub>` : v.toFixed(1)
      annotations.push({
        x: c, y: r, text, showarrow: false,
        font: { size: Math.max(8, fs - (multiRep ? 1.5 : 0.5)), color: dark ? '#ffffff' : '#1e293b', family: 'Arial, sans-serif' },
      })
    }))

    const cbFs = custom.cbFontSize ?? cbFsDefault
    void Plotly.react(el, [{
      type: 'heatmap', z, x: xIdx, y: yIdx,
      colorscale: synColorscale, zmin: -absMax, zmax: absMax, zmid: 0,
      colorbar: {
        title: { text: 'Synergy Score (%)', font: { size: cbFs + 1, color: '#0f172a' } },
        tickfont: { size: cbFs, color: '#0f172a' },
        thickness: custom.cbThickness ?? DEFAULT_2D.cbThickness,
        len: custom.cbLen ?? DEFAULT_2D.cbLen,
        lenmode: 'fraction',
        x: custom.cbPos?.x ?? DEFAULT_2D.cbX,
        xanchor: 'left',
        xpad: 4,
        y: custom.cbPos?.y ?? DEFAULT_2D.cbY,
        yanchor: 'middle',
      },
      hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>Synergy: %{customdata[2]}<extra></extra>`,
      customdata: yLabels.map((yl, r) => xLabels.map((xl, c) => {
        const v = result.synergy[r][c], sd = result.synergySd[r][c]
        const txt = v === null ? '—' : (multiRep && sd !== null ? `${v.toFixed(2)} ± ${sd.toFixed(2)}%` : `${v.toFixed(2)}%`)
        return [yl, xl, txt]
      })),
    } as unknown as Plotly.Data], {
      width: plotW,
      height: plotH,
      title: {
        text: state.title || `${state.drugRow} × ${state.drugCol}`,
        font: { size: custom.titleFontSize ?? titleFsDefault, color: '#0f172a' },
        xref: 'container', yref: 'container',
        x: custom.titlePos?.x ?? DEFAULT_2D.titleX, xanchor: 'center',
        y: custom.titlePos?.y ?? DEFAULT_2D.titleY, yanchor: 'top',
      },
      xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}`, font: axisTitleFont }, tickfont: axisTickFont, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
      yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}`, font: axisTitleFont }, tickfont: axisTickFont, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
      annotations,
      margin: { l: mL2d, r: 24, t: mT2d, b: mB2d },
      paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
    }, { responsive: !plotW, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
  }, [hasData, isGeneral, generalRes, state, result, plotMode, multiRep, smooth3d, smoothContour, scaleX, scaleY, scaleZ, zMinStr, zMaxStr, sliceData, sliceErr, sliceTitle, layoutResetTick, measureHandles, plotWidth, plotHeight, baseFontSize])

  const setField = <K extends keyof SynergyState>(k: K, v: SynergyState[K]) => onChange({ ...state, [k]: v })

  const updateActivePlate = (patch: Partial<SynergyPlate>) => {
    const plates = state.plates.map((pl, idx) => (idx === activeIdx ? { ...pl, ...patch } : pl))
    onChange({ ...state, isSample: undefined, plates })
  }

  const updateCell = (r: number, c: number, val: string) => {
    const raw = activePlate.raw.map((row, ri) => (ri === r ? row.map((v, ci) => (ci === c ? val : v)) : row))
    updateActivePlate({ raw })
  }

  const updateBlank = (r: number, val: string) => {
    const blanks = activePlate.blanks.map((v, ri) => (ri === r ? val : v))
    updateActivePlate({ blanks })
  }

  const toggleExcludeCell = (r: number, c: number) => {
    const key = `${r}:${c}`
    const next = new Set(activePlate.excluded ?? [])
    if (next.has(key)) next.delete(key)
    else next.add(key)
    updateActivePlate({ excluded: [...next] })
  }

  const addReplicate = () => {
    const R = state.rowDoses.length, C = state.colDoses.length
    const next: SynergyPlate = {
      name: `Rep ${state.plates.length + 1}`,
      raw: Array.from({ length: R }, () => new Array(C).fill('')),
      blanks: new Array(R).fill(''),
    }
    onChange({ ...state, plates: [...state.plates, next], activePlate: state.plates.length })
    setStep('raw')
  }

  const removeReplicate = (idx: number) => {
    if (state.plates.length <= 1) return
    const plates = state.plates.filter((_, i) => i !== idx)
    onChange({ ...state, plates, activePlate: Math.min(activeIdx, plates.length - 1) })
  }

  const handlePaste = (r0: number, c0: number, e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '').split('\n')
    const maxCols = Math.max(...lines.map((l) => l.split('\t').length))
    if (onPasteBlock && lines.length >= 2 && maxCols >= 2) {
      onPasteBlock(text, activeIdx, activePlate.name)
      return
    }
    onChange(parsePastedSynergyBlock(text, state, r0, c0))
  }

  const handleColDosePaste = (c0: number, e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '').split('\n')
    if (lines.length >= 3) {
      onChange(parsePastedSynergyBlock(text, state, 0, 0))
      return
    }
    const vals = lines[0].split('\t').map((v) => v.trim()).filter((_, i, a) => !(i === a.length - 1 && /^blank$/i.test(a[i])))
    const dosesEmpty = !!state.isSample || state.colDoses.every((v) => !v.trim())
    const targetC = dosesEmpty && c0 === 0
      ? Math.max(2, Math.min(24, vals.length))
      : Math.max(state.colDoses.length, Math.min(24, c0 + vals.length))
    const colDoses = Array.from({ length: targetC }, (_, c) => (state.isSample ? '' : (state.colDoses[c] ?? '')))
    vals.forEach((v, i) => { if (c0 + i < targetC) colDoses[c0 + i] = v })
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: pl.raw.map((row) => Array.from({ length: targetC }, (_, c) => row[c] ?? '')),
    }))
    onChange({ ...state, isSample: undefined, colDoses, plates })
  }

  const handleRowDosePaste = (r0: number, e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '').split('\n')
    if (lines[0].split('\t').length >= 3 && lines.length >= 3) {
      onChange(parsePastedSynergyBlock(text, state, 0, 0))
      return
    }
    const vals = lines.map((l) => l.split('\t')[0].trim())
    const dosesEmpty = !!state.isSample || state.rowDoses.every((v) => !v.trim())
    const targetR = dosesEmpty && r0 === 0
      ? Math.max(2, Math.min(24, vals.length))
      : Math.max(state.rowDoses.length, Math.min(24, r0 + vals.length))
    const rowDoses = Array.from({ length: targetR }, (_, r) => (state.isSample ? '' : (state.rowDoses[r] ?? '')))
    vals.forEach((v, i) => { if (r0 + i < targetR) rowDoses[r0 + i] = v })
    const C = state.colDoses.length
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: Array.from({ length: targetR }, (_, r) => Array.from({ length: C }, (_, c) => pl.raw[r]?.[c] ?? '')),
      blanks: Array.from({ length: targetR }, (_, r) => pl.blanks[r] ?? ''),
    }))
    onChange({ ...state, isSample: undefined, rowDoses, plates })
  }

  const applyShape = () => {
    const R = Math.max(2, Math.min(24, Math.round(nRows) || 2))
    const C = Math.max(2, Math.min(24, Math.round(nCols) || 2))
    const rowDoses = Array.from({ length: R }, (_, r) => state.rowDoses[r] ?? '')
    const colDoses = Array.from({ length: C }, (_, c) => state.colDoses[c] ?? '')
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => pl.raw[r]?.[c] ?? '')),
      blanks: Array.from({ length: R }, (_, r) => pl.blanks[r] ?? ''),
    }))
    onChange({ ...state, isSample: undefined, rowDoses, colDoses, plates })
  }

  const handleFileImport = async (f: File) => {
    if (onImportFile) {
      onImportFile(f)
      return
    }
    try {
      const next = await importSynergyFile(f, state)
      onChange(next)
      setStep('raw')
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const getSvgOverride = (): SynergySvgLayoutOverride | undefined => {
    const c = customLayoutsRef.current[plotMode]
    const hasPosOrFont = !!(
      c && (
        c.titlePos || c.titleFontSize !== undefined ||
        c.cbPos || c.cbLen !== undefined ||
        c.cbThickness !== undefined || c.cbFontSize !== undefined
      )
    )
    const hasGlobal = plotWidth > 0 || plotHeight !== 470 || baseFontSize !== 12
    if (!hasPosOrFont && !hasGlobal) return undefined
    return {
      titlePos: c?.titlePos ?? null,
      titleFontSize: c?.titleFontSize ?? null,
      cbPos: c?.cbPos ?? null,
      cbLen: c?.cbLen ?? null,
      cbThickness: c?.cbThickness ?? null,
      cbFontSize: c?.cbFontSize ?? null,
      plotWidth: plotWidth > 0 ? plotWidth : null,
      plotHeight: plotHeight !== 470 ? plotHeight : null,
      baseFontSize: baseFontSize !== 12 ? baseFontSize : null,
    }
  }

  const exportPlot = async (format: ExportFormat) => {
    try {
      const ov = getSvgOverride()
      if (isGeneral && generalRes) {
        if (plotMode === 'heatmap2d') {
          const zLoNum = zMinStr.trim() !== '' && Number.isFinite(Number(zMinStr)) ? Number(zMinStr) : undefined
          const zHiNum = zMaxStr.trim() !== '' && Number.isFinite(Number(zMaxStr)) ? Number(zMaxStr) : undefined
          const { svg, width, height } = renderGeneralMatrixToSvg(state, generalRes, ov, zLoNum, zHiNum)
          const blob = await exportSvgAs(svg, width, height, format, 300)
          const base = (state.title || `${state.drugRow}_${state.drugCol}_heatmap`).replace(/[^a-z0-9_-]+/gi, '_')
          onDownload(blob, `${base}.${format}`)
          return
        }
        if (plotRef.current) {
          const el = plotRef.current
          if (plotMode === 'surface3d') {
            const liveCam = getLive3dCamera(el)
            camera3dRef.current = liveCam
            await Plotly.relayout(el, { 'scene.camera': liveCam } as Record<string, unknown>)
          }
          const w = Math.max(320, Math.round(el.clientWidth || 720))
          const h = Math.max(260, Math.round(el.clientHeight || 500))
          const imgFmt = format === 'svg' ? 'svg' : 'png'
          const dataUrl = await Plotly.toImage(el, { format: imgFmt, width: w, height: h, scale: 2 })
          const blob = await (await fetch(dataUrl)).blob()
          const base = (state.title || `${state.drugRow}_${state.drugCol}_${plotMode}`).replace(/[^a-z0-9_-]+/gi, '_')
          onDownload(blob, `${base}.${imgFmt}`)
          return
        }
      }
      if (plotMode === 'slice' && sliceData) {
        const { svg, width, height } = renderSliceToSvg(sliceData, sliceErr, sliceTitle, ov)
        const blob = await exportSvgAs(svg, width, height, format, 300)
        const base = `${sliceData.varyingDrug}_vs_${sliceData.fixedDrug}_${sliceData.fixedLabel}`.replace(/[^a-z0-9_-]+/gi, '_')
        onDownload(blob, `${base}.${format}`)
        return
      }
      if (plotMode === 'surface3d' && plotRef.current) {
        const el = plotRef.current
        const liveCam = getLive3dCamera(el)
        camera3dRef.current = liveCam
        const w = Math.max(320, Math.round(el.clientWidth || 720))
        const h = Math.max(260, Math.round(el.clientHeight || 500))
        const imgFmt = format === 'svg' ? 'svg' : 'png'
        await Plotly.relayout(el, { 'scene.camera': liveCam } as Record<string, unknown>)
        const dataUrl = await Plotly.toImage(el, { format: imgFmt, width: w, height: h, scale: 2 })
        const blob = await (await fetch(dataUrl)).blob()
        const base = (state.title || `${state.drugRow}_${state.drugCol}_3d`).replace(/[^a-z0-9_-]+/gi, '_')
        onDownload(blob, `${base}.${imgFmt}`)
        return
      }
      if (plotMode === 'viab2d') {
        const { svg, width, height } = renderViabilityToSvg(state, result, ov)
        const blob = await exportSvgAs(svg, width, height, format, 300)
        const base = (state.title || `${state.drugRow}_${state.drugCol}_pct`).replace(/[^a-z0-9_-]+/gi, '_')
        onDownload(blob, `${base}.${format}`)
        return
      }
      const { svg, width, height } = renderSynergyToSvg(state, result, ov)
      const blob = await exportSvgAs(svg, width, height, format, 300)
      const base = (state.title || `${state.drugRow}_${state.drugCol}_synergy`).replace(/[^a-z0-9_-]+/gi, '_')
      onDownload(blob, `${base}.${format}`)
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const copyPlot = async () => {
    if (!hasData) return
    try {
      const ov = getSvgOverride()
      if (isGeneral && generalRes && plotMode === 'heatmap2d') {
        const zLoNum = zMinStr.trim() !== '' && Number.isFinite(Number(zMinStr)) ? Number(zMinStr) : undefined
        const zHiNum = zMaxStr.trim() !== '' && Number.isFinite(Number(zMaxStr)) ? Number(zMaxStr) : undefined
        const { svg, width, height } = renderGeneralMatrixToSvg(state, generalRes, ov, zLoNum, zHiNum)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (!isGeneral && plotMode === 'slice' && sliceData) {
        const { svg, width, height } = renderSliceToSvg(sliceData, sliceErr, sliceTitle, ov)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (!isGeneral && plotMode === 'viab2d') {
        const { svg, width, height } = renderViabilityToSvg(state, result, ov)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (!isGeneral && plotMode === 'heatmap2d') {
        const { svg, width, height } = renderSynergyToSvg(state, result, ov)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (plotRef.current) {
        const el = plotRef.current
        const liveCam = plotMode === 'surface3d' ? getLive3dCamera(el) : undefined
        if (liveCam) camera3dRef.current = liveCam
        const w = Math.max(320, Math.round(el.clientWidth || 720))
        const h = Math.max(260, Math.round(el.clientHeight || 500))
        const relayoutTransparent: Record<string, unknown> = {
          paper_bgcolor: 'rgba(0,0,0,0)',
          plot_bgcolor: 'rgba(0,0,0,0)',
        }
        const relayoutRestore: Record<string, unknown> = {
          paper_bgcolor: '#ffffff',
          plot_bgcolor: '#ffffff',
        }
        if (plotMode === 'surface3d') {
          relayoutTransparent['scene.bgcolor'] = 'rgba(0,0,0,0)'
          relayoutRestore['scene.bgcolor'] = '#ffffff'
          if (liveCam) {
            relayoutTransparent['scene.camera'] = liveCam
            relayoutRestore['scene.camera'] = liveCam
          }
        }
        await Plotly.relayout(el, relayoutTransparent)
        try {
          const dataUrl = await Plotly.toImage(el, { format: 'png', width: w, height: h, scale: 2 })
          const blob = await (await fetch(dataUrl)).blob()
          await copyPngBlobToClipboard(blob)
        } finally {
          await Plotly.relayout(el, relayoutRestore)
        }
      }
      setCopiedFlash(true)
      setTimeout(() => setCopiedFlash(false), 1600)
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const swapDrugNames = () => {
    onChange({
      ...state,
      drugRow: state.drugCol,
      rowUnit: state.colUnit,
      drugCol: state.drugRow,
      colUnit: state.rowUnit,
    })
  }

  const exportCsv = () => {
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines: string[] = []
    const dump = (title: string, mat: (number | null)[][], dec: number) => {
      lines.push(q(title))
      lines.push([`${state.drugRow} \\ ${state.drugCol}`, ...state.colDoses].map(q).join(','))
      mat.forEach((row, r) => lines.push([state.rowDoses[r], ...row.map((v) => (v === null ? '' : v.toFixed(dec)))].map(q).join(',')))
      lines.push('')
    }
    if (isGeneral && generalRes) {
      dump(`${state.zLabel || 'Matrix'} (${multiRep ? `Mean of ${generalRes.nReplicates} reps` : 'Rep 1'})`, generalRes.values, 4)
      if (multiRep) dump('SD', generalRes.sd, 4)
      onDownload(new Blob([lines.join('\n')], { type: 'text/csv' }), 'matrix_results.csv')
      return
    }
    dump(`% (${multiRep ? `Mean of ${result.nReplicates} reps` : 'Rep 1'})`, result.viabilityPct, 4)
    if (multiRep) dump('% SD', result.viabilitySd, 4)
    dump(`Synergy Score (${state.method.toUpperCase()}, %${multiRep ? ' Mean' : ''})`, result.synergy, 2)
    if (multiRep) dump(`Synergy Score SD (${state.method.toUpperCase()})`, result.synergySd, 2)
    result.perPlate.forEach((pl) => dump(`Synergy (${pl.name})`, pl.synergy, 2))
    onDownload(new Blob([lines.join('\n')], { type: 'text/csv' }), 'synergy_results.csv')
  }

  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = {
      copy: copyPlot,
      exportFormat: exportPlot,
      exportCsv,
      canExport: hasData,
    }
    return () => { actionsRef.current = null }
  })

  const scoreClass = result.meanScore === null ? '' : result.meanScore > 10 ? 'syn-pos' : result.meanScore < -10 ? 'syn-neg' : 'syn-add'

  const switchMatrixMode = (mode: MatrixMode) => {
    if ((state.matrixMode ?? 'synergy') === mode) return
    onChange({
      ...state,
      matrixMode: mode,
      ...(mode === 'general' && state.blankMode === 'row' && !state.plates.some((pl) => pl.blanks.some((b) => b.trim() !== ''))
        ? { blankMode: 'none' }
        : {}),
    })
    setStep('raw')
    setPlotMode('heatmap2d')
  }

  const loadGeneralSample = (next: SynergyState) => {
    onChange(next)
    setStep('raw')
    setZMinStr('')
    setZMaxStr('')
    setPlotMode(next.defaultGeneralPlot ?? 'heatmap2d')
  }

  return (
    <div className="app-layout">
      <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileImport(f); e.target.value = '' }} />

      {sidebarOpen && (
        <aside className="sidebar">
          {IS_DEV && (
            <div className="sb-section">
              <div className="sec-title">{t('matrixMode')}</div>
              <div className="seg-2">
                <button type="button" className={!isGeneral ? 'active' : ''} onClick={() => switchMatrixMode('synergy')}>
                  {t('synergyMode')}
                </button>
                <button type="button" className={isGeneral ? 'active' : ''} onClick={() => switchMatrixMode('general')}>
                  {t('generalMatrixMode')}
                </button>
              </div>
            </div>
          )}

          {!isGeneral && (
            <div className="sb-section">
              <div className="sb-field">
                <label>{t('model')}</label>
                <select value={state.method} onChange={(e) => setField('method', e.target.value as SynergyMethod)}>
                  <option value="bliss">Bliss Independence</option>
                  <option value="hsa">HSA (Highest Single Agent)</option>
                  <option value="loewe">Loewe Additivity</option>
                  <option value="zip">ZIP (Zero Interaction Potency)</option>
                </select>
              </div>
            </div>
          )}

          <div className="sb-section">
            <div className="sec-title">{t('platesSec')} ({state.plates.length})</div>

            <div className={`run-folder ${platesOpen ? 'open' : ''}`}>
              <button type="button" className="run-folder-head" onClick={() => setPlatesOpen((o) => !o)}>
                <span>{platesOpen ? '▾' : '▸'} {lang === 'kr' ? '활성 플레이트' : 'Active Plates'}</span>
                <span className="badge">{state.plates.length}</span>
              </button>
              {platesOpen && (
                <div className="run-folder-body">
                  {state.plates.map((pl, idx) => (
                    <div
                      key={idx}
                      className={`sample-item ${idx === activeIdx ? 'active' : ''}`}
                      onClick={() => setField('activePlate', idx)}
                    >
                      <div className="sample-item-top">
                        <strong>{pl.name}</strong>
                        {state.plates.length > 1 && (
                          <button
                            type="button"
                            className="sample-del"
                            title="Remove replicate"
                            onClick={(e) => { e.stopPropagation(); removeReplicate(idx) }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      <div className="sample-badges">
                        <span className="badge">{state.rowDoses.length}×{state.colDoses.length}</span>
                        {(pl.excluded?.length ?? 0) > 0 && (
                          <span className="badge badge-amber">{pl.excluded!.length} excl.</span>
                        )}
                      </div>
                    </div>
                  ))}
                  <div className="sb-row-2" style={{ marginTop: 4 }}>
                    <button type="button" className="btn btn-sm" onClick={addReplicate}>{t('addRep')}</button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onChange(isGeneral ? { ...blankSynergyState(), matrixMode: 'general', blankMode: 'none', drugRow: 'Row Factor', rowUnit: '', drugCol: 'Col Factor', colUnit: '', zLabel: 'Value' } : blankSynergyState())}
                    >
                      {t('clear')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className={`run-folder ${examplesOpen ? 'open' : ''}`}>
              <button type="button" className="run-folder-head" onClick={() => setExamplesOpen((o) => !o)}>
                <span>{examplesOpen ? '▾' : '▸'} {t('examplesSec')}</span>
                <span className="badge">{isGeneral ? 4 : 1}</span>
              </button>
              {examplesOpen && (
                <div className="run-folder-body">
                  {!isGeneral ? (
                    <div className="sample-item" onClick={() => onChange(sampleSynergyTriplicateState())}>
                      <div className="sample-item-top"><strong>Drug A × Drug B</strong></div>
                      <div className="sample-badges">
                        <span className="badge">7×7</span>
                        <span className="badge badge-teal">3 Reps (Mean±SD)</span>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="sample-item" onClick={() => loadGeneralSample(sampleExpressionContourState())}>
                        <div className="sample-item-top"><strong>Expression Contour</strong></div>
                        <div className="sample-badges">
                          <span className="badge">Contour</span>
                          <span className="badge badge-teal">IPTG × Temp</span>
                        </div>
                      </div>
                      <div className="sample-item" onClick={() => loadGeneralSample(samplePrimerMatrixState())}>
                        <div className="sample-item-top"><strong>Primer Matrix (PCR)</strong></div>
                        <div className="sample-badges">
                          <span className="badge">Heatmap</span>
                          <span className="badge badge-teal">Fwd × Rev · Ct</span>
                        </div>
                      </div>
                      <div className="sample-item" onClick={() => loadGeneralSample(sampleGeneticInteractionState())}>
                        <div className="sample-item-top"><strong>Genetic Interaction</strong></div>
                        <div className="sample-badges">
                          <span className="badge badge-rose">RdBu</span>
                          <span className="badge badge-teal">KO × KO · log2FC</span>
                        </div>
                      </div>
                      <div className="sample-item" onClick={() => loadGeneralSample(sampleBufferScreeningState())}>
                        <div className="sample-item-top"><strong>Buffer Screening</strong></div>
                        <div className="sample-badges">
                          <span className="badge badge-amber">Contour</span>
                          <span className="badge badge-teal">pH × NaCl</span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="privacy-box">
            <span>🔒</span>
            <span>{t('privacyNotice')}</span>
          </div>
        </aside>
      )}

      <main className="main-content">
        {!isGeneral && hasData && result.error && <div className="error inline">{result.error}</div>}

        <div className="synergy-panes">
          <div className="card">
            <div className="card-head">
              <div className="card-title">
                {t('dataTable')}
                <span className="badge">{activePlate.name}</span>
                {multiRep && <span className="badge badge-teal">Mean (n={isGeneral ? generalRes?.nReplicates : result.nReplicates})</span>}
              </div>
              {IS_DEV && !isGeneral && (
                <div className="card-head-actions">
                  <button
                    type="button"
                    className={`outlier-btn ${scanOutliers ? 'active' : ''}`}
                    onClick={() => setScanOutliers((v) => !v)}
                    title={lang === 'kr' ? '반복 플레이트 간 또는 인접 웰 대비 튀는 값 의심 셀 찾기' : 'Find suspected outliers across replicates or neighboring wells'}
                  >
                    {lang === 'kr' ? '⚠ 튀는 값 찾기' : '⚠ Find outliers'}
                    {scanOutliers && synSuspects.length > 0 ? ` (${synSuspects.length})` : ''}
                  </button>
                </div>
              )}
            </div>

            <div className="card-body">
              {/* Matrix Table Setup (Order: Input → Grid → Drugs & Axes → Blank) */}
              <div className="matrix-setup">
                <div className="matrix-setup-row">
                  {!isGeneral ? (
                    <label className="matrix-setup-field ms-grow">
                      {t('input')}
                      <select value={state.inputMode} onChange={(e) => setField('inputMode', e.target.value as SynergyInputMode)}>
                        <option value="raw_viability">Raw absorbance/RLU (higher = 100%)</option>
                        <option value="viability_pct">% (0–100)</option>
                        <option value="inhibition_pct">% Inhibition (0–100)</option>
                      </select>
                    </label>
                  ) : (
                    <label className="matrix-setup-field ms-grow">
                      {lang === 'kr' ? '측정값 라벨 (Z / 막대)' : 'Value Label (Z / Colorbar)'}
                      <input
                        value={state.zLabel ?? ''}
                        placeholder="e.g. Ct, log2 FC, Expression (%)"
                        onChange={(e) => setField('zLabel', e.target.value)}
                      />
                    </label>
                  )}
                  <div className="matrix-setup-field">
                    <span>{t('grid')}</span>
                    <div className="matrix-setup-inline">
                      <input type="number" min={2} max={24} value={nRows} onChange={(e) => setNRows(+e.target.value)} aria-label="Rows" />
                      <span>×</span>
                      <input type="number" min={2} max={24} value={nCols} onChange={(e) => setNCols(+e.target.value)} aria-label="Cols" />
                      <button type="button" className="btn btn-sm" onClick={applyShape}>{t('apply')}</button>
                    </div>
                  </div>
                </div>

                <div className="matrix-setup-row">
                  <label className="matrix-setup-field ms-drug">
                    {isGeneral ? (lang === 'kr' ? '세로축 이름 (↓)' : 'Row Axis (↓)') : t('vertDrug')}
                    <input value={state.drugRow} onChange={(e) => setField('drugRow', e.target.value)} />
                  </label>
                  <label className="matrix-setup-field ms-unit">
                    {t('unit')}
                    <input value={state.rowUnit} onChange={(e) => setField('rowUnit', e.target.value)} />
                  </label>
                  <label className="matrix-setup-field ms-drug">
                    {isGeneral ? (lang === 'kr' ? '가로축 이름 (→)' : 'Col Axis (→)') : t('horizDrug')}
                    <input value={state.drugCol} onChange={(e) => setField('drugCol', e.target.value)} />
                  </label>
                  <label className="matrix-setup-field ms-unit">
                    {t('unit')}
                    <input value={state.colUnit} onChange={(e) => setField('colUnit', e.target.value)} />
                  </label>
                  <button type="button" className="btn btn-sm" onClick={swapDrugNames} title={t('swapDrugsTip')}>
                    {t('swapDrugs')}
                  </button>
                </div>

                <div className="matrix-setup-row">
                  <label className="matrix-setup-field ms-grow">
                    {t('blank')}
                    <select value={state.blankMode} onChange={(e) => setField('blankMode', e.target.value as BlankMode)}>
                      <option value="row">Per-row blank col</option>
                      <option value="mean">Mean of blanks</option>
                      <option value="fixed">Fixed value</option>
                      <option value="none">None (already subtracted)</option>
                    </select>
                  </label>
                  {state.blankMode === 'fixed' && (
                    <label className="matrix-setup-field" style={{ width: 92 }}>
                      Fixed Blank
                      <input value={state.fixedBlank} onChange={(e) => setField('fixedBlank', e.target.value)} placeholder="0.08" />
                    </label>
                  )}
                </div>
              </div>

              {IS_DEV && !isGeneral && scanOutliers && (
                <div className="outlier-bar">
                  <div className="outlier-bar-top">
                    <strong>
                      {synSuspects.length > 0
                        ? (lang === 'kr' ? `⚠ 튀는 값 의심 ${synSuspects.length}개 발견` : `⚠ ${synSuspects.length} suspected outlier${synSuspects.length > 1 ? 's' : ''} found`)
                        : (lang === 'kr' ? '✓ 튀는 값으로 의심되는 셀이 없습니다.' : '✓ No suspected outliers detected.')}
                    </strong>
                    <div className="outlier-bar-actions">
                      <label className="editor-blank-sel">
                        {lang === 'kr' ? '민감도' : 'Sensitivity'}
                        <select value={sensitivity} onChange={(e) => setSensitivity(e.target.value as OutlierSensitivity)}>
                          <option value="sensitive">{lang === 'kr' ? '민감' : 'Sensitive'}</option>
                          <option value="standard">{lang === 'kr' ? '보통' : 'Standard'}</option>
                          <option value="strict">{lang === 'kr' ? '엄격' : 'Strict'}</option>
                        </select>
                      </label>
                      {synSuspects.length > 0 && (
                        <button
                          type="button"
                          className="outlier-exclude-all"
                          onClick={() => {
                            const plates = state.plates.map((pl, pIdx) => {
                              const ex = new Set(pl.excluded ?? [])
                              synSuspects.forEach((s) => {
                                if (s.plateIdx === pIdx) ex.add(`${s.row}:${s.col}`)
                              })
                              return { ...pl, excluded: [...ex] }
                            })
                            onChange({ ...state, plates })
                          }}
                        >
                          {lang === 'kr' ? '모두 제외' : 'Exclude all'}
                        </button>
                      )}
                      {totalExcludedSyn > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const plates = state.plates.map((pl) => ({ ...pl, excluded: [] }))
                            onChange({ ...state, plates })
                          }}
                        >
                          {lang === 'kr' ? `제외 초기화 (${totalExcludedSyn})` : `Restore (${totalExcludedSyn})`}
                        </button>
                      )}
                      <button type="button" onClick={() => setScanOutliers(false)}>
                        {lang === 'kr' ? '닫기' : 'Close'}
                      </button>
                    </div>
                  </div>
                  {synSuspects.length > 0 && (
                    <div className="outlier-chips">
                      {synSuspects.map((s) => {
                        const pIdx = s.plateIdx ?? activeIdx
                        const pName = state.plates[pIdx]?.name ?? `Rep ${pIdx + 1}`
                        const rLbl = state.rowDoses[s.row] || `R${s.row + 1}`
                        const cLbl = state.colDoses[s.col] || `C${s.col + 1}`
                        return (
                          <button
                            key={s.key}
                            type="button"
                            className="outlier-chip"
                            onClick={() => {
                              const plates = state.plates.map((pl, idx) => {
                                if (idx !== pIdx) return pl
                                const ex = new Set(pl.excluded ?? [])
                                ex.add(`${s.row}:${s.col}`)
                                return { ...pl, excluded: [...ex] }
                              })
                              onChange({ ...state, plates, activePlate: pIdx })
                            }}
                            title={lang === 'kr' ? `클릭하여 즉시 제외 (나머지 평균 ${s.othersMean.toFixed(1)}%, ${s.reason})` : `Click to exclude (others mean ${s.othersMean.toFixed(1)}%, ${s.reason})`}
                          >
                            {pName} · ({rLbl}, {cLbl}): {s.value.toFixed(1)}% <small>({s.reason}) ✕</small>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="step-tabs">
                {(!isGeneral
                  ? ([
                      ['raw', `1. Raw + Blank (${activePlate.name})`],
                      ['blank', `2. Blank Sub. (${activePlate.name})`],
                      ['viab', multiRep ? `3. % (Mean ± SD)` : '3. %'],
                      ['syn', multiRep ? `4. Synergy (Mean ± SD)` : '4. Synergy Matrix'],
                    ] as [StepTab, string][])
                  : ([
                      ['raw', `1. Raw Data (${activePlate.name})`],
                      ['blank', multiRep ? `2. Mean ± SD (n=${generalRes?.nReplicates ?? 1})` : '2. Processed Values'],
                    ] as [StepTab, string][])
                ).map(([id, lbl]) => (
                  <button key={id} className={step === id ? 'active' : ''} onClick={() => setStep(id)}>{lbl}</button>
                ))}
              </div>

              <div className="syn-table-wrap">
                {step === 'raw' ? (
                  <table ref={synTableRef} className="syn-grid">
                    <thead>
                      <tr>
                        <th className="corner">↓ {state.drugRow} \ {state.drugCol} →</th>
                        {state.colDoses.map((d, c) => (
                          <th key={c} className="dose-hd">
                            <input
                              data-nav={`-1:${c}`}
                              value={d}
                              placeholder={isGeneral ? 'label' : 'dose'}
                              onPaste={(e) => handleColDosePaste(c, e)}
                              onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, -1, c)}
                              onChange={(e) => {
                                const colDoses = state.colDoses.map((v, i) => (i === c ? e.target.value : v))
                                onChange({ ...state, isSample: undefined, colDoses })
                              }}
                            />
                          </th>
                        ))}
                        {(state.blankMode === 'row' || state.blankMode === 'mean') && (
                          <th className="blank-hd">blank</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {activePlate.raw.map((row, r) => (
                        <tr key={r}>
                          <td className="dose-cell">
                            <input
                              data-nav={`${r}:-1`}
                              value={state.rowDoses[r] ?? ''}
                              placeholder={isGeneral ? 'label' : 'dose'}
                              onPaste={(e) => handleRowDosePaste(r, e)}
                              onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, r, -1)}
                              onChange={(e) => {
                                const rowDoses = state.rowDoses.map((v, i) => (i === r ? e.target.value : v))
                                onChange({ ...state, isSample: undefined, rowDoses })
                              }}
                            />
                          </td>
                          {row.map((val, c) => {
                            const isEx = (activePlate.excluded ?? []).includes(`${r}:${c}`)
                            const suspect = IS_DEV && !isEx ? activeSuspectMap.get(`${r}:${c}`) : undefined
                            const tip = isEx
                              ? (lang === 'kr' ? '제외됨 — 우클릭으로 다시 포함' : 'Excluded — right-click to include')
                              : suspect
                                ? (lang === 'kr'
                                    ? `⚠ 튀는 값 의심 (${suspect.reason}, 나머지 평균 ${suspect.othersMean.toFixed(1)}%) — 우클릭으로 제외`
                                    : `⚠ Suspected outlier (${suspect.reason}, others mean ${suspect.othersMean.toFixed(1)}%) — right-click to exclude`)
                                : (lang === 'kr' ? '우클릭으로 값 제외 (빈칸과 동일하게 평균에서 제외)' : 'Right-click to exclude cell from average')
                            return (
                              <td key={c} className={`${isEx ? 'excluded' : ''} ${suspect ? 'outlier-suspect' : ''}`.trim() || undefined}>
                                <input
                                  data-nav={`${r}:${c}`}
                                  value={val}
                                  onChange={(e) => updateCell(r, c, e.target.value)}
                                  onPaste={(e) => handlePaste(r, c, e)}
                                  onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, r, c)}
                                  onContextMenu={(e) => {
                                    e.preventDefault()
                                    toggleExcludeCell(r, c)
                                  }}
                                  title={tip}
                                />
                              </td>
                            )
                          })}
                          {(state.blankMode === 'row' || state.blankMode === 'mean') && (
                            <td className="blank-cell">
                              <input
                                data-nav={`${r}:${state.colDoses.length}`}
                                value={activePlate.blanks[r] ?? ''}
                                onChange={(e) => updateBlank(r, e.target.value)}
                                onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, r, state.colDoses.length)}
                              />
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <table className="syn-grid readonly">
                    <thead>
                      <tr>
                        <th className="corner">↓ {state.drugRow} \ {state.drugCol} →</th>
                        {state.colDoses.map((d, c) => <th key={c}>{d || `C${c + 1}`}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {(isGeneral && generalRes
                        ? generalRes.values
                        : (step === 'blank' ? result.blankSubtracted : step === 'viab' ? result.viabilityPct : result.synergy)
                      ).map((row, r) => (
                        <tr key={r}>
                          <td className="dose-cell">{state.rowDoses[r] || `R${r + 1}`}</td>
                          {row.map((v, c) => {
                            const sd = isGeneral && generalRes
                              ? generalRes.sd[r][c]
                              : (step === 'viab' ? result.viabilitySd[r][c] : step === 'syn' ? result.synergySd[r][c] : null)
                            const cls = !isGeneral && step === 'syn' && v !== null
                              ? (v >= 5 ? 'cell-pos' : v <= -5 ? 'cell-neg' : '')
                              : ''
                            const dec = isGeneral ? 2 : (step === 'blank' ? 4 : 1)
                            return (
                              <td key={c} className={cls}>
                                {fmt(v, dec)}
                                {multiRep && sd !== null && sd > 0 && <small className="cell-sd"> ±{sd.toFixed(1)}</small>}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <p className="hint-sm">{t('synergyHint')}</p>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div className="view-tabs">
                {!isGeneral ? (
                  <>
                    <button className={plotMode === 'heatmap2d' ? 'active' : ''} onClick={() => setPlotMode('heatmap2d')}>2D Synergy</button>
                    <button className={plotMode === 'surface3d' ? 'active' : ''} onClick={() => setPlotMode('surface3d')}>3D Surface</button>
                    <button className={plotMode === 'viab2d' ? 'active' : ''} onClick={() => setPlotMode('viab2d')}>%</button>
                    <button className={plotMode === 'slice' ? 'active' : ''} onClick={() => setPlotMode('slice')}>Slice Curve</button>
                  </>
                ) : (
                  <>
                    <button className={plotMode === 'heatmap2d' ? 'active' : ''} onClick={() => setPlotMode('heatmap2d')}>2D Heatmap</button>
                    <button className={plotMode === 'contour' ? 'active' : ''} onClick={() => setPlotMode('contour')}>Contour</button>
                    <button className={plotMode === 'surface3d' ? 'active' : ''} onClick={() => setPlotMode('surface3d')}>3D Surface</button>
                  </>
                )}
              </div>
              <div className="card-head-actions">
                <button type="button" className="btn btn-sm" disabled={!hasData} onClick={copyPlot} title={t('copyTransparentTip')}>
                  {copiedFlash ? t('copied') : t('copyGraph')}
                </button>
                <button type="button" className="btn btn-sm btn-primary" disabled={!hasData} onClick={() => exportPlot('png')}>PNG</button>
              </div>
            </div>

            <div className="card-body">
              <div className="syn-right-head">
                <input className="syn-title-input" value={state.title} placeholder="Heatmap title"
                  onChange={(e) => setField('title', e.target.value)} />
                <div className="agg-inline">
                  <span>{lang === 'kr' ? '계산 모드' : 'Aggregation'}</span>
                  <div className="seg-2">
                    <button type="button" className={aggMode === 'single' ? 'active' : ''} onClick={() => setAggMode('single')}>
                      {t('singleData')}
                    </button>
                    <button type="button" className={aggMode === 'average' ? 'active' : ''} onClick={() => setAggMode('average')}>
                      {t('average')}{state.plates.length > 1 ? ` (n=${state.plates.length})` : ''}
                    </button>
                  </div>
                </div>
                {hasCustomLayout && (
                  <button type="button" className="btn btn-sm" onClick={resetCurrentElementPositions}>
                    {t('resetElementPos')}
                  </button>
                )}
              </div>

              {!isGeneral ? (
                <div className="syn-kpis">
                  <div className={`syn-kpi ${scoreClass}`}>
                    <small>Mean Synergy ({state.method.toUpperCase()}{multiRep ? `, n=${result.nReplicates}` : ''})</small>
                    <strong>
                      {result.meanScore === null ? '—' : `${result.meanScore > 0 ? '+' : ''}${result.meanScore.toFixed(2)}`}
                      {multiRep && result.meanScoreSd !== null ? ` ± ${result.meanScoreSd.toFixed(2)}` : ''}
                    </strong>
                    <span>{result.interpretation}</span>
                  </div>
                  <div className="syn-kpi">
                    <small>Peak Synergy</small>
                    <strong>
                      {result.maxScore ? `${result.maxScore.value > 0 ? '+' : ''}${result.maxScore.value.toFixed(1)}` : '—'}
                      {multiRep && result.maxScore?.sd ? ` ± ${result.maxScore.sd.toFixed(1)}` : ''}
                    </strong>
                    <span>{result.maxScore ? `${result.maxScore.rowDose} × ${result.maxScore.colDose}` : '—'}</span>
                  </div>
                  <div className="syn-kpi">
                    <small>{state.drugRow} IC50</small>
                    <strong>{result.ic50Row ? `${Number(result.ic50Row.toPrecision(4))} ${state.rowUnit}` : '—'}</strong>
                    <span>Single agent</span>
                  </div>
                  <div className="syn-kpi">
                    <small>{state.drugCol} IC50</small>
                    <strong>{result.ic50Col ? `${Number(result.ic50Col.toPrecision(4))} ${state.colUnit}` : '—'}</strong>
                    <span>Single agent</span>
                  </div>
                </div>
              ) : generalRes && (
                <div className="syn-kpis">
                  <div className="syn-kpi">
                    <small>{state.zLabel || 'Mean'}{multiRep ? ` (n=${generalRes.nReplicates})` : ''}</small>
                    <strong>{generalRes.meanVal !== null ? Number(generalRes.meanVal.toPrecision(4)) : '—'}</strong>
                    <span>{lang === 'kr' ? '전체 평균' : 'Matrix mean'}</span>
                  </div>
                  <div className="syn-kpi syn-pos">
                    <small>{lang === 'kr' ? '최댓값' : 'Maximum'}</small>
                    <strong>{generalRes.maxCell ? Number(generalRes.maxCell.value.toPrecision(4)) : '—'}</strong>
                    <span>{generalRes.maxCell ? `${generalRes.maxCell.rowLabel} × ${generalRes.maxCell.colLabel}` : '—'}</span>
                  </div>
                  <div className="syn-kpi syn-neg">
                    <small>{lang === 'kr' ? '최솟값' : 'Minimum'}</small>
                    <strong>{generalRes.minCell ? Number(generalRes.minCell.value.toPrecision(4)) : '—'}</strong>
                    <span>{generalRes.minCell ? `${generalRes.minCell.rowLabel} × ${generalRes.minCell.colLabel}` : '—'}</span>
                  </div>
                  <div className="syn-kpi">
                    <small>{lang === 'kr' ? '유효 셀' : 'Valid Cells'}</small>
                    <strong>{generalRes.validCount}</strong>
                    <span>{generalRes.rowLabels.length} × {generalRes.colLabels.length}</span>
                  </div>
                </div>
              )}

              {/* General Matrix Colorscale & Display Controls */}
              {isGeneral && (
                <div className="syn-controls">
                  <label>
                    {lang === 'kr' ? '색상 팔레트' : 'Palette'}
                    <select value={state.colorscale ?? 'viridis'} onChange={(e) => setField('colorscale', e.target.value as MatrixColorscale)}>
                      <option value="viridis">Viridis</option>
                      <option value="ylgnbu">YlGnBu</option>
                      <option value="rdbu">RdBu (Diverging)</option>
                      <option value="ylorrd">YlOrRd</option>
                      <option value="blues">Blues</option>
                      <option value="plasma">Plasma</option>
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={!!state.reverseScale} onChange={(e) => setField('reverseScale', e.target.checked)} />
                    {lang === 'kr' ? '색상 반전 (낮을수록 진함)' : 'Reverse'}
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={!!state.centerZero} onChange={(e) => setField('centerZero', e.target.checked)} />
                    {lang === 'kr' ? '0 중심 대칭' : 'Center at 0'}
                  </label>
                  {plotMode === 'heatmap2d' && (
                    <label className="check">
                      <input type="checkbox" checked={state.showValues !== false} onChange={(e) => setField('showValues', e.target.checked)} />
                      {lang === 'kr' ? '수치 표시' : 'Show values'}
                    </label>
                  )}
                  {plotMode === 'contour' && (
                    <label className="check">
                      <input type="checkbox" checked={smoothContour} onChange={(e) => setSmoothContour(e.target.checked)} />
                      {lang === 'kr' ? '부드러운 등고선' : 'Smooth contour'}
                    </label>
                  )}
                  <label>
                    Z range
                    <input value={zMinStr} placeholder="auto" onChange={(e) => setZMinStr(e.target.value)} style={{ width: 46 }} />
                    –
                    <input value={zMaxStr} placeholder="auto" onChange={(e) => setZMaxStr(e.target.value)} style={{ width: 46 }} />
                  </label>
                </div>
              )}

              {plotMode === 'surface3d' && (
                <div className="syn-controls">
                  <label className="check">
                    <input type="checkbox" checked={smooth3d} onChange={(e) => setSmooth3d(e.target.checked)} />
                    {t('smoothSurface')}
                  </label>
                  <label>
                    X scale
                    <input type="range" min={0.3} max={2.5} step={0.1} value={scaleX} onChange={(e) => setScaleX(+e.target.value)} />
                    <span>{scaleX.toFixed(1)}</span>
                  </label>
                  <label>
                    Y scale
                    <input type="range" min={0.3} max={2.5} step={0.1} value={scaleY} onChange={(e) => setScaleY(+e.target.value)} />
                    <span>{scaleY.toFixed(1)}</span>
                  </label>
                  <label>
                    Z scale
                    <input type="range" min={0.2} max={2.5} step={0.1} value={scaleZ} onChange={(e) => setScaleZ(+e.target.value)} />
                    <span>{scaleZ.toFixed(1)}</span>
                  </label>
                  {!isGeneral && (
                    <label>
                      Z range
                      <input value={zMinStr} placeholder="auto" onChange={(e) => setZMinStr(e.target.value)} style={{ width: 46 }} />
                      –
                      <input value={zMaxStr} placeholder="auto" onChange={(e) => setZMaxStr(e.target.value)} style={{ width: 46 }} />
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      camera3dRef.current = null
                      resetCurrentElementPositions()
                      setScaleX(1.2); setScaleY(1.2); setScaleZ(0.7); setZMinStr(''); setZMaxStr(''); setSmooth3d(true)
                      if (plotRef.current) {
                        void Plotly.restyle(plotRef.current, {
                          'colorbar.len': DEFAULT_3D.cbLen,
                          'colorbar.thickness': DEFAULT_3D.cbThickness,
                          'colorbar.x': DEFAULT_3D.cbX,
                          'colorbar.y': DEFAULT_3D.cbY,
                          'colorbar.tickfont.size': Math.max(8, baseFontSize - 1),
                          'colorbar.title.font.size': Math.max(9, baseFontSize),
                        } as Record<string, unknown>, [0])
                        void Plotly.relayout(plotRef.current, {
                          'scene.camera': { eye: BASE_3D_EYE },
                          'title.x': DEFAULT_3D.titleX,
                          'title.y': DEFAULT_3D.titleY,
                          'title.font.size': baseFontSize + 3,
                        } as Record<string, unknown>).then(() => requestAnimationFrame(measureHandles))
                      }
                    }}
                  >
                    {t('reset')}
                  </button>
                </div>
              )}

              {!isGeneral && plotMode === 'slice' && sliceData && (
                <div className="syn-controls slice-bar">
                  <label>
                    {t('fixDrug')}
                    <select
                      value={effectiveAxis}
                      onChange={(e) => {
                        setSliceAxis(e.target.value as 'col' | 'row')
                        setSliceAutoMode('manual')
                      }}
                    >
                      <option value="col">
                        {lang === 'kr'
                          ? `가로축 (→): ${state.drugCol} (${state.drugRow} 비교)`
                          : `Horizontal (→): ${state.drugCol} (compare ${state.drugRow})`}
                      </option>
                      <option value="row">
                        {lang === 'kr'
                          ? `세로축 (↓): ${state.drugRow} (${state.drugCol} 비교)`
                          : `Vertical (↓): ${state.drugRow} (compare ${state.drugCol})`}
                      </option>
                    </select>
                  </label>
                  <label>
                    {t('doseVsZero')}
                    <select
                      value={safeSliceIdx}
                      onChange={(e) => {
                        setSliceAxis(effectiveAxis)
                        setSliceIdx(+e.target.value)
                        setSliceAutoMode('manual')
                      }}
                    >
                      {nonZeroFixed.map((o) => (
                        <option key={o.i} value={o.i}>{o.label} {sliceData.fixedUnit}</option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={sliceNorm} onChange={(e) => setSliceNorm(e.target.checked)} />
                    {t('normZero')}
                  </label>
                  <label>
                    {t('errorBar')}
                    <select value={sliceErr} onChange={(e) => setSliceErr(e.target.value as 'sd' | 'sem')}>
                      <option value="sd">Mean ± SD</option>
                      <option value="sem">Mean ± SEM</option>
                    </select>
                  </label>
                  <div className="slice-mode-group">
                    <button
                      type="button"
                      className={`slice-mode-btn ${sliceAutoMode === 'pos_synergy' ? 'active' : ''}`}
                      disabled={!bestPosSlice}
                      onClick={() => setSliceAutoMode('pos_synergy')}
                      title={lang === 'kr' ? '행 또는 열의 평균 시너지 값이 가장 높은 조합으로 이동' : 'Jump to the row or column with the highest average synergy'}
                    >
                      {t('peakPosSynergy')}
                    </button>
                    <button
                      type="button"
                      className={`slice-mode-btn ${sliceAutoMode === 'max_shift' ? 'active' : ''}`}
                      disabled={!bestShiftSlice}
                      onClick={() => setSliceAutoMode('max_shift')}
                      title={lang === 'kr' ? 'IC50 배수 변화(shift)가 가장 큰 농도 조합으로 이동' : 'Jump to slice with largest IC50 fold shift'}
                    >
                      {t('maxIc50Shift')}
                    </button>
                  </div>
                  <div className="slice-badges">
                    <span><strong>{sliceData.ctrl.name}</strong> IC50: {sliceData.ctrl.ic50 ? `${Number(sliceData.ctrl.ic50.toPrecision(3))} ${sliceData.varyingUnit}` : '—'}</span>
                    <span className="combo-ic50"><strong>{sliceData.combo.name}</strong> IC50: {sliceData.combo.ic50 ? `${Number(sliceData.combo.ic50.toPrecision(3))} ${sliceData.varyingUnit}` : '—'}</span>
                    {currentSliceMeanSyn !== null && (
                      <span className="syn-peak-badge">
                        {sliceAutoMode === 'pos_synergy' ? (lang === 'kr' ? '평균 시너지 최대 · ' : 'Max Avg · ') : ''}
                        Avg Syn: <strong>{currentSliceMeanSyn > 0 ? '+' : ''}{currentSliceMeanSyn.toFixed(1)}%</strong>
                      </span>
                    )}
                    {sliceData.foldShift && (
                      <span className="fold-badge">
                        {sliceAutoMode === 'max_shift' ? (lang === 'kr' ? '최대 shift · ' : 'Max shift · ') : ''}
                        Shift: <strong>{sliceData.foldShift.toFixed(2)}×</strong>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {hasData && (
                <GraphSizeBar
                  width={plotWidth}
                  height={plotHeight}
                  fontSize={baseFontSize}
                  defaultHeight={470}
                  defaultFontSize={12}
                  onChange={(patch) => {
                    if (patch.width !== undefined) setPlotWidth(patch.width)
                    if (patch.height !== undefined) setPlotHeight(patch.height)
                    if (patch.fontSize !== undefined) setBaseFontSize(patch.fontSize)
                  }}
                />
              )}

              {!hasData ? (
                <div className="layout-empty" style={{ margin: '24px 0', padding: '44px 20px' }}>
                  <h3>{t('synergyEmptyTitle')}</h3>
                  <p>{t('synergyEmptySub')}</p>
                </div>
              ) : (
                <>
                  {selectedEl ? (() => {
                    const defC = plotMode === 'surface3d' ? DEFAULT_3D : DEFAULT_2D
                    const curTitleFs = curCustom.titleFontSize ?? (baseFontSize + 3)
                    const curCbLen = curCustom.cbLen ?? defC.cbLen
                    const curCbThick = curCustom.cbThickness ?? defC.cbThickness
                    const curCbFs = curCustom.cbFontSize ?? Math.max(8, baseFontSize - 1)
                    return (
                      <div className="el-inspector" role="toolbar" aria-label={selectedEl === 'title' ? 'Title style editor' : 'Colorbar style editor'}>
                        {selectedEl === 'title' ? (
                          <>
                            <span className="el-inspector-badge">{lang === 'kr' ? '제목 편집' : 'Title'}</span>
                            <label>
                              {lang === 'kr' ? '글씨 크기' : 'Font size'}
                              <span className="font-stepper">
                                <button type="button" onClick={() => updateTitleFontSize(curTitleFs - 1)} title="Decrease font size">A−</button>
                                <input
                                  type="range" min={9} max={32} step={1} value={Math.round(curTitleFs)}
                                  onChange={(e) => updateTitleFontSize(+e.target.value)}
                                />
                                <span className="el-val">{Math.round(curTitleFs)}px</span>
                                <button type="button" onClick={() => updateTitleFontSize(curTitleFs + 1)} title="Increase font size">A+</button>
                              </span>
                            </label>
                            <div className="el-inspector-actions">
                              <button type="button" onClick={centerTitleX}>
                                {lang === 'kr' ? '가운데 정렬' : 'Center X'}
                              </button>
                              <button type="button" onClick={resetSelectedElement}>
                                {t('reset')}
                              </button>
                              <button type="button" className="el-done-btn" onClick={() => setSelectedEl(null)}>
                                {lang === 'kr' ? '완료' : 'Done'}
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="el-inspector-badge">
                              {plotMode === 'viab2d' ? (lang === 'kr' ? '% 막대' : '% Bar') : (lang === 'kr' ? '막대' : 'Bar')}
                            </span>
                            <label>
                              {lang === 'kr' ? '길이' : 'Length'}
                              <input
                                type="range" min={0.15} max={0.95} step={0.02} value={curCbLen}
                                onChange={(e) => updateCbLen(+e.target.value)}
                              />
                              <span className="el-val">{Math.round(curCbLen * 100)}%</span>
                            </label>
                            <label>
                              {lang === 'kr' ? '두께' : 'Width'}
                              <input
                                type="range" min={8} max={30} step={1} value={curCbThick}
                                onChange={(e) => updateCbThickness(+e.target.value)}
                              />
                              <span className="el-val">{curCbThick}px</span>
                            </label>
                            <label>
                              {lang === 'kr' ? '글씨' : 'Font'}
                              <span className="font-stepper">
                                <button type="button" onClick={() => updateCbFontSize(curCbFs - 1)} title="Decrease colorbar font">A−</button>
                                <span className="el-val">{curCbFs}px</span>
                                <button type="button" onClick={() => updateCbFontSize(curCbFs + 1)} title="Increase colorbar font">A+</button>
                              </span>
                            </label>
                            <div className="el-inspector-actions">
                              <button type="button" onClick={resetSelectedElement}>
                                {t('reset')}
                              </button>
                              <button type="button" className="el-done-btn" onClick={() => setSelectedEl(null)}>
                                {lang === 'kr' ? '완료' : 'Done'}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })() : (
                    <div className="el-toolbar-idle">{t('dragElementsHint')}</div>
                  )}
                  <div className="plot-stage">
                    <div
                      className="syn-plot-wrap"
                      ref={wrapRef}
                      style={{
                        width: plotWidth > 0 ? `${plotWidth}px` : '100%',
                        flexShrink: 0,
                      }}
                    >
                      <div
                        ref={plotRef}
                        className="plot syn-plot"
                        style={{
                          width: plotWidth > 0 ? `${plotWidth}px` : '100%',
                          height: `${plotHeight}px`,
                        }}
                        onMouseDown={() => setSelectedEl(null)}
                      />
                      <div className="plot-drag-overlay">
                        {handleBoxes.title && (
                          <div
                            className={`plot-drag-handle ${selectedEl === 'title' ? 'selected' : ''}`}
                            style={{
                              left: handleBoxes.title.left - 5,
                              top: handleBoxes.title.top - 4,
                              width: handleBoxes.title.width + 10,
                              height: handleBoxes.title.height + 8,
                            }}
                            onPointerDown={(e) => startDragElement('title', e)}
                            title={lang === 'kr' ? '클릭하여 글씨 크기 편집 · 드래그하여 이동' : 'Click to edit font size · Drag to move'}
                          >
                            {selectedEl === 'title' && (
                              <span className="drag-tag">{lang === 'kr' ? '제목 · 편집 중' : 'Title · Editing'}</span>
                            )}
                          </div>
                        )}
                        {handleBoxes.colorbar && (
                          <div
                            className={`plot-drag-handle colorbar-handle ${selectedEl === 'colorbar' ? 'selected' : ''}`}
                            style={{
                              left: handleBoxes.colorbar.left - 4,
                              top: handleBoxes.colorbar.top - 4,
                              width: handleBoxes.colorbar.width + 8,
                              height: handleBoxes.colorbar.height + 8,
                            }}
                            onPointerDown={(e) => startDragElement('colorbar', e)}
                            title={lang === 'kr' ? '클릭하여 길이·두께·글씨 편집 · 드래그하여 이동' : 'Click to edit length/width/font · Drag to move'}
                          >
                            {selectedEl === 'colorbar' && (
                              <span className="drag-tag">{lang === 'kr' ? '막대 · 편집 중' : 'Bar · Editing'}</span>
                            )}
                            <div
                              className="cb-resize-knob top"
                              onPointerDown={(e) => startResizeColorbar('top', e)}
                              title={lang === 'kr' ? '드래그하여 막대 길이 조절' : 'Drag to resize colorbar height'}
                            />
                            <div
                              className="cb-resize-knob bottom"
                              onPointerDown={(e) => startResizeColorbar('bottom', e)}
                              title={lang === 'kr' ? '드래그하여 막대 길이 조절' : 'Drag to resize colorbar height'}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
