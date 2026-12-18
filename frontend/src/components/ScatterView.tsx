import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { ExportFormat } from '../api'
import { copySvgToClipboard, exportSvgAs } from '../engine/export'
import {
  blankScatterSheet, computeFacs, computeVolcano, FACS_DENSITY_STOPS, FACS_GROUP_PALETTE,
  importScatterFile, parsePastedScatterText, renderFacsToSvg, renderVolcanoToSvg,
  sampleFacsCd4Cd8Sheet, sampleFacsFscSscSheet, sampleRgbStops, sampleVolcanoSheet,
  type FacsAxisScale, type FacsRenderMode, type ScatterKind, type ScatterSheet,
  type VolcanoXMode, type VolcanoYMode,
} from '../engine/scatterPlots'
import { GraphSizeBar } from './GraphSizeBar'
import { handleGridKeyNav } from '../utils/gridNav'
import { useI18n } from '../i18n'
import type { ViewExportActions } from '../viewActions'

const FONT = 'Arial, Helvetica, sans-serif'
const MAX_EDITABLE_ROWS = 200

interface Props {
  sheets: ScatterSheet[]
  activeIdx: number
  onChangeSheets: (next: ScatterSheet[], nextActiveIdx?: number) => void
  onDownload: (blob: Blob, filename: string) => void
  onError: (msg: string) => void
  actionsRef?: MutableRefObject<ViewExportActions | null>
  sidebarOpen?: boolean
}

