import { useEffect, useMemo, useRef, useState } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { ExportFormat } from '../api'
import { copyPngBlobToClipboard, copySvgToClipboard, exportSvgAs } from '../engine/export'
import {
  blankSynergyState, computeSliceDoseResponse, computeSynergy, findBestSlice, importSynergyFile,
  parsePastedSynergyBlock, renderSliceToSvg, renderSynergyToSvg, renderViabilityToSvg,
  sampleSynergyState, sampleSynergyTriplicateState, upsampleBicubic,
  type BlankMode, type SynergyInputMode, type SynergyMethod, type SynergyPlate, type SynergyState,
} from '../engine/synergy'
import {
  detectGroupOutliers, detectSpatialPlateOutliers,
  type OutlierSensitivity, type OutlierSuspect,
} from '../engine/outliers'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'

const BASE_3D_EYE = { x: 1.55, y: 1.55, z: 1.05 }
const BASE_3D_DIST = Math.hypot(BASE_3D_EYE.x, BASE_3D_EYE.y, BASE_3D_EYE.z)

function compute3dChrome(scaleZ: number, camZoom: number) {
  const zClamped = Math.max(0.35, Math.min(2.2, camZoom))
  const cbLen = Math.max(0.20, Math.min(0.78, 0.42 * (scaleZ / 0.7) * Math.pow(zClamped, 0.75)))
  const cbX = Math.max(0.68, Math.min(0.90, 0.58 + 0.25 * Math.min(zClamped, 1.25)))
  const titleY = Math.max(0.76, Math.min(0.97, 0.62 + 0.31 * Math.min(zClamped, 1.15)))
  return { cbLen, cbX, titleY }
}

interface Props {
  state: SynergyState
  onChange: (next: SynergyState) => void
  onDownload: (blob: Blob, filename: string) => void
  onError: (msg: string) => void
  onImportFile?: (file: File) => void
  onPasteBlock?: (text: string, targetPlateIndex: number, targetPlateName: string) => void
}

type StepTab = 'raw' | 'blank' | 'viab' | 'syn'
type PlotMode = 'heatmap2d' | 'surface3d' | 'viab2d' | 'slice'

function fmt(v: number | null, dec = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  return Number(v.toFixed(dec)).toString()
}

