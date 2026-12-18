import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { ExportFormat } from '../api'
import { copyPngBlobToClipboard, copySvgToClipboard, exportSvgAs } from '../engine/export'
import {
  blankSynergyState, computeSliceDoseResponse, computeSynergy, findBestSlice, importSynergyFile,
  parsePastedSynergyBlock, renderSliceToSvg, renderSynergyToSvg, renderViabilityToSvg,
  sampleSynergyState, sampleSynergyTriplicateState, upsampleBicubic,
  type BlankMode, type SynergyInputMode, type SynergyMethod, type SynergyPlate,
  type SynergyState, type SynergySvgLayoutOverride,
} from '../engine/synergy'
import {
  detectGroupOutliers, detectSpatialPlateOutliers,
  type OutlierSensitivity, type OutlierSuspect,
} from '../engine/outliers'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'
import type { ViewExportActions } from '../viewActions'

const BASE_3D_EYE = { x: 1.55, y: 1.55, z: 1.05 }
const BASE_3D_DIST = Math.hypot(BASE_3D_EYE.x, BASE_3D_EYE.y, BASE_3D_EYE.z)

function compute3dChrome(scaleZ: number, camZoom: number) {
  const zClamped = Math.max(0.35, Math.min(2.2, camZoom))
  const cbLen = Math.max(0.18, Math.min(0.75, 0.36 * (scaleZ / 0.7) * Math.pow(zClamped, 0.75)))
  // Snug right beside the right corner of the 3D surface box with zero overlap
  const cbX = Math.max(0.62, Math.min(0.88, 0.56 + 0.19 * Math.min(zClamped, 1.35)))
  const cbY = 0.48
  const titleX = 0.45
  const titleY = Math.max(0.68, Math.min(0.96, 0.57 + 0.27 * Math.min(zClamped, 1.35)))
  return { cbLen, cbX, cbY, titleX, titleY }
}

interface BoxRect {
  left: number
  top: number
  width: number
  height: number
}

interface CustomPlotLayout {
  titlePos?: { x: number; y: number }
  cbPos?: { x: number; y: number }
  cbLen?: number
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
type PlotMode = 'heatmap2d' | 'surface3d' | 'viab2d' | 'slice'

function fmt(v: number | null, dec = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  return Number(v.toFixed(dec)).toString()
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function SynergyView({
  state, onChange, onDownload, onError, onImportFile, onPasteBlock, actionsRef, sidebarOpen = true,
}: Props) {
  const { t, lang } = useI18n()
  const [step, setStep] = useState<StepTab>('raw')
  const [plotMode, setPlotMode] = useState<PlotMode>('heatmap2d')
  const [nRows, setNRows] = useState(state.rowDoses.length)
  const [nCols, setNCols] = useState(state.colDoses.length)
  const [aggMode, setAggMode] = useState<'single' | 'average'>(() => (state.plates.length > 1 ? 'average' : 'single'))
  const [copiedFlash, setCopiedFlash] = useState(false)
  const [scanOutliers, setScanOutliers] = useState(false)
  const [sensitivity, setSensitivity] = useState<OutlierSensitivity>('standard')
  const [platesOpen, setPlatesOpen] = useState(true)
  const [examplesOpen, setExamplesOpen] = useState(true)

  // 3D Surface controls (smooth bicubic + independent X/Y/Z axis scaling)
  const [smooth3d, setSmooth3d] = useState(true)
  const [scaleX, setScaleX] = useState(1.2)
  const [scaleY, setScaleY] = useState(1.2)
  const [scaleZ, setScaleZ] = useState(0.7)
  const [zMinStr, setZMinStr] = useState('')
  const [zMaxStr, setZMaxStr] = useState('')
  const camera3dRef = useRef<Record<string, unknown> | null>(null)
  const camZoomRef = useRef<number>(1)

  // Interactive selectable & draggable Title and Colorbar per plot mode
  const [customLayouts, setCustomLayouts] = useState<Partial<Record<PlotMode, CustomPlotLayout>>>({})
  const customLayoutsRef = useRef(customLayouts)
  customLayoutsRef.current = customLayouts
  const [selectedEl, setSelectedEl] = useState<'title' | 'colorbar' | null>(null)
  const [handleBoxes, setHandleBoxes] = useState<{ title: BoxRect | null; colorbar: BoxRect | null }>({
    title: null,
    colorbar: null,
  })
  const curCustom = customLayouts[plotMode] ?? {}
  const hasCustomLayout = !!(curCustom.titlePos || curCustom.cbPos || curCustom.cbLen !== undefined)

  // Slice Dose-Response comparison controls (auto-detects max IC50 shift; user can override anytime)
  const [sliceAxis, setSliceAxis] = useState<'col' | 'row'>('col')
  const [sliceIdx, setSliceIdx] = useState(1)
  const [manualSlice, setManualSlice] = useState(false)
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
    setManualSlice(false)
  }, [state.plates, state.rowDoses, state.colDoses, state.inputMode, state.blankMode, aggMode])

