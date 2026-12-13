import { useEffect, useMemo, useRef, useState } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { ExportFormat } from '../api'
import { exportSvgAs } from '../engine/export'
import {
  computeSynergy, renderSynergyToSvg, sampleSynergyState,
  type BlankMode, type SynergyInputMode, type SynergyMethod, type SynergyState,
} from '../engine/synergy'

interface Props {
  state: SynergyState
  onChange: (next: SynergyState) => void
  onDownload: (blob: Blob, filename: string) => void
  onError: (msg: string) => void
}

type StepTab = 'raw' | 'blank' | 'viab' | 'syn'
type PlotMode = 'heatmap2d' | 'surface3d' | 'viab2d'

function fmt(v: number | null, dec = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  return Number(v.toFixed(dec)).toString()
}

export function SynergyView({ state, onChange, onDownload, onError }: Props) {
  const [step, setStep] = useState<StepTab>('raw')
  const [plotMode, setPlotMode] = useState<PlotMode>('heatmap2d')
  const [nRows, setNRows] = useState(state.rowDoses.length)
  const [nCols, setNCols] = useState(state.colDoses.length)
  const plotRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setNRows(state.rowDoses.length)
    setNCols(state.colDoses.length)
  }, [state.rowDoses.length, state.colDoses.length])

  const result = useMemo(() => computeSynergy(state), [state])

  // Render Plotly 2D Heatmap or 3D Surface
  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    const xLabels = state.colDoses.map((d, i) => d || String(result.colDoses[i]))
    const yLabels = state.rowDoses.map((d, i) => d || String(result.rowDoses[i]))
    const xIdx = xLabels.map((_, i) => i)
    const yIdx = yLabels.map((_, i) => i)
    const synColorscale: [number, string][] = [
      [0, '#08306b'], [0.25, '#4292c6'], [0.5, '#f7f7f7'], [0.75, '#ef6548'], [1, '#67001f'],
    ]

    if (plotMode === 'viab2d') {
      const z = result.viabilityPct.map((row) => row.map((v) => v ?? NaN))
      const annotations: Partial<Plotly.Annotations>[] = []
      z.forEach((row, r) => row.forEach((v, c) => {
        if (!Number.isFinite(v)) return
        annotations.push({
          x: c, y: r, text: v.toFixed(1),
          showarrow: false,
          font: { size: 11, color: v < 40 ? '#ffffff' : '#0f172a', family: 'Arial, sans-serif' },
        })
      }))
      Plotly.react(el, [{
        type: 'heatmap', z, x: xIdx, y: yIdx,
        colorscale: 'YlGnBu', zmin: 0, zmax: 100, reversescale: true,
        colorbar: { title: { text: 'Viability (%)' }, thickness: 14 },
        hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>Viability: %{z:.1f}%<extra></extra>`,
        customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
      } as unknown as Plotly.Data], {
        title: { text: `${state.title || 'Dose–response'} — % Viability`, font: { size: 15, color: '#0f172a' } },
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
      Plotly.react(el, [{
        type: 'surface', z, x: xIdx, y: yIdx,
        colorscale: synColorscale, cmin: -absMax, cmax: absMax,
        colorbar: { title: { text: 'Synergy (%)' }, thickness: 14 },
      } as unknown as Plotly.Data], {
        title: { text: state.title || `${state.drugRow} × ${state.drugCol} (${state.method.toUpperCase()})`, font: { size: 15 } },
        scene: {
          xaxis: { title: { text: `${state.drugCol} (${state.colUnit})` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
          yaxis: { title: { text: `${state.drugRow} (${state.rowUnit})` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels },
          zaxis: { title: { text: 'Synergy (%)' } },
        },
        margin: { l: 10, r: 10, t: 46, b: 10 },
        paper_bgcolor: '#ffffff',
      }, { responsive: true, displaylogo: false })
      return
    }

    // Default: 2D annotated diverging Synergy Heatmap (exact match to user's Image 4)
    const annotations: Partial<Plotly.Annotations>[] = []
    z.forEach((row, r) => row.forEach((v, c) => {
      if (!Number.isFinite(v)) return
      const dark = Math.abs(v / absMax) > 0.55
      annotations.push({
        x: c, y: r, text: v.toFixed(1),
        showarrow: false,
        font: { size: 11.5, color: dark ? '#ffffff' : '#1e293b', family: 'Arial, sans-serif' },
      })
    }))

    Plotly.react(el, [{
      type: 'heatmap', z, x: xIdx, y: yIdx,
      colorscale: synColorscale, zmin: -absMax, zmax: absMax, zmid: 0,
      colorbar: { title: { text: 'Synergy Score (%)' }, thickness: 14 },
      hovertemplate: `${state.drugRow}: %{customdata[0]}<br>${state.drugCol}: %{customdata[1]}<br>Synergy: %{z:.2f}%<extra></extra>`,
      customdata: yLabels.map((yl) => xLabels.map((xl) => [yl, xl])),
    } as unknown as Plotly.Data], {
      title: { text: state.title || `${state.drugRow} × ${state.drugCol}`, font: { size: 15, color: '#0f172a' } },
      xaxis: { title: { text: `${state.drugCol}${state.colUnit ? ` (${state.colUnit})` : ''}` }, tickmode: 'array', tickvals: xIdx, ticktext: xLabels },
      yaxis: { title: { text: `${state.drugRow}${state.rowUnit ? ` (${state.rowUnit})` : ''}` }, tickmode: 'array', tickvals: yIdx, ticktext: yLabels, autorange: 'reversed' },
      annotations,
      margin: { l: 74, r: 24, t: 48, b: 60 },
      paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff',
    }, { responsive: true, displaylogo: false })
  }, [state, result, plotMode])

  const setField = <K extends keyof SynergyState>(k: K, v: SynergyState[K]) => onChange({ ...state, [k]: v })

  const updateCell = (r: number, c: number, val: string) => {
    const raw = state.raw.map((row, ri) => (ri === r ? row.map((v, ci) => (ci === c ? val : v)) : row))
    onChange({ ...state, raw })
  }

  const updateBlank = (r: number, val: string) => {
    const blanks = state.blanks.map((v, ri) => (ri === r ? val : v))
    onChange({ ...state, blanks })
  }

  // Excel multi-cell paste support into raw matrix (including overflow into blank column!)
  const handlePaste = (r0: number, c0: number, e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    const grid = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd().split('\n').map((l) => l.split('\t'))
    const R = state.rowDoses.length, C = state.colDoses.length
    const raw = state.raw.map((row) => [...row])
    const blanks = [...state.blanks]
    grid.forEach((line, dr) => {
      const r = r0 + dr
      if (r >= R) return
      line.forEach((cell, dc) => {
        const c = c0 + dc
        if (c < C) raw[r][c] = cell.trim()
        else if (c === C && state.blankMode === 'row') blanks[r] = cell.trim()
      })
    })
    onChange({ ...state, raw, blanks })
  }

  const applyShape = () => {
    const R = Math.max(2, Math.min(24, Math.round(nRows) || 2))
    const C = Math.max(2, Math.min(24, Math.round(nCols) || 2))
    const rowDoses = Array.from({ length: R }, (_, r) => state.rowDoses[r] ?? String(r === 0 ? 0 : r))
    const colDoses = Array.from({ length: C }, (_, c) => state.colDoses[c] ?? String(c === 0 ? 0 : c))
    const raw = Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => state.raw[r]?.[c] ?? ''))
    const blanks = Array.from({ length: R }, (_, r) => state.blanks[r] ?? '')
    onChange({ ...state, rowDoses, colDoses, raw, blanks })
  }

  const exportHeatmap = async (format: ExportFormat) => {
    try {
      const { svg, width, height } = renderSynergyToSvg(state, result)
      const blob = await exportSvgAs(svg, width, height, format, 300)
      const base = (state.title || `${state.drugRow}_${state.drugCol}_synergy`).replace(/[^a-z0-9_-]+/gi, '_')
      onDownload(blob, `${base}.${format}`)
    } catch (e) {
      onError((e as Error).message)
    }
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
    dump('Blank Subtracted', result.blankSubtracted, 4)
    dump('% Viability', result.viabilityPct, 4)
    dump(`Synergy Score (${state.method.toUpperCase()}, %)`, result.synergy, 2)
    onDownload(new Blob([lines.join('\n')], { type: 'text/csv' }), 'synergy_results.csv')
  }

  const scoreClass = result.meanScore === null ? '' : result.meanScore > 10 ? 'syn-pos' : result.meanScore < -10 ? 'syn-neg' : 'syn-add'

  return (
    <div className="synergy-page">
      <div className="layout-bar">
        <label>
          Model
          <select value={state.method} onChange={(e) => setField('method', e.target.value as SynergyMethod)}>
            <option value="bliss">Bliss Independence</option>
            <option value="hsa">HSA (Highest Single Agent)</option>
            <option value="loewe">Loewe Additivity</option>
            <option value="zip">ZIP (Zero Interaction Potency)</option>
          </select>
        </label>
        <label>
          Input
          <select value={state.inputMode} onChange={(e) => setField('inputMode', e.target.value as SynergyInputMode)}>
            <option value="raw_viability">Raw absorbance/RLU (higher = viable)</option>
            <option value="viability_pct">% Viability (0–100)</option>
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
          Grid
          <input type="number" min={2} max={24} value={nRows} onChange={(e) => setNRows(+e.target.value)} style={{ width: 46 }} />
          ×
          <input type="number" min={2} max={24} value={nCols} onChange={(e) => setNCols(+e.target.value)} style={{ width: 46 }} />
          <button onClick={applyShape}>Apply</button>
        </label>
        <div className="layout-actions">
          <button onClick={() => onChange(sampleSynergyState())}>Sample (PKC412 × CBS201133)</button>
          <span className="sep" />
          <button className="primary" onClick={() => exportHeatmap('png')}>PNG</button>
          <button onClick={() => exportHeatmap('svg')}>SVG</button>
          <button onClick={() => exportHeatmap('pdf')}>PDF</button>
          <button onClick={exportCsv}>CSV</button>
        </div>
      </div>

      {result.error && <div className="error inline">{result.error}</div>}

      <div className="synergy-panes">
        <div className="pane left">
          <div className="syn-meta">
            <label>Row drug <input value={state.drugRow} onChange={(e) => setField('drugRow', e.target.value)} /></label>
            <label>Unit <input value={state.rowUnit} onChange={(e) => setField('rowUnit', e.target.value)} style={{ width: 54 }} /></label>
            <label>Col drug <input value={state.drugCol} onChange={(e) => setField('drugCol', e.target.value)} /></label>
            <label>Unit <input value={state.colUnit} onChange={(e) => setField('colUnit', e.target.value)} style={{ width: 54 }} /></label>
          </div>

          <div className="step-tabs">
            {([
              ['raw', '1. Raw + Blank'],
              ['blank', '2. Blank Subtracted'],
              ['viab', '3. % Viability'],
              ['syn', '4. Synergy Matrix'],
            ] as [StepTab, string][]).map(([id, lbl]) => (
              <button key={id} className={step === id ? 'active' : ''} onClick={() => setStep(id)}>{lbl}</button>
            ))}
          </div>

          <div className="syn-table-wrap">
            {step === 'raw' ? (
              <table className="syn-grid">
                <thead>
                  <tr>
                    <th className="corner">{state.drugRow} \ {state.drugCol}</th>
                    {state.colDoses.map((d, c) => (
                      <th key={c} className="dose-hd">
                        <input value={d} onChange={(e) => {
                          const colDoses = state.colDoses.map((v, i) => (i === c ? e.target.value : v))
                          onChange({ ...state, colDoses })
                        }} />
                      </th>
                    ))}
                    {(state.blankMode === 'row' || state.blankMode === 'mean') && (
                      <th className="blank-hd">blank</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {state.raw.map((row, r) => (
                    <tr key={r}>
                      <td className="dose-cell">
                        <input value={state.rowDoses[r] ?? ''} onChange={(e) => {
                          const rowDoses = state.rowDoses.map((v, i) => (i === r ? e.target.value : v))
                          onChange({ ...state, rowDoses })
                        }} />
                      </td>
                      {row.map((val, c) => (
                        <td key={c}>
                          <input value={val} onChange={(e) => updateCell(r, c, e.target.value)}
                            onPaste={(e) => handlePaste(r, c, e)} />
                        </td>
                      ))}
                      {(state.blankMode === 'row' || state.blankMode === 'mean') && (
                        <td className="blank-cell">
                          <input value={state.blanks[r] ?? ''} onChange={(e) => updateBlank(r, e.target.value)} />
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
                    <th className="corner">{state.drugRow} \ {state.drugCol}</th>
                    {state.colDoses.map((d, c) => <th key={c}>{d}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {(step === 'blank' ? result.blankSubtracted : step === 'viab' ? result.viabilityPct : result.synergy).map((row, r) => (
                    <tr key={r}>
                      <td className="dose-cell">{state.rowDoses[r]}</td>
                      {row.map((v, c) => {
                        const cls = step === 'syn' && v !== null
                          ? (v >= 5 ? 'cell-pos' : v <= -5 ? 'cell-neg' : '')
                          : ''
                        return <td key={c} className={cls}>{fmt(v, step === 'blank' ? 4 : step === 'viab' ? 2 : 1)}</td>
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="hint-sm">Excel에서 raw 데이터(+ blank 열 포함)를 복사해 첫 셀에 바로 붙여넣기(Ctrl+V) 할 수 있습니다.</p>
        </div>

        <div className="pane right">
          <div className="syn-right-head">
            <input className="syn-title-input" value={state.title} placeholder="Heatmap title"
              onChange={(e) => setField('title', e.target.value)} />
            <div className="view-tabs">
              <button className={plotMode === 'heatmap2d' ? 'active' : ''} onClick={() => setPlotMode('heatmap2d')}>2D Synergy</button>
              <button className={plotMode === 'surface3d' ? 'active' : ''} onClick={() => setPlotMode('surface3d')}>3D Surface</button>
              <button className={plotMode === 'viab2d' ? 'active' : ''} onClick={() => setPlotMode('viab2d')}>% Viability</button>
            </div>
          </div>

          <div className="syn-kpis">
            <div className={`syn-kpi ${scoreClass}`}>
              <small>Mean Synergy ({state.method.toUpperCase()})</small>
              <strong>{result.meanScore !== null ? `${result.meanScore >= 0 ? '+' : ''}${result.meanScore.toFixed(2)}` : '—'}</strong>
              <span>{result.interpretation}</span>
            </div>
            <div className="syn-kpi">
              <small>Peak Synergy</small>
              <strong>{result.maxScore ? `+${result.maxScore.value.toFixed(1)}` : '—'}</strong>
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

          <div ref={plotRef} className="plot syn-plot" />
        </div>
      </div>
    </div>
  )
}
