import Plotly from 'plotly.js-dist-min'
import { useEffect, useMemo, useRef } from 'react'
import type { GroupResult, ShapeStats } from '../api'
import { parseCell, seriesColor, seriesMarker, type GraphStyle } from '../project'

const FONT = 'Arial, Helvetica, sans-serif'

interface Props {
  result: GroupResult | null
  title: string
  xLabel: string
  yLabel: string
  style: GraphStyle
  showPoints: boolean
  xRotation: number
}

/**
 * Column / Grouped graph (bar or scatter-dot) with significance brackets.
 * Bar positions, point jitter and bracket heights come from the Python core,
 * so the preview matches the exported figure.
 */
export function BarGraph({ result, title, xLabel, yLabel, style, showPoints, xRotation }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const grouped = result?.table_type === 'grouped'
  const lw = style.lineWidth
  const fs = style.fontSize || 13
  const plotW = style.plotWidth > 0 ? style.plotWidth : undefined
  const plotH = style.plotHeight || 420

  const data = useMemo(() => {
    const traces: Plotly.Data[] = []
    if (!result) return traces
    const bw = result.bar_width
    result.series.forEach((s, i) => {
      const color = seriesColor(style, i)
      const symbol = grouped ? seriesMarker(style, i) : 'circle'
      const idx = s.mean.map((m, j) => (m === null ? -1 : j)).filter((j) => j >= 0)
      const xs = idx.map((j) => s.x[j])
      const ms = idx.map((j) => s.mean[j] as number)
      const hasErr = idx.some((j) => s.err[j] !== null)
      const errY = hasErr
        ? { type: 'data' as const, array: idx.map((j) => s.err[j] ?? 0), color, thickness: lw * 0.75, width: 6, visible: true }
        : undefined
      if (result.plot === 'box' || result.plot === 'violin') {
        shapeTraces(traces, s.shapes ?? [], s.name, color, lw, grouped, !showPoints)
      } else if (result.plot === 'dot') {
        // Mean line segments + error bars (Prism "scatter dot plot").
        const lx: (number | null)[] = []
        const ly: (number | null)[] = []
        xs.forEach((x, j) => {
          lx.push(x - bw * 0.35, x + bw * 0.35, null)
          ly.push(ms[j], ms[j], null)
        })
        traces.push({ x: lx, y: ly, mode: 'lines', line: { color, width: lw }, hoverinfo: 'skip', showlegend: false })
        traces.push({
          x: xs, y: ms, mode: 'markers', marker: { opacity: 0, color }, error_y: errY, showlegend: false,
          hovertemplate: `${s.name}<br>mean=%{y:.4g}<extra></extra>`,
        })
      } else {
        traces.push({
          type: 'bar', x: xs, y: ms, width: bw, name: s.name, showlegend: grouped,
          marker: { color: showPoints ? '#fff' : color, line: { color, width: lw } },
          error_y: errY,
          hovertemplate: `${s.name}<br>mean=%{y:.4g}<extra></extra>`,
        })
      }
      if (showPoints && s.points.x.length) {
        traces.push({
          x: s.points.x, y: s.points.y, mode: 'markers', type: 'scatter', name: s.name,
          showlegend: grouped && result.plot === 'dot',
          marker: { color, size: style.markerSize * 0.9, symbol },
          hovertemplate: `${s.name}<br>%{y:.4g}<extra></extra>`,
        })
      }
    })
    // Significance brackets: one line trace (null-separated) + one text trace.
    if (result.brackets.length) {
      const bx: (number | null)[] = []
      const by: (number | null)[] = []
      result.brackets.forEach((b) => {
        bx.push(b.x1, b.x1, b.x2, b.x2, null)
        by.push(b.y - b.tick, b.y, b.y, b.y - b.tick, null)
      })
      traces.push({ x: bx, y: by, mode: 'lines', line: { color: '#000', width: 1.5 }, hoverinfo: 'skip', showlegend: false })
      traces.push({
        x: result.brackets.map((b) => (b.x1 + b.x2) / 2),
        y: result.brackets.map((b) => b.y + b.tick * 0.2),
        text: result.brackets.map((b) => b.label),
        mode: 'text', textposition: 'top center', showlegend: false, hoverinfo: 'skip',
        textfont: { family: FONT, size: result.brackets.map((b) => (b.label === 'ns' ? Math.max(8, fs - 1) : fs + 3)), color: '#000' },
      })
    }
    return traces
  }, [result, style, showPoints, grouped, lw, fs])

  const layout = useMemo<Partial<Plotly.Layout>>(() => {
    const ys: number[] = []
    result?.series.forEach((s) => {
      if (result.plot !== 'box' && result.plot !== 'violin') s.mean.forEach((m, j) => m !== null && ys.push(m + (s.err[j] ?? 0), m))
      if (showPoints) ys.push(...s.points.y)
      s.shapes?.forEach((sh) => sh && ys.push(sh.lo, sh.hi, ...sh.outliers))
    })
    const dataMax = ys.length ? Math.max(...ys) : 1
    const dataMin = ys.length ? Math.min(...ys) : 0
    const top = Math.max(dataMax * 1.05, result?.y_extent ?? 0)
    const bottom = dataMin >= 0 ? 0 : dataMin - 0.05 * (top - dataMin)
    const yMin = parseCell(style.yMin)
    const yMax = parseCell(style.yMax)
    const log = style.yScale === 'log'
    const n = result?.ticks.x.length ?? 1
    const axisBase = {
      showline: true, linewidth: lw, linecolor: '#000', ticks: 'outside' as const, tickwidth: lw, ticklen: 6,
      tickcolor: '#000', tickfont: { size: fs, family: FONT, color: '#000' }, showgrid: false, zeroline: false,
    }
    const showLegend = style.legend === 'auto' ? grouped : style.legend === 'show'
    return {
      width: plotW,
      height: plotH,
      title: title ? { text: `<b>${title}</b>`, font: { size: fs + 4, family: FONT } } : undefined,
      xaxis: {
        ...axisBase,
        title: { text: xLabel ? `<b>${xLabel}</b>` : '', font: { size: fs + 2, family: FONT } },
        tickvals: result?.ticks.x ?? [],
        ticktext: result?.ticks.labels ?? [],
        tickangle: -xRotation,
        range: [-0.6, n - 0.4],
      },
      yaxis: {
        ...axisBase,
        title: { text: `<b>${yLabel}</b>`, font: { size: fs + 2, family: FONT } },
        type: log ? 'log' : 'linear',
        ...(log ? {} : { range: [yMin ?? bottom, yMax ?? top] }),
      },
      barmode: 'overlay',
      font: { family: FONT, color: '#000', size: fs },
      paper_bgcolor: '#fff',
      plot_bgcolor: '#fff',
      showlegend: showLegend,
      legend: { font: { size: fs, family: FONT }, bgcolor: 'rgba(0,0,0,0)', x: 1.02, y: 1, traceorder: 'normal' },
      margin: {
        l: Math.round(52 + fs * 1.5),
        r: 20,
        t: title ? Math.round(30 + fs * 1.6) : 20,
        b: Math.round(42 + fs * 1.5 + (xRotation ? 30 : 0)),
      },
    }
  }, [result, title, xLabel, yLabel, style, showPoints, xRotation, grouped, lw, fs, plotW, plotH])

  useEffect(() => {
    const el = ref.current
    if (el) {
      void Plotly.react(el, data, layout, { displaylogo: false, responsive: !plotW }).then(() => {
        if (ref.current === el) Plotly.Plots.resize(el)
      })
    }
  }, [data, layout, plotW, plotH])
  useEffect(() => {
    const el = ref.current
    return () => {
      if (el) Plotly.purge(el)
    }
  }, [])
  return (
    <div className="plot-stage">
      <div
        ref={ref}
        className="plot"
        style={{ width: plotW ? `${plotW}px` : '100%', height: `${plotH}px`, flexShrink: 0 }}
      />
    </div>
  )
}

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** Box (quartile box, median, whiskers) or violin (KDE outline + quartiles), same geometry as the export. */
function shapeTraces(traces: Plotly.Data[], shapes: (ShapeStats | null)[], name: string, color: string, lw: number,
  legend: boolean, showOutliers: boolean) {
  let first = true
  const lines: { x: (number | null)[]; y: (number | null)[] } = { x: [], y: [] }
  const dashed: { x: (number | null)[]; y: (number | null)[] } = { x: [], y: [] }
  const out: { x: number[]; y: number[] } = { x: [], y: [] }
  const seg = (t: typeof lines, x1: number, y1: number, x2: number, y2: number) => {
    t.x.push(x1, x2, null)
    t.y.push(y1, y2, null)
  }
  for (const sh of shapes) {
    if (!sh) continue
    const { x, half } = sh
    if (sh.violin) {
      const { y, w } = sh.violin
      traces.push({
        x: [...y.map((_, i) => x - w[i]), ...y.map((_, i) => x + w[i]).reverse()],
        y: [...y, ...[...y].reverse()],
        mode: 'lines', fill: 'toself', fillcolor: hexA(color, 0.18), line: { color, width: lw },
        name, showlegend: legend && first, legendgroup: name, hoverinfo: 'skip',
      })
      const bw = half * 0.5
      seg(lines, x - bw, sh.median, x + bw, sh.median)
      seg(dashed, x - bw * 0.6, sh.q1, x + bw * 0.6, sh.q1)
      seg(dashed, x - bw * 0.6, sh.q3, x + bw * 0.6, sh.q3)
    } else {
      const bw = half * 0.8
      traces.push({
        x: [x - bw, x + bw, x + bw, x - bw, x - bw], y: [sh.q1, sh.q1, sh.q3, sh.q3, sh.q1],
        mode: 'lines', fill: 'toself', fillcolor: '#fff', line: { color, width: lw },
        name, showlegend: legend && first, legendgroup: name,
        hovertemplate: `${name}<br>median=${sh.median.toPrecision(4)}<br>Q1=${sh.q1.toPrecision(4)} Q3=${sh.q3.toPrecision(4)}<extra></extra>`,
      })
      seg(lines, x - bw, sh.median, x + bw, sh.median)
      seg(lines, x, sh.q3, x, sh.hi)
      seg(lines, x, sh.q1, x, sh.lo)
      seg(lines, x - bw * 0.4, sh.hi, x + bw * 0.4, sh.hi)
      seg(lines, x - bw * 0.4, sh.lo, x + bw * 0.4, sh.lo)
      if (showOutliers) sh.outliers.forEach((o) => { out.x.push(x); out.y.push(o) })
    }
    first = false
  }
  traces.push({ ...lines, mode: 'lines', line: { color, width: lw }, hoverinfo: 'skip', showlegend: false, legendgroup: name })
  if (dashed.x.length) {
    traces.push({ ...dashed, mode: 'lines', line: { color, width: lw * 0.6, dash: 'dot' }, hoverinfo: 'skip', showlegend: false })
  }
  if (out.x.length) {
    traces.push({ ...out, mode: 'markers', marker: { color: '#fff', size: 7, line: { color, width: 1.5 } }, showlegend: false, name })
  }
}