export function ScatterView({
  sheets, activeIdx, onChangeSheets, onDownload, onError, actionsRef, sidebarOpen = true,
}: Props) {
  const { t, lang } = useI18n()
  const [sheetsOpen, setSheetsOpen] = useState(true)
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [copiedFlash, setCopiedFlash] = useState(false)
  const plotRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const safeIdx = Math.min(Math.max(0, activeIdx), Math.max(0, sheets.length - 1))
  const sheet = sheets[safeIdx] ?? sheets[0]

  const patchSheet = (patch: Partial<ScatterSheet>) => {
    onChangeSheets(sheets.map((s, i) => (i === safeIdx ? { ...s, ...patch } : s)))
  }

  const addSheet = (kind: ScatterKind = sheet.kind) => {
    const next = blankScatterSheet(kind, `Sheet ${sheets.length + 1}`)
    onChangeSheets([...sheets, next], sheets.length)
  }

  const removeSheet = (idx: number) => {
    if (sheets.length <= 1) return
    const next = sheets.filter((_, i) => i !== idx)
    onChangeSheets(next, Math.min(safeIdx > idx ? safeIdx - 1 : safeIdx, next.length - 1))
  }

  const clearSheets = () => {
    onChangeSheets([blankScatterSheet(sheet.kind, 'Sheet 1')], 0)
  }

  const loadExample = (ex: ScatterSheet) => {
    onChangeSheets(sheets.map((s, i) => (i === safeIdx ? ex : s)))
  }

  const volcano = useMemo(
    () => (sheet.kind === 'volcano' ? computeVolcano(sheet) : null),
    [sheet],
  )
  const facs = useMemo(
    () => (sheet.kind === 'facs' ? computeFacs(sheet) : null),
    [sheet],
  )

  const hasData = sheet.kind === 'volcano'
    ? (volcano?.points.length ?? 0) > 0
    : (facs?.points.length ?? 0) > 0

  // Render Plotly interactive graph
  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    if (!hasData) {
      Plotly.purge(el)
      return
    }
    const fs = sheet.fontSize || 13
    const plotW = sheet.plotWidth > 0 ? sheet.plotWidth : undefined
    const plotH = sheet.plotHeight || 460
    const mL = Math.round(54 + fs * 1.5)
    const mT = sheet.title ? Math.round(32 + fs * 1.6) : 24
    const mB = Math.round(44 + fs * 1.5)

    if (sheet.kind === 'volcano' && volcano) {
      const xs = volcano.points.map((p) => p.x)
      const ys = volcano.points.map((p) => p.y)
      const maxAbsX = Math.max(volcano.fcCutoff + 0.5, ...xs.map((v) => Math.abs(v)), 1)
      const absX = maxAbsX * 1.18
      const yMax = Math.max(volcano.yCutoff * 1.35, ...(ys.length ? ys : [2])) * 1.15
      const ms = sheet.markerSize || 6
      const useGl = volcano.points.length > 1500
      const traceType = (useGl ? 'scattergl' : 'scatter') as 'scatter'

      const traces: Plotly.Data[] = [
        {
          type: traceType,
          mode: 'markers',
          name: `NS (${volcano.ns.length})`,
          x: volcano.ns.map((p) => p.x),
          y: volcano.ns.map((p) => p.y),
          text: volcano.ns.map((p) => p.label),
          marker: { color: '#94a3b8', size: Math.max(3, ms * 0.85), opacity: 0.6 },
          hovertemplate: '<b>%{text}</b><br>log2FC: %{x:.3f}<br>-log10(p): %{y:.3f}<extra>NS</extra>',
        },
        {
          type: traceType,
          mode: 'markers',
          name: `Down (${volcano.down.length})`,
          x: volcano.down.map((p) => p.x),
          y: volcano.down.map((p) => p.y),
          text: volcano.down.map((p) => p.label),
          marker: { color: '#2563eb', size: ms, opacity: 0.88 },
          hovertemplate: '<b>%{text}</b><br>log2FC: %{x:.3f}<br>-log10(p): %{y:.3f}<extra>Down</extra>',
        },
        {
          type: traceType,
          mode: 'markers',
          name: `Up (${volcano.up.length})`,
          x: volcano.up.map((p) => p.x),
          y: volcano.up.map((p) => p.y),
          text: volcano.up.map((p) => p.label),
          marker: { color: '#dc2626', size: ms, opacity: 0.88 },
          hovertemplate: '<b>%{text}</b><br>log2FC: %{x:.3f}<br>-log10(p): %{y:.3f}<extra>Up</extra>',
        },
      ]

      const shapes: Partial<Plotly.Shape>[] = [
        {
          type: 'line', xref: 'paper', x0: 0, x1: 1, y0: volcano.yCutoff, y1: volcano.yCutoff,
          line: { color: '#64748b', width: 1.3, dash: 'dash' },
        },
      ]
      if (volcano.fcCutoff > 0) {
        shapes.push(
          { type: 'line', yref: 'paper', y0: 0, y1: 1, x0: -volcano.fcCutoff, x1: -volcano.fcCutoff, line: { color: '#64748b', width: 1.3, dash: 'dash' } },
          { type: 'line', yref: 'paper', y0: 0, y1: 1, x0: volcano.fcCutoff, x1: volcano.fcCutoff, line: { color: '#64748b', width: 1.3, dash: 'dash' } },
        )
      }

      // Edge-aware & collision-staggered gene annotations
      const sortedLabels = [...volcano.labeled].sort((a, b) => b.y - a.y)
      const placed: { x: number; y: number; ay: number }[] = []
      const annotations: Partial<Plotly.Annotations>[] = sortedLabels.map((pt) => {
        const nearRight = pt.x > maxAbsX * 0.72
        const nearLeft = pt.x < -maxAbsX * 0.72
        const ax = nearRight ? -26 : nearLeft ? 26 : (pt.x >= 0 ? 22 : -22)
        let ay = -16
        for (const prev of placed) {
          const dxNorm = Math.abs(pt.x - prev.x) / (absX || 1)
          const dyNorm = Math.abs(pt.y - prev.y) / (yMax || 1)
          if (dxNorm < 0.22 && dyNorm < 0.085) {
            ay = prev.ay < 0 ? 18 : -24
          }
        }
        placed.push({ x: pt.x, y: pt.y, ay })
        return {
          x: pt.x,
          y: pt.y,
          text: `<b>${pt.label}</b>`,
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: '#94a3b8',
          ax,
          ay,
          font: { size: Math.max(8, fs - 2), family: FONT, color: pt.status === 'up' ? '#991b1b' : pt.status === 'down' ? '#1e40af' : '#334155' },
          bgcolor: 'rgba(255,255,255,0.82)',
        }
      })

      void Plotly.react(el, traces, {
        width: plotW,
        height: plotH,
        title: sheet.title ? { text: `<b>${sheet.title}</b>`, font: { size: fs + 4, family: FONT, color: '#0f172a' }, y: 0.98 } : undefined,
        xaxis: {
          title: { text: `<b>${sheet.xLabel || 'log2(Fold Change)'}</b>`, font: { size: fs + 2, family: FONT } },
          range: [-absX, absX],
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.8, tickcolor: '#000',
          tickfont: { size: fs, family: FONT, color: '#000' }, showgrid: false, zeroline: false,
        },
        yaxis: {
          title: { text: `<b>${sheet.yLabel || '-log10(p-value)'}</b>`, font: { size: fs + 2, family: FONT } },
          range: [0, yMax],
          showline: true, linewidth: 2, linecolor: '#000', ticks: 'outside', tickwidth: 1.8, tickcolor: '#000',
          tickfont: { size: fs, family: FONT, color: '#000' }, showgrid: false, zeroline: false,
        },
        shapes,
        annotations,
        showlegend: true,
        legend: {
          orientation: 'h',
          x: 0.5, xanchor: 'center',
          y: 1.02, yanchor: 'bottom',
          bgcolor: 'rgba(255,255,255,0.85)',
          font: { size: Math.max(9, fs - 1), family: FONT },
        },
        margin: { l: mL, r: 24, t: mT + 22, b: mB },
        paper_bgcolor: '#ffffff',
        plot_bgcolor: '#ffffff',
      }, { displaylogo: false, responsive: !plotW }).then(() => {
        if (plotRef.current === el) Plotly.Plots.resize(el)
      })
      return
    }

    if (sheet.kind === 'facs' && facs) {
      const ms = sheet.markerSize || 4.5
      const traces: Plotly.Data[] = []

      if (sheet.facsMode === 'group') {
        facs.groups.forEach((grp, i) => {
          const pts = facs.points.filter((p) => p.group === grp)
          traces.push({
            type: 'scattergl',
            mode: 'markers',
            name: `${grp} (${pts.length})`,
            x: pts.map((p) => p.tx),
            y: pts.map((p) => p.ty),
            customdata: pts.map((p) => [p.rawX, p.rawY]),
            marker: { color: FACS_GROUP_PALETTE[i % FACS_GROUP_PALETTE.length], size: ms, opacity: 0.78 },
            hovertemplate: `${grp}<br>${sheet.xLabel}: %{customdata[0]:.4g}<br>${sheet.yLabel}: %{customdata[1]:.4g}<extra></extra>`,
          })
        })
      } else {
        traces.push({
          type: 'scattergl',
          mode: 'markers',
          name: 'Events',
          showlegend: false,
          x: facs.points.map((p) => p.tx),
          y: facs.points.map((p) => p.ty),
          customdata: facs.points.map((p) => [p.rawX, p.rawY, p.group]),
          marker: {
            color: facs.points.map((p) => sampleRgbStops(FACS_DENSITY_STOPS, p.density)),
            size: ms,
            opacity: sheet.facsMode === 'contour' ? 0.52 : 0.85,
          },
          hovertemplate: '%{customdata[2]}<br>X: %{customdata[0]:.4g}<br>Y: %{customdata[1]:.4g}<extra></extra>',
        })
        if (sheet.facsMode === 'contour') {
          traces.push({
            type: 'histogram2dcontour',
            x: facs.points.map((p) => p.tx),
            y: facs.points.map((p) => p.ty),
            ncontours: 12,
            contours: { coloring: 'none', showlines: true },
            line: { color: '#0f172a', width: 1.1 },
            showscale: false,
            hoverinfo: 'skip',
            showlegend: false,
          } as unknown as Plotly.Data)
        }
      }

      const shapes: Partial<Plotly.Shape>[] = []
      const annotations: Partial<Plotly.Annotations>[] = []
      if (facs.quadrants) {
        const q = facs.quadrants
        shapes.push(
          { type: 'line', yref: 'paper', y0: 0, y1: 1, x0: q.gateTx, x1: q.gateTx, line: { color: '#0f172a', width: 1.5, dash: 'dash' } },
          { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: q.gateTy, y1: q.gateTy, line: { color: '#0f172a', width: 1.5, dash: 'dash' } },
        )
        const qFont = { size: Math.max(9, fs - 1), family: FONT, color: '#0f172a' }
        const qBg = 'rgba(255,255,255,0.82)'
        annotations.push(
          { xref: 'paper', yref: 'paper', x: 0.02, y: 0.98, xanchor: 'left', yanchor: 'top', showarrow: false, text: `<b>Q1: ${q.q1.pct.toFixed(1)}%</b>`, font: qFont, bgcolor: qBg },
          { xref: 'paper', yref: 'paper', x: 0.98, y: 0.98, xanchor: 'right', yanchor: 'top', showarrow: false, text: `<b>Q2: ${q.q2.pct.toFixed(1)}%</b>`, font: qFont, bgcolor: qBg },
          { xref: 'paper', yref: 'paper', x: 0.02, y: 0.02, xanchor: 'left', yanchor: 'bottom', showarrow: false, text: `<b>Q3: ${q.q3.pct.toFixed(1)}%</b>`, font: qFont, bgcolor: qBg },
          { xref: 'paper', yref: 'paper', x: 0.98, y: 0.02, xanchor: 'right', yanchor: 'bottom', showarrow: false, text: `<b>Q4: ${q.q4.pct.toFixed(1)}%</b>`, font: qFont, bgcolor: qBg },
        )
      }

      void Plotly.react(el, traces, {
        width: plotW,
        height: plotH,
        title: sheet.title ? { text: `<b>${sheet.title}</b>`, font: { size: fs + 4, family: FONT, color: '#0f172a' } } : undefined,
        xaxis: {
          title: { text: `<b>${sheet.xLabel || 'Marker A'}</b>`, font: { size: fs + 2, family: FONT } },
          range: facs.xRange,
          tickmode: 'array', tickvals: facs.xTicks.vals, ticktext: facs.xTicks.text,
          showline: true, mirror: true, linewidth: 1.8, linecolor: '#000', ticks: 'outside', tickwidth: 1.6, tickcolor: '#000',
          tickfont: { size: fs, family: FONT, color: '#000' }, showgrid: false, zeroline: false,
        },
        yaxis: {
          title: { text: `<b>${sheet.yLabel || 'Marker B'}</b>`, font: { size: fs + 2, family: FONT } },
          range: facs.yRange,
          tickmode: 'array', tickvals: facs.yTicks.vals, ticktext: facs.yTicks.text,
          showline: true, mirror: true, linewidth: 1.8, linecolor: '#000', ticks: 'outside', tickwidth: 1.6, tickcolor: '#000',
          tickfont: { size: fs, family: FONT, color: '#000' }, showgrid: false, zeroline: false,
        },
        shapes,
        annotations,
        showlegend: sheet.facsMode === 'group' && facs.groups.length > 1,
        legend: { x: 1.02, y: 1, font: { size: Math.max(9, fs - 1), family: FONT } },
        margin: { l: mL, r: sheet.facsMode === 'group' ? 24 : 20, t: mT, b: mB },
        paper_bgcolor: '#ffffff',
        plot_bgcolor: '#ffffff',
      }, { displaylogo: false, responsive: !plotW }).then(() => {
        if (plotRef.current === el) Plotly.Plots.resize(el)
      })
    }
  }, [hasData, sheet, volcano, facs])

  useEffect(() => {
    const el = plotRef.current
    return () => { if (el) Plotly.purge(el) }
  }, [])

  const exportPlot = async (format: ExportFormat) => {
    if (!hasData) return
    try {
      const rendered = sheet.kind === 'volcano' && volcano
        ? renderVolcanoToSvg(sheet, volcano)
        : facs
          ? renderFacsToSvg(sheet, facs)
          : null
      if (!rendered) return
      const blob = await exportSvgAs(rendered.svg, rendered.width, rendered.height, format, 300)
      const base = (sheet.title || sheet.name || sheet.kind).replace(/[^a-z0-9_-]+/gi, '_')
      onDownload(blob, `${base}.${format}`)
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const copyPlot = async () => {
    if (!hasData) return
    try {
      const rendered = sheet.kind === 'volcano' && volcano
        ? renderVolcanoToSvg(sheet, volcano)
        : facs
          ? renderFacsToSvg(sheet, facs)
          : null
      if (!rendered) return
      await copySvgToClipboard(rendered.svg, rendered.width, rendered.height, 300)
      setCopiedFlash(true)
      setTimeout(() => setCopiedFlash(false), 1600)
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const exportCsv = () => {
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    if (sheet.kind === 'volcano' && volcano) {
      const lines = [['Label', 'log2FC', '-log10(p)', 'Raw X', 'Raw Y', 'Status'].join(',')]
      volcano.points.forEach((p) => lines.push([p.label, p.x.toFixed(4), p.y.toFixed(4), p.rawX, p.rawY, p.status.toUpperCase()].map(q).join(',')))
      onDownload(new Blob([lines.join('\n')], { type: 'text/csv' }), 'volcano_results.csv')
      return
    }
    if (sheet.kind === 'facs' && facs) {
      const lines = [['Quadrant', 'Count', 'Percent (%)'].join(',')]
      if (facs.quadrants) {
        const qs = facs.quadrants
        lines.push(['Q1 (UL: X- Y+)', qs.q1.count, qs.q1.pct.toFixed(2)].map(q).join(','))
        lines.push(['Q2 (UR: X+ Y+)', qs.q2.count, qs.q2.pct.toFixed(2)].map(q).join(','))
        lines.push(['Q3 (LL: X- Y-)', qs.q3.count, qs.q3.pct.toFixed(2)].map(q).join(','))
        lines.push(['Q4 (LR: X+ Y-)', qs.q4.count, qs.q4.pct.toFixed(2)].map(q).join(','))
      }
      onDownload(new Blob([lines.join('\n')], { type: 'text/csv' }), 'facs_quadrants.csv')
    }
  }

  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = { copy: copyPlot, exportFormat: exportPlot, exportCsv, canExport: hasData }
    return () => { actionsRef.current = null }
  })

  const handlePaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    patchSheet(parsePastedScatterText(text, sheet))
  }

  const handleFile = async (f: File) => {
    try {
      const next = await importScatterFile(f, sheet)
      onChangeSheets(sheets.map((s, i) => (i === safeIdx ? { ...next, name: f.name.replace(/\.[^.]+$/, '') } : s)))
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const switchKind = (kind: ScatterKind) => {
    if (sheet.kind === kind) return
    patchSheet({
      kind,
      xLabel: kind === 'volcano' ? 'log2(Fold Change)' : 'Marker A (FITC-A)',
      yLabel: kind === 'volcano' ? '-log10(p-value)' : 'Marker B (PE-A)',
      markerSize: kind === 'volcano' ? 6 : 4.5,
    })
  }

  const shownVolcanoRows = sheet.volcanoRows.slice(0, MAX_EDITABLE_ROWS)
  const shownFacsRows = sheet.facsRows.slice(0, MAX_EDITABLE_ROWS)

  return (
    <div className="app-layout">
      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".csv,.tsv,.txt,.xlsx,.xls"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFile(f); e.target.value = '' }}
      />

      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sb-section">
            <div className="sec-title">{lang === 'kr' ? '플롯 유형' : 'Plot Type'}</div>
            <div className="seg-2">
              <button type="button" className={sheet.kind === 'volcano' ? 'active' : ''} onClick={() => switchKind('volcano')}>
                Volcano Plot
              </button>
              <button type="button" className={sheet.kind === 'facs' ? 'active' : ''} onClick={() => switchKind('facs')}>
                FACS Dot Plot
              </button>
            </div>
          </div>

          <div className="sb-section">
            <div className="sec-title">{t('dataSheetsSec')} ({sheets.length})</div>

            <div className={`run-folder ${sheetsOpen ? 'open' : ''}`}>
              <button type="button" className="run-folder-head" onClick={() => setSheetsOpen((o) => !o)}>
                <span>{sheetsOpen ? '▾' : '▸'} {lang === 'kr' ? '활성 시트' : 'Active Sheets'}</span>
                <span className="badge">{sheets.length}</span>
              </button>
              {sheetsOpen && (
                <div className="run-folder-body">
                  {sheets.map((sh, idx) => (
                    <div
                      key={sh.id}
                      className={`sample-item ${idx === safeIdx ? 'active' : ''}`}
                      onClick={() => onChangeSheets(sheets, idx)}
                    >
                      <div className="sample-item-top">
                        <strong>{sh.name}</strong>
                        {sheets.length > 1 && (
                          <button
                            type="button"
                            className="sample-del"
                            onClick={(e) => { e.stopPropagation(); removeSheet(idx) }}
                            title={lang === 'kr' ? '시트 삭제' : 'Remove sheet'}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      <div className="sample-badges">
                        <span className="badge">{sh.kind === 'volcano' ? 'Volcano' : 'FACS'}</span>
                        <span className="badge badge-teal">
                          {sh.kind === 'volcano' ? `${sh.volcanoRows.length} rows` : `${sh.facsRows.length} cells`}
                        </span>
                      </div>
                    </div>
                  ))}
                  <div className="sb-row-2" style={{ marginTop: 4 }}>
                    <button type="button" className="btn btn-sm" onClick={() => addSheet()}>{t('addSheet')}</button>
                    <button type="button" className="btn btn-sm" onClick={clearSheets}>{t('clear')}</button>
                  </div>
                </div>
              )}
            </div>

            <div className={`run-folder ${examplesOpen ? 'open' : ''}`}>
              <button type="button" className="run-folder-head" onClick={() => setExamplesOpen((o) => !o)}>
                <span>{examplesOpen ? '▾' : '▸'} {t('examplesSec')}</span>
                <span className="badge">3</span>
              </button>
              {examplesOpen && (
                <div className="run-folder-body">
                  <div className="sample-item" onClick={() => loadExample(sampleVolcanoSheet())}>
                    <div className="sample-item-top"><strong>RNA-seq Volcano</strong></div>
                    <div className="sample-badges">
                      <span className="badge badge-rose">Volcano</span>
                      <span className="badge badge-teal">420 genes</span>
                    </div>
                  </div>
                  <div className="sample-item" onClick={() => loadExample(sampleFacsCd4Cd8Sheet())}>
                    <div className="sample-item-top"><strong>FACS CD4 vs CD8</strong></div>
                    <div className="sample-badges">
                      <span className="badge">FACS</span>
                      <span className="badge badge-teal">1,200 cells · Biexp</span>
                    </div>
                  </div>
                  <div className="sample-item" onClick={() => loadExample(sampleFacsFscSscSheet())}>
                    <div className="sample-item-top"><strong>FACS FSC vs SSC</strong></div>
                    <div className="sample-badges">
                      <span className="badge">FACS</span>
                      <span className="badge badge-teal">1,000 cells · Linear</span>
                    </div>
                  </div>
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
        <div className="panes">
          {/* Left Pane: Input Data Table */}
          <div className="card pane-card">
            <div className="card-head">
              <div className="card-title">
                {t('dataTable')}
                <span className="badge">{sheet.name}</span>
                <span className="badge badge-teal">
                  {sheet.kind === 'volcano'
                    ? `${volcano?.points.length ?? 0} ${lang === 'kr' ? '항목' : 'items'}`
                    : `${facs?.points.length ?? 0} ${lang === 'kr' ? '이벤트' : 'events'}`}
                </span>
              </div>
              <div className="card-head-actions">
                <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                  {t('importCsvXlsx')}
                </button>
              </div>
            </div>

            <div className="card-body">
              {sheet.kind === 'volcano' ? (
                <>
                  <div className="scatter-controls">
                    <label>
                      {lang === 'kr' ? 'X 열 형식' : 'X Column'}
                      <select value={sheet.xMode} onChange={(e) => patchSheet({ xMode: e.target.value as VolcanoXMode })}>
                        <option value="log2fc">log2(Fold Change)</option>
                        <option value="fc">Raw Fold Change (auto log2)</option>
                      </select>
                    </label>
                    <label>
                      {lang === 'kr' ? 'Y 열 형식' : 'Y Column'}
                      <select value={sheet.yMode} onChange={(e) => patchSheet({ yMode: e.target.value as VolcanoYMode })}>
                        <option value="pvalue">p-value / adj.p (auto -log10)</option>
                        <option value="neglog10p">-log10(p-value)</option>
                      </select>
                    </label>
                  </div>

                  <div className="scatter-table-wrap">
                    <table ref={tableRef} className="scatter-grid">
                      <thead>
                        <tr>
                          <th className="rn">#</th>
                          <th>Gene / Protein</th>
                          <th>{sheet.xMode === 'fc' ? 'Fold Change' : 'log2(FC)'}</th>
                          <th>{sheet.yMode === 'pvalue' ? 'p-value' : '-log10(p)'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownVolcanoRows.map((row, r) => {
                          const st = volcano?.rowStatus.get(r)
                          return (
                            <tr key={r} className={st === 'up' ? 'st-up' : st === 'down' ? 'st-down' : undefined}>
                              <td className="rn">{r + 1}</td>
                              <td>
                                <input
                                  data-nav={`${r}:0`}
                                  value={row.label}
                                  placeholder="Gene"
                                  onPaste={handlePaste}
                                  onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 0)}
                                  onChange={(e) => {
                                    const next = sheet.volcanoRows.map((it, i) => (i === r ? { ...it, label: e.target.value } : it))
                                    patchSheet({ volcanoRows: next })
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  className="num"
                                  data-nav={`${r}:1`}
                                  value={row.x}
                                  placeholder="0.0"
                                  onPaste={handlePaste}
                                  onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 1)}
                                  onChange={(e) => {
                                    const next = sheet.volcanoRows.map((it, i) => (i === r ? { ...it, x: e.target.value } : it))
                                    patchSheet({ volcanoRows: next })
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  className="num"
                                  data-nav={`${r}:2`}
                                  value={row.y}
                                  placeholder="0.05"
                                  onPaste={handlePaste}
                                  onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 2)}
                                  onChange={(e) => {
                                    const next = sheet.volcanoRows.map((it, i) => (i === r ? { ...it, y: e.target.value } : it))
                                    patchSheet({ volcanoRows: next })
                                  }}
                                />
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {sheet.volcanoRows.length > MAX_EDITABLE_ROWS && (
                      <div className="scatter-trunc-note">
                        {lang === 'kr'
                          ? `상위 ${MAX_EDITABLE_ROWS}개 행만 표에 표시 중 (전체 ${sheet.volcanoRows.length.toLocaleString()}개 항목이 그래프에 모두 반영됩니다)`
                          : `Showing first ${MAX_EDITABLE_ROWS} rows (all ${sheet.volcanoRows.length.toLocaleString()} items are plotted)`}
                      </div>
                    )}
                  </div>
                  <div className="grid-actions">
                    <button type="button" onClick={() => patchSheet({ volcanoRows: [...sheet.volcanoRows, { label: '', x: '', y: '' }] })}>+ Row</button>
                    <button type="button" onClick={() => sheet.volcanoRows.length > 1 && patchSheet({ volcanoRows: sheet.volcanoRows.slice(0, -1) })}>− Row</button>
                    <span className="hint">{lang === 'kr' ? 'Excel/CSV (Gene, log2FC, p-value) 복붙 또는 파일 업로드' : 'Paste from Excel or upload CSV/XLSX (Gene, log2FC, p-value)'}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="scatter-table-wrap">
                    <table ref={tableRef} className="scatter-grid">
                      <thead>
                        <tr>
                          <th className="rn">#</th>
                          <th>{sheet.xLabel || 'Marker A / FSC'}</th>
                          <th>{sheet.yLabel || 'Marker B / SSC'}</th>
                          <th>{lang === 'kr' ? 'Population (선택)' : 'Population (opt.)'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownFacsRows.map((row, r) => (
                          <tr key={r}>
                            <td className="rn">{r + 1}</td>
                            <td>
                              <input
                                className="num"
                                data-nav={`${r}:0`}
                                value={row.x}
                                placeholder="X"
                                onPaste={handlePaste}
                                onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 0)}
                                onChange={(e) => {
                                  const next = sheet.facsRows.map((it, i) => (i === r ? { ...it, x: e.target.value } : it))
                                  patchSheet({ facsRows: next })
                                }}
                              />
                            </td>
                            <td>
                              <input
                                className="num"
                                data-nav={`${r}:1`}
                                value={row.y}
                                placeholder="Y"
                                onPaste={handlePaste}
                                onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 1)}
                                onChange={(e) => {
                                  const next = sheet.facsRows.map((it, i) => (i === r ? { ...it, y: e.target.value } : it))
                                  patchSheet({ facsRows: next })
                                }}
                              />
                            </td>
                            <td>
                              <input
                                data-nav={`${r}:2`}
                                value={row.group}
                                placeholder="Group"
                                onPaste={handlePaste}
                                onKeyDown={(e) => handleGridKeyNav(e, tableRef.current, r, 2)}
                                onChange={(e) => {
                                  const next = sheet.facsRows.map((it, i) => (i === r ? { ...it, group: e.target.value } : it))
                                  patchSheet({ facsRows: next })
                                }}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {sheet.facsRows.length > MAX_EDITABLE_ROWS && (
                      <div className="scatter-trunc-note">
                        {lang === 'kr'
                          ? `상위 ${MAX_EDITABLE_ROWS}개 이벤트만 표에 표시 중 (전체 ${sheet.facsRows.length.toLocaleString()}개 세포가 그래프에 모두 반영됩니다)`
                          : `Showing first ${MAX_EDITABLE_ROWS} events (all ${sheet.facsRows.length.toLocaleString()} cells are plotted)`}
                      </div>
                    )}
                  </div>
                  <div className="grid-actions">
                    <button type="button" onClick={() => patchSheet({ facsRows: [...sheet.facsRows, { x: '', y: '', group: '' }] })}>+ Row</button>
                    <button type="button" onClick={() => sheet.facsRows.length > 1 && patchSheet({ facsRows: sheet.facsRows.slice(0, -1) })}>− Row</button>
                    <span className="hint">{lang === 'kr' ? 'CSV/XLSX 단일세포 데이터 업로드 또는 Excel 복붙 지원' : 'Upload CSV/XLSX single-cell table or paste from Excel'}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Right Pane: Graph & Analysis */}
          <div className="card pane-card">
            <div className="card-head">
              <div className="card-title">
                {sheet.kind === 'volcano' ? 'Volcano Plot' : 'FACS Dot Plot'}
              </div>
              <div className="card-head-actions">
                <button type="button" className="btn btn-sm" disabled={!hasData} onClick={copyPlot} title={t('copyTransparentTip')}>
                  {copiedFlash ? t('copied') : t('copyGraph')}
                </button>
                <button type="button" className="btn btn-sm btn-primary" disabled={!hasData} onClick={() => exportPlot('png')}>PNG</button>
                <button type="button" className="btn btn-sm" disabled={!hasData} onClick={() => exportPlot('svg')}>SVG</button>
              </div>
            </div>

            <div className="card-body">
              <div className="labels">
                <input placeholder="Title" value={sheet.title} onChange={(e) => patchSheet({ title: e.target.value })} />
                <input placeholder="X axis" value={sheet.xLabel} onChange={(e) => patchSheet({ xLabel: e.target.value })} />
                <input placeholder="Y axis" value={sheet.yLabel} onChange={(e) => patchSheet({ yLabel: e.target.value })} />
              </div>

              {sheet.kind === 'volcano' ? (
                <div className="scatter-controls">
                  <label>
                    |log2FC| cutoff
                    <input
                      type="number" step={0.1} min={0} max={10} style={{ width: 68 }}
                      value={sheet.fcCutoff}
                      onChange={(e) => patchSheet({ fcCutoff: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label>
                    p-value cutoff
                    <input
                      type="number" step={0.01} min={0.0001} max={1} style={{ width: 78 }}
                      value={sheet.pCutoff}
                      onChange={(e) => patchSheet({ pCutoff: Math.max(1e-10, Number(e.target.value) || 0.05) })}
                    />
                  </label>
                  <label>
                    {lang === 'kr' ? '상위 라벨 수' : 'Top labels'}
                    <span className="sc-inline">
                      <input type="range" min={0} max={24} step={2} value={sheet.topNLabels} onChange={(e) => patchSheet({ topNLabels: +e.target.value })} />
                      <strong>{sheet.topNLabels}</strong>
                    </span>
                  </label>
                  <label style={{ flex: 1, minWidth: 130 }}>
                    {lang === 'kr' ? '특정 유전자 강조 (쉼표 구분)' : 'Highlight genes (comma)'}
                    <input
                      placeholder="e.g. MYC, CDKN1A"
                      value={sheet.highlightQuery}
                      onChange={(e) => patchSheet({ highlightQuery: e.target.value })}
                    />
                  </label>
                  <label>
                    {lang === 'kr' ? '점 크기' : 'Dot size'}
                    <input type="range" min={3} max={12} step={0.5} value={sheet.markerSize} onChange={(e) => patchSheet({ markerSize: +e.target.value })} />
                  </label>
                </div>
              ) : (
                <div className="scatter-controls">
                  <label>
                    {lang === 'kr' ? '표시 방식' : 'Plot Style'}
                    <select value={sheet.facsMode} onChange={(e) => patchSheet({ facsMode: e.target.value as FacsRenderMode })}>
                      <option value="density">{lang === 'kr' ? '밀도 색상 (Pseudo-color)' : 'Pseudo-color Density'}</option>
                      <option value="contour">{lang === 'kr' ? '등고선 + 점 (Contour)' : 'Contour + Dot'}</option>
                      <option value="group">{lang === 'kr' ? '그룹별 색상 (Population)' : 'Color by Population'}</option>
                    </select>
                  </label>
                  <label>
                    X Scale
                    <select value={sheet.facsXScale} onChange={(e) => patchSheet({ facsXScale: e.target.value as FacsAxisScale })}>
                      <option value="biexp">Biexp (asinh)</option>
                      <option value="log10">Log10</option>
                      <option value="linear">Linear</option>
                    </select>
                  </label>
                  <label>
                    Y Scale
                    <select value={sheet.facsYScale} onChange={(e) => patchSheet({ facsYScale: e.target.value as FacsAxisScale })}>
                      <option value="biexp">Biexp (asinh)</option>
                      <option value="log10">Log10</option>
                      <option value="linear">Linear</option>
                    </select>
                  </label>
                  <label className="chk-box" style={{ flexDirection: 'row', alignSelf: 'flex-end' }}>
                    <input type="checkbox" checked={sheet.showQuadrants} onChange={(e) => patchSheet({ showQuadrants: e.target.checked })} />
                    <span>{lang === 'kr' ? '사분면 게이트' : 'Quadrant Gate'}</span>
                  </label>
                  {sheet.showQuadrants && (
                    <>
                      <label>
                        X Gate
                        <input
                          style={{ width: 76 }}
                          placeholder="auto"
                          value={sheet.gateX}
                          onChange={(e) => patchSheet({ gateX: e.target.value })}
                        />
                      </label>
                      <label>
                        Y Gate
                        <input
                          style={{ width: 76 }}
                          placeholder="auto"
                          value={sheet.gateY}
                          onChange={(e) => patchSheet({ gateY: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                  <label>
                    {lang === 'kr' ? '점 크기' : 'Dot size'}
                    <input type="range" min={2} max={9} step={0.5} value={sheet.markerSize} onChange={(e) => patchSheet({ markerSize: +e.target.value })} />
                  </label>
                </div>
              )}

              {/* Summary KPIs */}
              {hasData && sheet.kind === 'volcano' && volcano && (
                <div className="syn-kpis">
                  <div className="syn-kpi">
                    <small>{lang === 'kr' ? '전체 항목' : 'Total Features'}</small>
                    <strong>{volcano.points.length.toLocaleString()}</strong>
                    <span>p &lt; {volcano.pCutoff}</span>
                  </div>
                  <div className="syn-kpi syn-pos">
                    <small>Up-regulated</small>
                    <strong>{volcano.up.length.toLocaleString()}</strong>
                    <span>log2FC ≥ +{volcano.fcCutoff}</span>
                  </div>
                  <div className="syn-kpi syn-neg">
                    <small>Down-regulated</small>
                    <strong>{volcano.down.length.toLocaleString()}</strong>
                    <span>log2FC ≤ −{volcano.fcCutoff}</span>
                  </div>
                  <div className="syn-kpi">
                    <small>Not Significant</small>
                    <strong>{volcano.ns.length.toLocaleString()}</strong>
                    <span>{volcano.points.length ? `${((volcano.ns.length / volcano.points.length) * 100).toFixed(1)}%` : '—'}</span>
                  </div>
                </div>
              )}

              {hasData && sheet.kind === 'facs' && facs?.quadrants && (
                <div className="syn-kpis">
                  <div className="syn-kpi">
                    <small>Q1 (X− Y+)</small>
                    <strong>{facs.quadrants.q1.pct.toFixed(1)}%</strong>
                    <span>{facs.quadrants.q1.count.toLocaleString()} cells</span>
                  </div>
                  <div className="syn-kpi syn-pos">
                    <small>Q2 (X+ Y+)</small>
                    <strong>{facs.quadrants.q2.pct.toFixed(1)}%</strong>
                    <span>{facs.quadrants.q2.count.toLocaleString()} cells</span>
                  </div>
                  <div className="syn-kpi">
                    <small>Q3 (X− Y−)</small>
                    <strong>{facs.quadrants.q3.pct.toFixed(1)}%</strong>
                    <span>{facs.quadrants.q3.count.toLocaleString()} cells</span>
                  </div>
                  <div className="syn-kpi syn-neg">
                    <small>Q4 (X+ Y−)</small>
                    <strong>{facs.quadrants.q4.pct.toFixed(1)}%</strong>
                    <span>{facs.quadrants.q4.count.toLocaleString()} cells</span>
                  </div>
                </div>
              )}

              {hasData && (
                <GraphSizeBar
                  width={sheet.plotWidth}
                  height={sheet.plotHeight}
                  fontSize={sheet.fontSize}
                  defaultHeight={460}
                  defaultFontSize={13}
                  onChange={(patch) => patchSheet({
                    ...(patch.width !== undefined ? { plotWidth: patch.width } : {}),
                    ...(patch.height !== undefined ? { plotHeight: patch.height } : {}),
                    ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
                  })}
                />
              )}

              {!hasData ? (
                <div className="layout-empty" style={{ margin: '24px 0', padding: '44px 20px' }}>
                  <h3>
                    {sheet.kind === 'volcano'
                      ? (lang === 'kr' ? 'Volcano Plot 데이터를 입력하거나 CSV/XLSX를 불러오세요' : 'Enter Volcano Plot data or import CSV/XLSX')
                      : (lang === 'kr' ? 'FACS 단일세포 데이터를 입력하거나 CSV/XLSX를 불러오세요' : 'Enter FACS single-cell data or import CSV/XLSX')}
                  </h3>
                  <p>
                    {lang === 'kr'
                      ? '왼쪽 표에 Excel 데이터를 붙여넣거나 왼쪽 사이드바의 예시 폴더를 클릭해 바로 테스트할 수 있습니다.'
                      : 'Paste from Excel into the table on the left, or click the Examples folder in the sidebar.'}
                  </p>
                </div>
              ) : (
                <div className="plot-stage">
                  <div
                    ref={plotRef}
                    className="plot"
                    style={{
                      width: sheet.plotWidth > 0 ? `${sheet.plotWidth}px` : '100%',
                      height: `${sheet.plotHeight || 460}px`,
                      flexShrink: 0,
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
