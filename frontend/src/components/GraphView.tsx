import Plotly from 'plotly.js-dist-min'
import { useEffect, useMemo, useRef } from 'react'
import type { AnalysisResult, Band } from '../api'
import { parseCell, seriesColor, seriesMarker, type GraphStyle } from '../project'

const FONT = 'Arial, Helvetica, sans-serif'

interface Props {
  result: AnalysisResult | null
  band: Band
  title: string
  xLabel: string
  yLabel: string
  style: GraphStyle
}

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** Prism look: thick black axis lines, outward ticks, no grid, bold titles. */
function prismAxis(title: string, scale: 'linear' | 'log', minS = '', maxS = '', lw = 2, fs = 13): Partial<Plotly.LayoutAxis> {
  const axis: Record<string, unknown> = {
    title: { text: `<b>${title}</b>`, font: { size: fs + 2, family: FONT } },
    type: scale,
    showline: true,
    linewidth: lw,
    linecolor: '#000',
    ticks: 'outside',
    tickwidth: lw,
    ticklen: 6,
    tickcolor: '#000',
    tickfont: { size: fs, family: FONT, color: '#000' },
    showgrid: false,
    zeroline: false,
    mirror: false,
  }
  // Plotly log axes take ranges in log10 units; null = auto on that side.
  const conv = (v: number | null) => (v === null ? null : scale === 'log' ? (v > 0 ? Math.log10(v) : null) : v)
  const lo = conv(parseCell(minS))
  const hi = conv(parseCell(maxS))
  if (lo !== null || hi !== null) {
    axis.range = [lo, hi]
    axis.autorange = lo !== null && hi !== null ? false : lo !== null ? 'max' : 'min'
  }
  return axis as Partial<Plotly.LayoutAxis>
}

function usePlot(data: Plotly.Data[], layout: Partial<Plotly.Layout>, plotWidth?: number, plotHeight?: number) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) {
      void Plotly.react(el, data, layout, { displaylogo: false, responsive: !plotWidth }).then(() => {
        if (ref.current === el) Plotly.Plots.resize(el)
      })
    }
  }, [data, layout, plotWidth, plotHeight])
  useEffect(() => {
    const el = ref.current
    return () => {
      if (el) Plotly.purge(el)
    }
  }, [])
  return ref
}