  useEffect(() => {
    setSelectedEl(null)
  }, [plotMode])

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
  const multiRep = aggMode === 'average' && result.nReplicates > 1

  const synSuspects = useMemo<OutlierSuspect[]>(() => {
    if (!scanOutliers || !hasData) return []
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

  const bestSlice = useMemo(
    () => (hasData && plotMode === 'slice' ? findBestSlice(effectiveState, result, sliceNorm) : null),
    [hasData, plotMode, effectiveState, result, sliceNorm],
  )

  const effectiveAxis = !manualSlice && bestSlice ? bestSlice.axis : sliceAxis
  const fixedDoses = effectiveAxis === 'col' ? result.colDoses : result.rowDoses
  const fixedLabels = effectiveAxis === 'col' ? state.colDoses : state.rowDoses
  const nonZeroFixed = fixedDoses
    .map((d, i) => ({ d, i, label: fixedLabels[i] || String(d) }))
    .filter((o) => o.d > 0)
  const targetIdx = !manualSlice && bestSlice ? bestSlice.fixedIdx : sliceIdx
  const safeSliceIdx = nonZeroFixed.some((o) => o.i === targetIdx)
    ? targetIdx
    : (nonZeroFixed[Math.min(3, Math.max(0, nonZeroFixed.length - 1))]?.i ?? 1)

  const sliceData = useMemo(
    () => (hasData && plotMode === 'slice' ? computeSliceDoseResponse(effectiveState, result, effectiveAxis, safeSliceIdx, sliceNorm) : null),
    [hasData, effectiveState, result, plotMode, effectiveAxis, safeSliceIdx, sliceNorm],
  )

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

  /** Read the current effective (x, y, len) of Title or Colorbar for starting a drag/nudge. */
  const getCurrentElementCoords = useCallback(() => {
    const c = customLayoutsRef.current[plotMode] ?? {}
    if (plotMode === 'surface3d') {
      const ch = compute3dChrome(scaleZ, camZoomRef.current)
      return {
        titlePos: c.titlePos ?? { x: ch.titleX, y: ch.titleY },
        cbPos: c.cbPos ?? { x: ch.cbX, y: ch.cbY },
        cbLen: c.cbLen ?? ch.cbLen,
      }
    }
    if (plotMode === 'slice') {
      return {
        titlePos: c.titlePos ?? { x: 0.5, y: 0.96 },
        cbPos: { x: 1.01, y: 0.5 },
        cbLen: 0.9,
      }
    }
    return {
      titlePos: c.titlePos ?? { x: 0.5, y: 0.96 },
      cbPos: c.cbPos ?? { x: 1.01, y: 0.5 },
      cbLen: c.cbLen ?? 0.92,
    }
  }, [plotMode, scaleZ])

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
    let rafId = 0

    const applyPos = (nx: number, ny: number) => {
      if (kind === 'title') {
        void Plotly.relayout(el, { 'title.x': nx, 'title.y': ny } as Record<string, unknown>).then(measureHandles)
      } else {
        void Plotly.restyle(el, { 'colorbar.x': nx, 'colorbar.y': ny } as Record<string, unknown>, [0]).then(measureHandles)
      }
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX
      const dy = ev.clientY - startClientY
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
    let rafId = 0

    const applyLen = (len: number) => {
      void Plotly.restyle(el, { 'colorbar.len': len } as Record<string, unknown>, [0]).then(measureHandles)
    }

    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startClientY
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
      applyLen(latestLen)
      setCustomLayouts((prev) => ({
        ...prev,
        [plotMode]: { ...(prev[plotMode] ?? {}), cbLen: latestLen },
      }))
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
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
        void Plotly.restyle(el, { 'colorbar.x': nextPos.x, 'colorbar.y': nextPos.y } as Record<string, unknown>, [0]).then(measureHandles)
        setCustomLayouts((prev) => ({ ...prev, [plotMode]: { ...(prev[plotMode] ?? {}), cbPos: nextPos } }))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedEl, hasData, plotMode, getCurrentElementCoords, measureHandles])

  const resetCurrentElementPositions = () => {
    setCustomLayouts((prev) => {
      const next = { ...prev }
      delete next[plotMode]
      return next
    })
    setSelectedEl(null)
  }

  // Render Plotly 2D Heatmap, Smooth 3D Surface, % Heatmap, or Slice Dose-Response Curve
  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    if (!hasData) {
      Plotly.purge(el)
      setHandleBoxes({ title: null, colorbar: null })
      return
    }
    const xLabels = state.colDoses.map((d, i) => d || String(result.colDoses[i]))
    const yLabels = state.rowDoses.map((d, i) => d || String(result.rowDoses[i]))
    const xIdx = xLabels.map((_, i) => i)
    const yIdx = yLabels.map((_, i) => i)
    const synColorscale: [number, string][] = [
      [0, '#08306b'], [0.25, '#4292c6'], [0.5, '#f7f7f7'], [0.75, '#ef6548'], [1, '#67001f'],
    ]
    const custom = customLayouts[plotMode] ?? {}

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
        title: {
          text: sliceTitle,
          font: { size: 14.5, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? 0.5, xanchor: 'center',
          y: custom.titlePos?.y ?? 0.96, yanchor: 'top',
        },
        xaxis: {
          title: { text: `${sliceData.varyingDrug} Concentration${sliceData.varyingUnit ? ` (${sliceData.varyingUnit})` : ''}` },
          tickmode: 'array', tickvals: sliceData.xPlot, ticktext: sliceData.doseLabels,
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.5, gridcolor: '#e2e8f0',
        },
        yaxis: {
          title: { text: sliceData.normalizeToZero ? 'Relative (%)' : '%' },
          range: [0, 112],
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.5, gridcolor: '#e2e8f0',
        },
        legend: { x: 0.98, y: 0.98, xanchor: 'right', yanchor: 'top', bgcolor: 'rgba(255,255,255,0.88)', bordercolor: '#e2e8f0', borderwidth: 1 },
        margin: { l: 68, r: 22, t: 48, b: 56 },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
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
          font: { size: multiRep ? 10.5 : 11, color: v > 55 ? '#ffffff' : '#0f172a', family: 'Arial, sans-serif' },
        })
      }))
      void Plotly.react(el, [{
        type: 'heatmap', z, x: xIdx, y: yIdx,
        colorscale: 'YlGnBu', zmin: 0, zmax: 100, reversescale: true,
        colorbar: {
          title: { text: '%' },
          thickness: 14,
          len: custom.cbLen ?? 0.92,
          lenmode: 'fraction',
          x: custom.cbPos?.x ?? 1.01,
          xanchor: 'left',
          xpad: 4,
          y: custom.cbPos?.y ?? 0.5,
          yanchor: 'middle',
        },
        hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>%: %{z:.1f}%<extra></extra>`,
        customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
      } as unknown as Plotly.Data], {
        title: {
          text: `${state.title || 'Dose–response'} — %${multiRep ? ` (n=${result.nReplicates})` : ''}`,
          font: { size: 15, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? 0.5, xanchor: 'center',
          y: custom.titlePos?.y ?? 0.96, yanchor: 'top',
        },
        xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
        yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
        annotations,
        margin: { l: 74, r: 24, t: 48, b: 60 },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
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

      const ch = compute3dChrome(scaleZ, camZoomRef.current)
      const activeCam = (camera3dRef.current ?? { eye: BASE_3D_EYE }) as Record<string, unknown>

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
          title: { text: 'Synergy (%)', side: 'right', font: { size: 12, color: '#0f172a' } },
          thickness: 14,
          len: custom.cbLen ?? ch.cbLen,
          lenmode: 'fraction',
          y: custom.cbPos?.y ?? ch.cbY,
          yanchor: 'middle',
          x: custom.cbPos?.x ?? ch.cbX,
          xanchor: 'left',
          xpad: 2,
          tickfont: { size: 11, color: '#0f172a' },
        },
      } as unknown as Plotly.Data], {
        title: {
          text: state.title || `${state.drugRow} × ${state.drugCol} (${state.method.toUpperCase()})`,
          font: { size: 15, color: '#0f172a' },
          xref: 'container', yref: 'container',
          x: custom.titlePos?.x ?? ch.titleX,
          xanchor: 'center',
          y: custom.titlePos?.y ?? ch.titleY,
          yanchor: 'top',
        },
        uirevision: 'synergy-3d-cam',
        hoverlabel: { align: 'left' },
        scene: {
          domain: { x: [0.06, 0.84], y: [0.02, 0.92] },
          aspectmode: 'manual',
          aspectratio: { x: scaleX, y: scaleY, z: scaleZ },
          xaxis: { title: { text: `${state.drugCol} (${state.colUnit})` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
          yaxis: { title: { text: `${state.drugRow} (${state.rowUnit})` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels },
          zaxis: { title: { text: 'Synergy (%)' }, ...(zRange ? { range: zRange } : {}) },
          camera: activeCam,
        },
        margin: { l: 10, r: 8, t: 24, b: 4 },
        paper_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))

      // Live-track 3D camera zoom/rotation so auto colorbar height/position and title follow the 3D surface
      const gd = el as unknown as {
        on?: (ev: string, fn: (d: Record<string, unknown>) => void) => void
        removeAllListeners?: (ev: string) => void
        _fullLayout?: { scene?: { _scene?: { getCamera?: () => Record<string, unknown> } } }
      }
      gd.removeAllListeners?.('plotly_relayout')
      let adjusting = false
      gd.on?.('plotly_relayout', (evData) => {
        if (adjusting) return
        const cam = (evData['scene.camera'] as Record<string, unknown> | undefined)
          ?? gd._fullLayout?.scene?._scene?.getCamera?.()
        if (!cam) return
        camera3dRef.current = cam
        const eye = cam.eye as { x?: number; y?: number; z?: number } | undefined
        if (!eye || eye.x === undefined || eye.y === undefined || eye.z === undefined) return
        const dist = Math.hypot(eye.x, eye.y, eye.z)
        if (!(dist > 1e-6)) return
        const nextZoom = Math.max(0.35, Math.min(2.2, BASE_3D_DIST / dist))
        if (Math.abs(nextZoom - camZoomRef.current) < 0.03) return
        camZoomRef.current = nextZoom
        const nextChrome = compute3dChrome(scaleZ, nextZoom)
        const c3 = customLayoutsRef.current.surface3d ?? {}
        const restylePatch: Record<string, unknown> = {}
        if (c3.cbLen === undefined) restylePatch['colorbar.len'] = nextChrome.cbLen
        if (!c3.cbPos) restylePatch['colorbar.x'] = nextChrome.cbX
        const relayoutPatch: Record<string, unknown> = {}
        if (!c3.titlePos) relayoutPatch['title.y'] = nextChrome.titleY

        const jobs: Promise<unknown>[] = []
        adjusting = true
        if (Object.keys(restylePatch).length) jobs.push(Plotly.restyle(el, restylePatch, [0]))
        if (Object.keys(relayoutPatch).length) jobs.push(Plotly.relayout(el, relayoutPatch))
        Promise.all(jobs).finally(() => {
          adjusting = false
          requestAnimationFrame(measureHandles)
        })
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
        font: { size: multiRep ? 10.5 : 11.5, color: dark ? '#ffffff' : '#1e293b', family: 'Arial, sans-serif' },
      })
    }))

    void Plotly.react(el, [{
      type: 'heatmap', z, x: xIdx, y: yIdx,
      colorscale: synColorscale, zmin: -absMax, zmax: absMax, zmid: 0,
      colorbar: {
        title: { text: 'Synergy Score (%)' },
        thickness: 14,
        len: custom.cbLen ?? 0.92,
        lenmode: 'fraction',
        x: custom.cbPos?.x ?? 1.01,
        xanchor: 'left',
        xpad: 4,
        y: custom.cbPos?.y ?? 0.5,
        yanchor: 'middle',
      },
      hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>Synergy: %{customdata[2]}<extra></extra>`,
      customdata: yLabels.map((yl, r) => xLabels.map((xl, c) => {
        const v = result.synergy[r][c], sd = result.synergySd[r][c]
        const txt = v === null ? '—' : (multiRep && sd !== null ? `${v.toFixed(2)} ± ${sd.toFixed(2)}%` : `${v.toFixed(2)}%`)
        return [yl, xl, txt]
      })),
    } as unknown as Plotly.Data], {
      title: {
        text: state.title || `${state.drugRow} × ${state.drugCol}`,
        font: { size: 15, color: '#0f172a' },
        xref: 'container', yref: 'container',
        x: custom.titlePos?.x ?? 0.5, xanchor: 'center',
        y: custom.titlePos?.y ?? 0.96, yanchor: 'top',
      },
      xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
      yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
      annotations,
      margin: { l: 74, r: 24, t: 48, b: 60 },
      paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
    }, { responsive: true, displaylogo: false }).then(() => requestAnimationFrame(measureHandles))
  }, [hasData, state, result, plotMode, multiRep, smooth3d, scaleX, scaleY, scaleZ, zMinStr, zMaxStr, sliceData, sliceErr, sliceTitle, customLayouts, measureHandles])

  const setField = <K extends keyof SynergyState>(k: K, v: SynergyState[K]) => onChange({ ...state, [k]: v })

  const updateActivePlate = (patch: Partial<SynergyPlate>) => {
    const plates = state.plates.map((pl, idx) => (idx === activeIdx ? { ...pl, ...patch } : pl))
    onChange({ ...state, plates })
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
    const dosesEmpty = state.colDoses.every((v) => !v.trim())
    const targetC = dosesEmpty && c0 === 0
      ? Math.max(2, Math.min(24, vals.length))
      : Math.max(state.colDoses.length, Math.min(24, c0 + vals.length))
    const colDoses = Array.from({ length: targetC }, (_, c) => state.colDoses[c] ?? '')
    vals.forEach((v, i) => { if (c0 + i < targetC) colDoses[c0 + i] = v })
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: pl.raw.map((row) => Array.from({ length: targetC }, (_, c) => row[c] ?? '')),
    }))
    onChange({ ...state, colDoses, plates })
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
    const dosesEmpty = state.rowDoses.every((v) => !v.trim())
    const targetR = dosesEmpty && r0 === 0
      ? Math.max(2, Math.min(24, vals.length))
      : Math.max(state.rowDoses.length, Math.min(24, r0 + vals.length))
    const rowDoses = Array.from({ length: targetR }, (_, r) => state.rowDoses[r] ?? '')
    vals.forEach((v, i) => { if (r0 + i < targetR) rowDoses[r0 + i] = v })
    const C = state.colDoses.length
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: Array.from({ length: targetR }, (_, r) => Array.from({ length: C }, (_, c) => pl.raw[r]?.[c] ?? '')),
      blanks: Array.from({ length: targetR }, (_, r) => pl.blanks[r] ?? ''),
    }))
    onChange({ ...state, rowDoses, plates })
  }

  const applyShape = () => {
    const R = Math.max(2, Math.min(24, Math.round(nRows) || 2))
    const C = Math.max(2, Math.min(24, Math.round(nCols) || 2))
    const rowDoses = Array.from({ length: R }, (_, r) => state.rowDoses[r] ?? String(r === 0 ? 0 : r))
    const colDoses = Array.from({ length: C }, (_, c) => state.colDoses[c] ?? String(c === 0 ? 0 : c))
    const plates = state.plates.map((pl) => ({
      ...pl,
      raw: Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => pl.raw[r]?.[c] ?? '')),
      blanks: Array.from({ length: R }, (_, r) => pl.blanks[r] ?? ''),
    }))
    onChange({ ...state, rowDoses, colDoses, plates })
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

  const getLive3dCamera = (el: HTMLDivElement) => {
    const gd = el as unknown as {
      _fullLayout?: { scene?: { _scene?: { getCamera?: () => Record<string, unknown> } } }
    }
    return gd._fullLayout?.scene?._scene?.getCamera?.() ?? camera3dRef.current ?? { eye: BASE_3D_EYE }
  }

  const getSvgOverride = (): SynergySvgLayoutOverride | undefined => {
    const c = customLayoutsRef.current[plotMode]
    if (!c || (!c.titlePos && !c.cbPos && c.cbLen === undefined)) return undefined
    return { titlePos: c.titlePos ?? null, cbPos: c.cbPos ?? null, cbLen: c.cbLen ?? null }
  }

  const exportPlot = async (format: ExportFormat) => {
    try {
      const ov = getSvgOverride()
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
      if (plotMode === 'slice' && sliceData) {
        const { svg, width, height } = renderSliceToSvg(sliceData, sliceErr, sliceTitle, ov)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (plotMode === 'viab2d') {
        const { svg, width, height } = renderViabilityToSvg(state, result, ov)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (plotMode === 'heatmap2d') {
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

  return (
    <div className="app-layout">
      <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileImport(f); e.target.value = '' }} />

      {sidebarOpen && (
        <aside className="sidebar">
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
                    <button type="button" className="btn btn-sm" onClick={() => onChange(blankSynergyState())}>{t('clear')}</button>
                  </div>
                </div>
              )}
            </div>

            <div className={`run-folder ${examplesOpen ? 'open' : ''}`}>
              <button type="button" className="run-folder-head" onClick={() => setExamplesOpen((o) => !o)}>
                <span>{examplesOpen ? '▾' : '▸'} {t('examplesSec')}</span>
                <span className="badge">2</span>
              </button>
              {examplesOpen && (
                <div className="run-folder-body">
                  <div className="sample-item" onClick={() => onChange(sampleSynergyState())}>
                    <div className="sample-item-top"><strong>PKC412 × CBS201133</strong></div>
                    <div className="sample-badges">
                      <span className="badge">7×7</span>
                      <span className="badge badge-teal">1 Rep</span>
                    </div>
                  </div>
                  <div className="sample-item" onClick={() => onChange(sampleSynergyTriplicateState())}>
                    <div className="sample-item-top"><strong>PKC412 × CBS201133</strong></div>
                    <div className="sample-badges">
                      <span className="badge">7×7</span>
                      <span className="badge badge-teal">3 Reps (Mean±SD)</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="sb-section">
            <div className="sec-title">{t('synergySettingsSec')}</div>
            <div className="sb-field">
              <label>{t('model')}</label>
              <select value={state.method} onChange={(e) => setField('method', e.target.value as SynergyMethod)}>
                <option value="bliss">Bliss Independence</option>
                <option value="hsa">HSA (Highest Single Agent)</option>
                <option value="loewe">Loewe Additivity</option>
                <option value="zip">ZIP (Zero Interaction Potency)</option>
              </select>
            </div>
            <div className="sb-field">
              <label>{t('input')}</label>
              <select value={state.inputMode} onChange={(e) => setField('inputMode', e.target.value as SynergyInputMode)}>
                <option value="raw_viability">Raw absorbance/RLU (higher = 100%)</option>
                <option value="viability_pct">% (0–100)</option>
                <option value="inhibition_pct">% Inhibition (0–100)</option>
              </select>
            </div>
            <div className="sb-field">
              <label>Blank</label>
              <select value={state.blankMode} onChange={(e) => setField('blankMode', e.target.value as BlankMode)}>
                <option value="row">Per-row blank col</option>
                <option value="mean">Mean of blanks</option>
                <option value="fixed">Fixed value</option>
                <option value="none">None (already subtracted)</option>
              </select>
            </div>
            {state.blankMode === 'fixed' && (
              <div className="sb-field">
                <label>Fixed Blank</label>
                <input value={state.fixedBlank} onChange={(e) => setField('fixedBlank', e.target.value)} placeholder="0.08" />
              </div>
            )}
            <div className="sb-field">
              <label>{t('grid')}</label>
              <div className="sb-inline">
                <input type="number" min={2} max={24} value={nRows} onChange={(e) => setNRows(+e.target.value)} />
                <span>×</span>
                <input type="number" min={2} max={24} value={nCols} onChange={(e) => setNCols(+e.target.value)} />
                <button type="button" className="btn btn-sm" onClick={applyShape}>{t('apply')}</button>
              </div>
            </div>
            <div className="sb-field">
              <label>{lang === 'kr' ? '계산 모드' : 'Aggregation'}</label>
              <div className="seg-2">
                <button type="button" className={aggMode === 'single' ? 'active' : ''} onClick={() => setAggMode('single')}>
                  {t('singleData')}
                </button>
                <button type="button" className={aggMode === 'average' ? 'active' : ''} onClick={() => setAggMode('average')}>
                  {t('average')}{state.plates.length > 1 ? ` (n=${state.plates.length})` : ''}
                </button>
              </div>
            </div>
          </div>

          <div className="sb-section">
            <div className="sec-title">{t('drugsAxesSec')}</div>
            <div className="sb-row-drug">
              <div className="sb-field">
                <label>{t('vertDrug')}</label>
                <input value={state.drugRow} onChange={(e) => setField('drugRow', e.target.value)} />
              </div>
              <div className="sb-field sb-unit">
                <label>{t('unit')}</label>
                <input value={state.rowUnit} onChange={(e) => setField('rowUnit', e.target.value)} />
              </div>
            </div>
            <div className="sb-row-drug">
              <div className="sb-field">
                <label>{t('horizDrug')}</label>
                <input value={state.drugCol} onChange={(e) => setField('drugCol', e.target.value)} />
              </div>
              <div className="sb-field sb-unit">
                <label>{t('unit')}</label>
                <input value={state.colUnit} onChange={(e) => setField('colUnit', e.target.value)} />
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={swapDrugNames} title={t('swapDrugsTip')}>
              {t('swapDrugs')}
            </button>
          </div>

          <div className="privacy-box">
            <span>🔒</span>
            <span>{t('privacyNotice')}</span>
          </div>
        </aside>
      )}

      <main className="main-content">
        {hasData && result.error && <div className="error inline">{result.error}</div>}

        <div className="synergy-panes">
          <div className="card">
            <div className="card-head">
              <div className="card-title">
                {t('dataTable')}
                <span className="badge">{activePlate.name}</span>
                {multiRep && <span className="badge badge-teal">Mean (n={result.nReplicates})</span>}
              </div>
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
            </div>

            <div className="card-body">
              {scanOutliers && (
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
                {([
                  ['raw', `1. Raw + Blank (${activePlate.name})`],
                  ['blank', `2. Blank Sub. (${activePlate.name})`],
                  ['viab', multiRep ? `3. % (Mean ± SD)` : '3. %'],
                  ['syn', multiRep ? `4. Synergy (Mean ± SD)` : '4. Synergy Matrix'],
                ] as [StepTab, string][]).map(([id, lbl]) => (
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
                              placeholder="dose"
                              onPaste={(e) => handleColDosePaste(c, e)}
                              onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, -1, c)}
                              onChange={(e) => {
                                const colDoses = state.colDoses.map((v, i) => (i === c ? e.target.value : v))
                                onChange({ ...state, colDoses })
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
                              placeholder="dose"
                              onPaste={(e) => handleRowDosePaste(r, e)}
                              onKeyDown={(e) => handleGridKeyNav(e, synTableRef.current, r, -1)}
                              onChange={(e) => {
                                const rowDoses = state.rowDoses.map((v, i) => (i === r ? e.target.value : v))
                                onChange({ ...state, rowDoses })
                              }}
                            />
                          </td>
                          {row.map((val, c) => {
                            const isEx = (activePlate.excluded ?? []).includes(`${r}:${c}`)
                            const suspect = !isEx ? activeSuspectMap.get(`${r}:${c}`) : undefined
                            const tip = isEx
                              ? (lang === 'kr' ? '제외됨 — 우클릭으로 다시 포함' : 'Excluded — right-click to include')
                              : suspect
                                ? (lang === 'kr'
                                    ? `⚠ 튀는 값 의심 (${suspect.reason}, 나머지 평균 ${suspect.othersMean.toFixed(1)}%) — 우클릭으로 제외`
                                    : `⚠ Suspected outlier (${suspect.reason}, others mean ${suspect.othersMean.toFixed(1)}%) — right-click to exclude`)
                                : (lang === 'kr' ? '우클릭으로 튀는 값 제외 (빈칸과 동일하게 평균에서 제외)' : 'Right-click to exclude outlier from average')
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
                        {state.colDoses.map((d, c) => <th key={c}>{d}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {(step === 'blank' ? result.blankSubtracted : step === 'viab' ? result.viabilityPct : result.synergy).map((row, r) => (
                        <tr key={r}>
                          <td className="dose-cell">{state.rowDoses[r]}</td>
                          {row.map((v, c) => {
                            const sd = step === 'viab' ? result.viabilitySd[r][c] : step === 'syn' ? result.synergySd[r][c] : null
                            const cls = step === 'syn' && v !== null
                              ? (v >= 5 ? 'cell-pos' : v <= -5 ? 'cell-neg' : '')
                              : ''
                            const dec = step === 'blank' ? 4 : 1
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
                <button className={plotMode === 'heatmap2d' ? 'active' : ''} onClick={() => setPlotMode('heatmap2d')}>2D Synergy</button>
                <button className={plotMode === 'surface3d' ? 'active' : ''} onClick={() => setPlotMode('surface3d')}>3D Surface</button>
                <button className={plotMode === 'viab2d' ? 'active' : ''} onClick={() => setPlotMode('viab2d')}>%</button>
                <button className={plotMode === 'slice' ? 'active' : ''} onClick={() => setPlotMode('slice')}>Slice Curve</button>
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
                {hasCustomLayout && (
                  <button type="button" className="btn btn-sm" onClick={resetCurrentElementPositions}>
                    {t('resetElementPos')}
                  </button>
                )}
              </div>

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
                  <label>
                    Z range
                    <input value={zMinStr} placeholder="auto" onChange={(e) => setZMinStr(e.target.value)} style={{ width: 46 }} />
                    –
                    <input value={zMaxStr} placeholder="auto" onChange={(e) => setZMaxStr(e.target.value)} style={{ width: 46 }} />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      camera3dRef.current = null
                      camZoomRef.current = 1
                      resetCurrentElementPositions()
                      setScaleX(1.2); setScaleY(1.2); setScaleZ(0.7); setZMinStr(''); setZMaxStr(''); setSmooth3d(true)
                      if (plotRef.current) {
                        const ch = compute3dChrome(0.7, 1)
                        void Plotly.restyle(plotRef.current, { 'colorbar.len': ch.cbLen, 'colorbar.x': ch.cbX, 'colorbar.y': ch.cbY } as Record<string, unknown>, [0])
                        void Plotly.relayout(plotRef.current, {
                          'scene.camera': { eye: BASE_3D_EYE },
                          'title.x': ch.titleX,
                          'title.y': ch.titleY,
                        } as Record<string, unknown>).then(() => requestAnimationFrame(measureHandles))
                      }
                    }}
                  >
                    {t('reset')}
                  </button>
                </div>
              )}

              {plotMode === 'slice' && sliceData && (
                <div className="syn-controls slice-bar">
                  <label>
                    {t('fixDrug')}
                    <select
                      value={effectiveAxis}
                      onChange={(e) => {
                        setSliceAxis(e.target.value as 'col' | 'row')
                        setManualSlice(true)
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
                        setManualSlice(true)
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
                  {manualSlice && bestSlice && (
                    <button type="button" onClick={() => setManualSlice(false)} title="Revert to auto-detected max IC50 shift slice">
                      {t('autoMaxShift')}
                    </button>
                  )}
                  <div className="slice-badges">
                    <span><strong>{sliceData.ctrl.name}</strong> IC50: {sliceData.ctrl.ic50 ? `${Number(sliceData.ctrl.ic50.toPrecision(3))} ${sliceData.varyingUnit}` : '—'}</span>
                    <span className="combo-ic50"><strong>{sliceData.combo.name}</strong> IC50: {sliceData.combo.ic50 ? `${Number(sliceData.combo.ic50.toPrecision(3))} ${sliceData.varyingUnit}` : '—'}</span>
                    {sliceData.foldShift && (
                      <span className="fold-badge">
                        {!manualSlice && bestSlice ? 'Auto max · ' : ''}Shift: <strong>{sliceData.foldShift.toFixed(2)}×</strong>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {!hasData ? (
                <div className="layout-empty" style={{ margin: '24px 0', padding: '44px 20px' }}>
                  <h3>{t('synergyEmptyTitle')}</h3>
                  <p>{t('synergyEmptySub')}</p>
                </div>
              ) : (
                <>
                  <div className="syn-plot-wrap" ref={wrapRef}>
                    <div
                      ref={plotRef}
                      className="plot syn-plot"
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
                          title={lang === 'kr' ? '드래그하여 제목 위치 이동' : 'Drag to move graph title'}
                        >
                          {selectedEl === 'title' && (
                            <span className="drag-tag">{lang === 'kr' ? '제목 · 이동' : 'Title · Move'}</span>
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
                          title={lang === 'kr' ? '드래그하여 Synergy 막대 이동 · 상/하 핸들로 크기 조절' : 'Drag to move colorbar · Drag top/bottom handles to resize'}
                        >
                          {selectedEl === 'colorbar' && (
                            <span className="drag-tag">{lang === 'kr' ? '막대 · 이동/크기' : 'Bar · Move/Resize'}</span>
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
                  <p className="hint-sm">{t('dragElementsHint')}</p>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