export function SynergyView({ state, onChange, onDownload, onError, onImportFile, onPasteBlock }: Props) {
  const { t, lang } = useI18n()
  const [step, setStep] = useState<StepTab>('raw')
  const [plotMode, setPlotMode] = useState<PlotMode>('heatmap2d')
  const [nRows, setNRows] = useState(state.rowDoses.length)
  const [nCols, setNCols] = useState(state.colDoses.length)
  const [aggMode, setAggMode] = useState<'single' | 'average'>(() => (state.plates.length > 1 ? 'average' : 'single'))
  const [copiedFlash, setCopiedFlash] = useState(false)
  const [scanOutliers, setScanOutliers] = useState(false)
  const [sensitivity, setSensitivity] = useState<OutlierSensitivity>('standard')

  // 3D Surface controls (smooth bicubic + independent X/Y/Z axis scaling)
  const [smooth3d, setSmooth3d] = useState(true)
  const [scaleX, setScaleX] = useState(1.2)
  const [scaleY, setScaleY] = useState(1.2)
  const [scaleZ, setScaleZ] = useState(0.7)
  const [zMinStr, setZMinStr] = useState('')
  const [zMaxStr, setZMaxStr] = useState('')
  const camera3dRef = useRef<Record<string, unknown> | null>(null)
  const camZoomRef = useRef<number>(1)

  // Slice Dose-Response comparison controls (auto-detects max IC50 shift; user can override anytime)
  const [sliceAxis, setSliceAxis] = useState<'col' | 'row'>('col')
  const [sliceIdx, setSliceIdx] = useState(1)
  const [manualSlice, setManualSlice] = useState(false)
  const [sliceNorm, setSliceNorm] = useState(true)
  const [sliceErr, setSliceErr] = useState<'sd' | 'sem'>('sd')

  const plotRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const synTableRef = useRef<HTMLTableElement>(null)

  useEffect(() => {
    setNRows(state.rowDoses.length)
    setNCols(state.colDoses.length)
  }, [state.rowDoses.length, state.colDoses.length])

  // Automatically switch to Average when multiple replicates exist (and Single data when only 1 plate)
  useEffect(() => {
    setAggMode(state.plates.length > 1 ? 'average' : 'single')
  }, [state.plates.length])

  // Reset manual slice override when plate data or doses change so max IC50 shift is re-detected automatically
  useEffect(() => {
    setManualSlice(false)
  }, [state.plates, state.rowDoses, state.colDoses, state.inputMode, state.blankMode, aggMode])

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

  // Effective axis & fixed dose index: auto-detected max IC50 shift unless manually overridden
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

  // Render Plotly 2D Heatmap, Smooth 3D Surface, % Viability, or Slice Dose-Response Curve
  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    if (!hasData) {
      Plotly.purge(el)
      return
    }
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

      Plotly.react(el, traces, {
        title: { text: sliceTitle, font: { size: 14.5, color: '#0f172a' } },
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
      }, { responsive: true, displaylogo: false })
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
      Plotly.react(el, [{
        type: 'heatmap', z, x: xIdx, y: yIdx,
        colorscale: 'YlGnBu', zmin: 0, zmax: 100, reversescale: true,
        colorbar: { title: { text: '%' }, thickness: 14 },
        hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>%: %{z:.1f}%<extra></extra>`,
        customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
      } as unknown as Plotly.Data], {
        title: { text: `${state.title || 'Dose–response'} — %${multiRep ? ` (n=${result.nReplicates})` : ''}`, font: { size: 15, color: '#0f172a' } },
        xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
        yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
        annotations,
        margin: { l: 74, r: 24, t: 48, b: 60 },
        paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false })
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
        const t = clamped - i
        const a = doses[i], b = doses[i + 1]
        const v = a > 0 && b > 0 ? a * Math.pow(b / a, t) : a + (b - a) * t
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

      const { cbLen, cbX, titleY } = compute3dChrome(scaleZ, camZoomRef.current)
      const activeCam = (camera3dRef.current ?? { eye: BASE_3D_EYE }) as Record<string, unknown>

      Plotly.react(el, [{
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
          len: cbLen,
          lenmode: 'fraction',
          y: 0.5,
          yanchor: 'middle',
          x: cbX,
          xanchor: 'left',
          xpad: 4,
          tickfont: { size: 11, color: '#0f172a' },
        },
      } as unknown as Plotly.Data], {
        title: {
          text: state.title || `${state.drugRow} × ${state.drugCol} (${state.method.toUpperCase()})`,
          font: { size: 15, color: '#0f172a' },
          x: 0.44,
          xanchor: 'center',
          y: titleY,
          yanchor: 'top',
        },
        uirevision: 'synergy-3d-cam',
        hoverlabel: { align: 'left' },
        scene: {
          domain: { x: [0, 0.88], y: [0.02, 0.94] },
          aspectmode: 'manual',
          aspectratio: { x: scaleX, y: scaleY, z: scaleZ },
          xaxis: { title: { text: `${state.drugCol} (${state.colUnit})` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
          yaxis: { title: { text: `${state.drugRow} (${state.rowUnit})` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels },
          zaxis: { title: { text: 'Synergy (%)' }, ...(zRange ? { range: zRange } : {}) },
          camera: activeCam,
        },
        margin: { l: 4, r: 10, t: 28, b: 4 },
        paper_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false })

      // Live-track 3D camera zoom/rotation so colorbar height/position and title follow the 3D surface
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
        adjusting = true
        Promise.all([
          Plotly.restyle(el, { 'colorbar.len': nextChrome.cbLen, 'colorbar.x': nextChrome.cbX } as Record<string, unknown>, [0]),
          Plotly.relayout(el, { 'title.y': nextChrome.titleY } as Record<string, unknown>),
        ]).finally(() => { adjusting = false })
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

    Plotly.react(el, [{
      type: 'heatmap', z, x: xIdx, y: yIdx,
      colorscale: synColorscale, zmin: -absMax, zmax: absMax, zmid: 0,
      colorbar: { title: { text: 'Synergy Score (%)' }, thickness: 14 },
      hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>Synergy: %{customdata[2]}<extra></extra>`,
      customdata: yLabels.map((yl, r) => xLabels.map((xl, c) => {
        const v = result.synergy[r][c], sd = result.synergySd[r][c]
        const txt = v === null ? '—' : (multiRep && sd !== null ? `${v.toFixed(2)} ± ${sd.toFixed(2)}%` : `${v.toFixed(2)}%`)
        return [yl, xl, txt]
      })),
    } as unknown as Plotly.Data], {
      title: { text: state.title || `${state.drugRow} × ${state.drugCol}`, font: { size: 15, color: '#0f172a' } },
      xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
      yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
      annotations,
      margin: { l: 74, r: 24, t: 48, b: 60 },
      paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
    }, { responsive: true, displaylogo: false })
  }, [hasData, state, result, plotMode, multiRep, smooth3d, scaleX, scaleY, scaleZ, zMinStr, zMaxStr, sliceData, sliceErr, sliceTitle])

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

  const exportPlot = async (format: ExportFormat) => {
    try {
      if (plotMode === 'slice' && sliceData) {
        const { svg, width, height } = renderSliceToSvg(sliceData, sliceErr, sliceTitle)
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
        const { svg, width, height } = renderViabilityToSvg(state, result)
        const blob = await exportSvgAs(svg, width, height, format, 300)
        const base = (state.title || `${state.drugRow}_${state.drugCol}_pct`).replace(/[^a-z0-9_-]+/gi, '_')
        onDownload(blob, `${base}.${format}`)
        return
      }
      const { svg, width, height } = renderSynergyToSvg(state, result)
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
      if (plotMode === 'slice' && sliceData) {
        const { svg, width, height } = renderSliceToSvg(sliceData, sliceErr, sliceTitle)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (plotMode === 'viab2d') {
        const { svg, width, height } = renderViabilityToSvg(state, result)
        await copySvgToClipboard(svg, width, height, 300)
      } else if (plotMode === 'heatmap2d') {
        const { svg, width, height } = renderSynergyToSvg(state, result)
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

  const scoreClass = result.meanScore === null ? '' : result.meanScore > 10 ? 'syn-pos' : result.meanScore < -10 ? 'syn-neg' : 'syn-add'

  return (
    <div className="synergy-page">
      <div className="layout-bar">
        <label>
          {t('model')}
          <select value={state.method} onChange={(e) => setField('method', e.target.value as SynergyMethod)}>
            <option value="bliss">Bliss Independence</option>
            <option value="hsa">HSA (Highest Single Agent)</option>
            <option value="loewe">Loewe Additivity</option>
            <option value="zip">ZIP (Zero Interaction Potency)</option>
          </select>
        </label>
        <label>
          {t('input')}
          <select value={state.inputMode} onChange={(e) => setField('inputMode', e.target.value as SynergyInputMode)}>
            <option value="raw_viability">Raw absorbance/RLU (higher = 100%)</option>
            <option value="viability_pct">% (0–100)</option>
            <option value="inhibition_pct">% Inhibition (0–100)</option>
          </select>
        </label>
        <label>
          Blank
          <select value={state.blankMode} onChange={(e) => setField('blankMode', e.target.value as BlankMode)}>
            <option value="row">Per-row blank col</option>
            <option value="mean">Mean of blanks</option>
            <option value="fixed">Fixed value</option>
            <option value="none">None (already subtracted)</option>
          </select>
        </label>
        {state.blankMode === 'fixed' && (
          <input value={state.fixedBlank} onChange={(e) => setField('fixedBlank', e.target.value)}
            placeholder="0.08" style={{ width: 64 }} />
        )}
        <label>
          {t('grid')}
          <input type="number" min={2} max={24} value={nRows} onChange={(e) => setNRows(+e.target.value)} style={{ width: 46 }} />
          ×
          <input type="number" min={2} max={24} value={nCols} onChange={(e) => setNCols(+e.target.value)} style={{ width: 46 }} />
          <button onClick={applyShape}>{t('apply')}</button>
        </label>
        <div className="layout-actions">
          <button onClick={() => fileRef.current?.click()} title="Import CSV/TSV or multi-sheet XLSX (each sheet = 1 replicate)">
            {t('importCsvXlsx')}
          </button>
          <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileImport(f); e.target.value = '' }} />
          <button onClick={() => onChange(blankSynergyState())}>{t('clear')}</button>
          <div className="view-tabs" role="tablist" title="Single active plate vs Average of all replicates">
            <button
              type="button"
              className={aggMode === 'single' ? 'active' : ''}
              onClick={() => setAggMode('single')}
            >
              {t('singleData')}
            </button>
            <button
              type="button"
              className={aggMode === 'average' ? 'active' : ''}
              onClick={() => setAggMode('average')}
            >
              {t('average')}{state.plates.length > 1 ? ` (n=${state.plates.length})` : ''}
            </button>
          </div>
          <select
            value=""
            title="Load sample dataset"
            onChange={(e) => {
              if (e.target.value === '1') onChange(sampleSynergyState())
              if (e.target.value === '3') onChange(sampleSynergyTriplicateState())
            }}
          >
            <option value="" disabled>{t('sampleEllipsis')}</option>
            <option value="1">Sample (1 Rep)</option>
            <option value="3">Sample (3 Reps)</option>
          </select>
          <span className="sep" />
          <button disabled={!hasData} onClick={copyPlot} title={t('copyTransparentTip')}>
            {copiedFlash ? t('copied') : t('copyGraph')}
          </button>
          <button className="primary" onClick={() => exportPlot('png')}>PNG</button>
          <button onClick={() => exportPlot('svg')}>SVG</button>
          <button onClick={() => exportPlot('pdf')}>PDF</button>
          <button onClick={exportCsv}>CSV</button>
        </div>
      </div>

      {hasData && result.error && <div className="error inline">{result.error}</div>}

      <div className="synergy-panes">
        <div className="pane left">
          <div className="syn-meta">
            <label title="Left vertical dose column (↓)">
              {t('vertDrug')} <input value={state.drugRow} onChange={(e) => setField('drugRow', e.target.value)} />
            </label>
            <label>{t('unit')} <input value={state.rowUnit} onChange={(e) => setField('rowUnit', e.target.value)} style={{ width: 50 }} /></label>
            <label title="Top horizontal dose row (→)">
              {t('horizDrug')} <input value={state.drugCol} onChange={(e) => setField('drugCol', e.target.value)} />
            </label>
            <label>{t('unit')} <input value={state.colUnit} onChange={(e) => setField('colUnit', e.target.value)} style={{ width: 50 }} /></label>
            <button type="button" onClick={swapDrugNames} title={t('swapDrugsTip')}>{t('swapDrugs')}</button>
          </div>

          <div className="rep-bar">
            <span className="rep-label">{t('plates')}</span>
            {state.plates.map((pl, idx) => (
              <span key={idx} className={`rep-chip ${idx === activeIdx ? 'active' : ''}`}>
                <button type="button" className="rep-sel" onClick={() => setField('activePlate', idx)}>{pl.name}</button>
                {state.plates.length > 1 && (
                  <button type="button" className="rep-del" title="Remove replicate" onClick={() => removeReplicate(idx)}>×</button>
                )}
              </span>
            ))}
            <button type="button" className="rep-add" onClick={addReplicate}>{t('addRep')}</button>
            <button
              type="button"
              className={`outlier-btn ${scanOutliers ? 'active' : ''}`}
              style={{ marginLeft: 'auto' }}
              onClick={() => setScanOutliers((v) => !v)}
              title={lang === 'kr' ? '반복 플레이트 간 또는 인접 웰 대비 튀는 값 의심 셀 찾기' : 'Find suspected outliers across replicates or neighboring wells'}
            >
              {lang === 'kr' ? '⚠ 튀는 값 찾기' : '⚠ Find outliers'}
              {scanOutliers && synSuspects.length > 0 ? ` (${synSuspects.length})` : ''}
            </button>
          </div>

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

        <div className="pane right">
          <div className="syn-right-head">
            <input className="syn-title-input" value={state.title} placeholder="Heatmap title"
              onChange={(e) => setField('title', e.target.value)} />
            <div className="view-tabs">
              <button className={plotMode === 'heatmap2d' ? 'active' : ''} onClick={() => setPlotMode('heatmap2d')}>2D Synergy</button>
              <button className={plotMode === 'surface3d' ? 'active' : ''} onClick={() => setPlotMode('surface3d')}>3D Surface</button>
              <button className={plotMode === 'viab2d' ? 'active' : ''} onClick={() => setPlotMode('viab2d')}>%</button>
              <button className={plotMode === 'slice' ? 'active' : ''} onClick={() => setPlotMode('slice')}>Slice Curve</button>
            </div>
          </div>

          <div className="syn-kpis">
            <div className={`syn-kpi ${scoreClass}`}>
              <small>Mean Synergy ({state.method.toUpperCase()}{multiRep ? `, n=${result.nReplicates}` : ''})</small>
              <strong>
                {result.meanScore !== null ? `${result.meanScore >= 0 ? '+' : ''}${result.meanScore.toFixed(2)}` : '—'}
                {multiRep && result.meanScoreSd !== null ? ` ± ${result.meanScoreSd.toFixed(2)}` : ''}
              </strong>
              <span>{result.interpretation}</span>
            </div>
            <div className="syn-kpi">
              <small>Peak Synergy</small>
              <strong>
                {result.maxScore ? `${result.maxScore.value >= 0 ? '+' : ''}${result.maxScore.value.toFixed(1)}` : '—'}
                {multiRep && result.maxScore?.sd ? ` ± ${result.maxScore.sd.toFixed(1)}` : ''}
              </strong>
              <span>{result.maxScore ? `${result.maxScore.rowDose} × ${result.maxScore.colDose}` : '—'}</span>
            </div>
            <div className="syn-kpi">
              <small>{state.drugRow} IC50</small>
              <strong>{result.ic50Row !== null ? `${fmt(result.ic50Row, 3)} ${state.rowUnit}` : '—'}</strong>
              <span>Single agent</span>
            </div>
            <div className="syn-kpi">
              <small>{state.drugCol} IC50</small>
              <strong>{result.ic50Col !== null ? `${fmt(result.ic50Col, 3)} ${state.colUnit}` : '—'}</strong>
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
                  setScaleX(1.2); setScaleY(1.2); setScaleZ(0.7); setZMinStr(''); setZMaxStr(''); setSmooth3d(true)
                  if (plotRef.current) {
                    const ch = compute3dChrome(0.7, 1)
                    void Plotly.restyle(plotRef.current, { 'colorbar.len': ch.cbLen, 'colorbar.x': ch.cbX } as Record<string, unknown>, [0])
                    void Plotly.relayout(plotRef.current, { 'scene.camera': { eye: BASE_3D_EYE }, 'title.y': ch.titleY } as Record<string, unknown>)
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
                  <option value="sd">SD</option>
                  <option value="sem">SEM</option>
                </select>
              </label>
              {manualSlice && bestSlice && (
                <button type="button" onClick={() => setManualSlice(false)} title="Jump to axis & dose with largest IC50 fold shift">
                  {t('autoMaxShift')}
                </button>
              )}
              <div className="slice-badges">
                <span><b>{sliceData.ctrl.name}</b> IC50: {fmt(sliceData.ctrl.ic50, 3)} {sliceData.varyingUnit}</span>
                <span className="combo-ic50"><b>{sliceData.combo.name}</b> IC50: {fmt(sliceData.combo.ic50, 3)} {sliceData.varyingUnit}</span>
                {sliceData.foldShift !== null && (
                  <span className="fold-badge">
                    IC50 shift: <b>{sliceData.foldShift.toFixed(2)}×</b>
                    {!manualSlice && bestSlice ? ' (max)' : ''}
                  </span>
                )}
              </div>
            </div>
          )}

          {!hasData && (
            <div className="empty" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 32, textAlign: 'center' }}>
              <p style={{ margin: 0, fontWeight: 600, color: '#334155' }}>{t('synergyEmptyTitle')}</p>
              <p style={{ margin: 0, fontSize: 12.5, color: '#64748b' }}>{t('synergyEmptySub')}</p>
            </div>
          )}
          <div ref={plotRef} className="plot syn-plot" style={hasData ? undefined : { display: 'none' }} />
        </div>
      </div>
    </div>
  )
}