export function GraphView({ result, band, title, xLabel, yLabel, style }: Props) {
  const fs = style.fontSize || 13
  const plotW = style.plotWidth > 0 ? style.plotWidth : undefined
  const plotH = style.plotHeight || 420

  const data = useMemo(() => {
    const traces: Plotly.Data[] = []
    result?.series.forEach((s, i) => {
      const color = seriesColor(style, i)
      const symbol = seriesMarker(style, i)
      const fit = s.fit
      if (fit && band !== 'none') {
        const lo = band === 'confidence' ? fit.conf_low : fit.pred_low
        const hi = band === 'confidence' ? fit.conf_high : fit.pred_high
        const edge = { color, width: style.lineWidth / 2, dash: 'dash' as const }
        traces.push(
          { x: fit.curve_x, y: lo, mode: 'lines', line: edge, hoverinfo: 'skip', showlegend: false },
          { x: fit.curve_x, y: hi, mode: 'lines', fill: 'tonexty', fillcolor: hexA(color, 0.12), line: edge, hoverinfo: 'skip', showlegend: false },
        )
      }
      if (fit) {
        traces.push({
          x: fit.curve_x, y: fit.curve_y, mode: 'lines', line: { color, width: style.lineWidth },
          name: `${s.name} fit`, hoverinfo: 'skip', showlegend: false,
        })
      }
      if (s.fit_alt) {
        // Comparison model: same color, dashed.
        traces.push({
          x: s.fit_alt.curve_x, y: s.fit_alt.curve_y, mode: 'lines',
          line: { color, width: style.lineWidth * 0.8, dash: 'dash' },
          name: `${s.name} (alt.)`, hoverinfo: 'skip', showlegend: false,
        })
      }
      if (style.points === 'individual') {
        traces.push({
          x: s.points.x, y: s.points.y, mode: 'markers', name: s.name, type: 'scatter',
          marker: { color, size: style.markerSize * 1.0, symbol },
          hovertemplate: `${s.name}<br>X=%{x:.4g}<br>Y=%{y:.4g}<extra></extra>`,
        })
      } else {
        const hasErr = s.err.some((e) => e !== null)
        traces.push({
          x: s.x, y: s.mean, mode: 'markers', name: s.name, type: 'scatter',
          marker: { color, size: style.markerSize * 1.3, symbol },
          error_y: hasErr
            ? { type: 'data', array: s.err.map((e) => e ?? 0), color, thickness: style.lineWidth * 0.75, width: 5, visible: true }
            : undefined,
          hovertemplate: `${s.name}<br>X=%{x:.4g}<br>Y=%{y:.4g}<extra></extra>`,
        })
      }
    })
    result?.global_curves?.forEach((g) => {
      const i = Math.max(0, result.series.findIndex((s) => s.name === g.name))
      traces.push({
        x: g.curve_x, y: g.curve_y, mode: 'lines', hoverinfo: 'skip', showlegend: false,
        line: { color: seriesColor(style, i), width: style.lineWidth * 0.8, dash: 'dash' }, name: `${g.name} (shared)`,
      })
    })
    if (result?.shared_fit) {
      traces.push({
        x: result.shared_fit.curve_x, y: result.shared_fit.curve_y, mode: 'lines',
        line: { color: '#777', width: style.lineWidth, dash: 'dash' }, name: 'Shared fit', hoverinfo: 'skip',
      })
    }
    return traces
  }, [result, band, style])

  const showLegend = style.legend === 'auto' ? (result?.series.length ?? 0) > 1 : style.legend === 'show'
  const layout = useMemo<Partial<Plotly.Layout>>(
    () => ({
      width: plotW,
      height: plotH,
      title: title ? { text: `<b>${title}</b>`, font: { size: fs + 4, family: FONT } } : undefined,
      xaxis: prismAxis(xLabel, style.xScale, style.xMin, style.xMax, style.lineWidth, fs),
      yaxis: prismAxis(yLabel, style.yScale, style.yMin, style.yMax, style.lineWidth, fs),
      font: { family: FONT, color: '#000', size: fs },
      paper_bgcolor: '#fff',
      plot_bgcolor: '#fff',
      showlegend: showLegend,
      legend: { font: { size: fs, family: FONT }, bgcolor: 'rgba(0,0,0,0)', x: 1.02, y: 1, traceorder: 'normal' },
      margin: {
        l: Math.round(52 + fs * 1.5),
        r: 20,
        t: title ? Math.round(30 + fs * 1.6) : 20,
        b: Math.round(42 + fs * 1.5),
      },
    }),
    [title, xLabel, yLabel, style, showLegend, fs, plotW, plotH],
  )

  const ref = usePlot(data, layout, plotW, plotH)
  return (
    <>
      <div className="plot-stage">
        <div
          ref={ref}
          className="plot"
          style={{ width: plotW ? `${plotW}px` : '100%', height: `${plotH}px`, flexShrink: 0 }}
        />
      </div>
      {style.showResiduals && <ResidualPlot result={result} style={style} xLabel={xLabel} />}
    </>
  )
}

/** Residuals (Y − fitted Y) vs X — a quick check for systematic misfit. */
function ResidualPlot({ result, style, xLabel }: { result: AnalysisResult | null; style: GraphStyle; xLabel: string }) {
  const fitted = result?.series.some((s) => s.fit) ?? false
  const fs = style.fontSize || 13
  const plotW = style.plotWidth > 0 ? style.plotWidth : undefined
  const data = useMemo(() => {
    const traces: Plotly.Data[] = []
    result?.series.forEach((s, i) => {
      if (!s.fit) return
      traces.push({
        x: s.fit.resid_x, y: s.fit.resid_y, mode: 'markers', name: s.name, type: 'scatter',
        marker: { color: seriesColor(style, i), size: style.markerSize, symbol: seriesMarker(style, i) },
        hovertemplate: `${s.name}<br>X=%{x:.4g}<br>residual=%{y:.4g}<extra></extra>`,
      })
    })
    return traces
  }, [result, style])
  const layout = useMemo<Partial<Plotly.Layout>>(
    () => ({
      width: plotW,
      height: 220,
      xaxis: prismAxis(xLabel, style.xScale, style.xMin, style.xMax, style.lineWidth, fs),
      yaxis: { ...prismAxis('Residual', 'linear', '', '', style.lineWidth, fs), zeroline: true, zerolinecolor: '#888', zerolinewidth: 1 },
      font: { family: FONT, color: '#000', size: fs },
      showlegend: false,
      margin: { l: Math.round(52 + fs * 1.5), r: 20, t: 10, b: Math.round(38 + fs * 1.4) },
      paper_bgcolor: '#fff',
      plot_bgcolor: '#fff',
    }),
    [xLabel, style, fs, plotW],
  )
  const ref = usePlot(data, layout, plotW, 220)
  return (
    <div className="residuals">
      <h3>Residuals {fitted ? '' : <small>(choose a fit model)</small>}</h3>
      <div className="plot-stage">
        <div ref={ref} className="plot residual-plot" style={{ width: plotW ? `${plotW}px` : '100%', height: '220px', flexShrink: 0 }} />
      </div>
    </div>
  )
}
