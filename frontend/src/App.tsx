import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ENGINE, type AnalysisResult, type GroupResult, type Style, type Band, type ErrorKind, type CompareMode, type ExportFormat, type ModelInfo, type PlotKind, type XTransform } from './api'
import { subscribeStatus } from './pyodideEngine'
import { DataGrid } from './components/DataGrid'
import { StylePanel } from './components/StylePanel'
import { TableSetup } from './components/TableSetup'
import { GraphView } from './components/GraphView'
import { ResultsTable } from './components/ResultsTable'
import { BarGraph } from './components/BarGraph'
import { GroupResults } from './components/GroupResults'
import { LayoutView } from './components/LayoutView'
import {
  alignStyle, blankProject, createPanel, defaultLayout, equationParams, buildGroupsRequest, buildRequest, COLUMN_TESTS,
  defaultGroupName, FORMAT_LABELS, GROUPED_TESTS, parseCell, projectFromGrid, reshape, sampleBindingProject,
  sampleColumnProject, sampleEnzymeProject, sampleGroupedProject, sampleProject, sampleSummaryProject,
  TABLE_LABELS, withDefaults, type GroupError, type LayoutPanel, type LayoutState, type Project,
} from './project'
import './App.css'

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export default function App() {
  const [project, setProject] = useState<Project>(sampleProject)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [gresult, setGresult] = useState<GroupResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'editor' | 'layout'>('editor')
  const [addedFlash, setAddedFlash] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const projRef = useRef<HTMLInputElement>(null)

  const isXY = project.tableType === 'xy'
  const layoutState: LayoutState = project.layout ?? defaultLayout()
  const setLayout = (next: LayoutState) => setProject((p) => ({ ...p, layout: next }))
  const addCurrentToLayout = () => {
    setProject((p) => {
      const cur = p.layout ?? defaultLayout()
      return { ...p, layout: { ...cur, panels: [...cur.panels, createPanel(p)] } }
    })
    setAddedFlash(true)
    setTimeout(() => setAddedFlash(false), 1400)
  }
  const loadSample = (next: Project) => setProject((p) => ({ ...next, layout: p.layout }))
  const editPanel = (panel: LayoutPanel) => {
    setProject((p) => ({ ...JSON.parse(JSON.stringify(panel.project)), layout: p.layout }))
    setView('editor')
  }
  const modelGroups = useMemo(() => {
    const map = new Map<string, ModelInfo[]>()
    for (const m of models) {
      const cat = m.category || 'Standard'
      if (!map.has(cat)) map.set(cat, [])
      map.get(cat)!.push(m)
    }
    return [...map.entries()]
  }, [models])
  const request = useMemo(() => buildRequest(project), [project])
  const requestKey = isXY ? JSON.stringify(request) : ''
  const groupsRequest = useMemo(() => buildGroupsRequest(project), [project])
  const groupsKey = isXY ? '' : JSON.stringify(groupsRequest)
  const model = models.find((m) => m.id === project.model)
  const graphStyle = useMemo(
    () =>
      alignStyle(
        project,
        isXY
          ? result?.series.map((s) => s.name) ?? request.series.map((s) => s.name)
          : gresult?.series.map((s) => s.name) ?? [],
      ),
    [project, result, gresult, request, isXY],
  )
  const set = <K extends keyof Project>(k: K, v: Project[K]) => setProject((p) => ({ ...p, [k]: v }))
  const paramList = useMemo(
    () => (project.model === 'custom' ? equationParams(project.customEq) : model?.params ?? []),
    [project.model, project.customEq, model],
  )
  useEffect(() => {
    if (project.compare === 'param' && paramList.length && !paramList.includes(project.compareParam))
      setProject((p) => ({ ...p, compareParam: paramList[0] }))
  }, [project.compare, project.compareParam, paramList])

  const [engineStatus, setEngineStatus] = useState<string | null>(null)

  useEffect(() => (ENGINE === 'pyodide' ? subscribeStatus(setEngineStatus) : undefined), [])

  useEffect(() => {
    api.models().then(setModels).catch((e: Error) => setError(`Engine unavailable: ${e.message}`))
  }, [])

  // Live recalculation (debounced): edit data -> fit -> graph, like Prism.
  useEffect(() => {
    if (!isXY || request.series.length === 0) {
      setResult(null)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setBusy(true)
      api
        .analyze(request, ctrl.signal)
        .then((r) => {
          setResult(r)
          setError(null)
        })
        .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
        .finally(() => setBusy(false))
    }, 300)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey])

  // Column / Grouped: descriptives + test + brackets, same live loop.
  useEffect(() => {
    const empty = groupsRequest.table_type === 'column' ? !groupsRequest.groups?.length : !groupsRequest.datasets?.length
    if (isXY || empty) {
      setGresult(null)
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setBusy(true)
      api
        .analyzeGroups(groupsRequest, ctrl.signal)
        .then((r) => {
          setGresult(r)
          setError(null)
        })
        .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
        .finally(() => setBusy(false))
    }, 300)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupsKey])

  const openData = async (f: File) => {
    try {
      const grid = await api.upload(f)
      setProject(projectFromGrid(grid.columns, grid.rows))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const openProject = async (f: File) => {
    try {
      const p = JSON.parse(await f.text()) as Project
      if (p.version !== 2 || !Array.isArray(p.rows) || !Array.isArray(p.groups)) throw new Error('Not a MolPly-Graph project file')
      setProject(withDefaults(p))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const exportGraph = async (format: ExportFormat) => {
    try {
      const style: Style = {
        title: project.title, x_label: project.xLabel, y_label: project.yLabel, band: project.band, dpi: 300,
        x_scale: graphStyle.xScale, y_scale: graphStyle.yScale,
        x_min: parseCell(graphStyle.xMin), x_max: parseCell(graphStyle.xMax),
        y_min: parseCell(graphStyle.yMin), y_max: parseCell(graphStyle.yMax),
        points: graphStyle.points, marker_size: graphStyle.markerSize, line_width: graphStyle.lineWidth,
        legend: graphStyle.legend === 'auto' ? null : graphStyle.legend === 'show',
        series: graphStyle.series,
      }
      const blob = isXY
        ? await api.export(request, style, format)
        : await api.exportGroups(
          groupsRequest,
          { ...style, x_min: null, x_max: null, points: project.showPoints ? 'individual' : 'mean', x_rotation: project.xRotation },
          format,
        )
      download(blob, `${project.title || 'graph'}.${format}`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const exportResults = () => {
    if (!isXY) {
      if (!gresult) return
      const q = (v: unknown) => (typeof v === 'string' && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v ?? ''))
      const lines: string[] = []
      const t = gresult.test
      if (t && !t.error) {
        lines.push(q(t.name))
        t.rows.forEach(([k, v]) => lines.push([q(k), q(v)].join(',')))
        if (t.comparisons.length) {
          lines.push('', ['Comparison', 'Row', 'Mean diff', 'CI low', 'CI high', 'Adjusted P', 'Summary'].join(','))
          t.comparisons.forEach((c) =>
            lines.push([q(`${c.a} vs ${c.b}`), q(c.row_label ?? ''), c.diff, c.ci_low, c.ci_high, c.p, c.stars].map(q).join(',')))
        }
        lines.push('')
      }
      lines.push(['Group', 'N', 'Mean', 'SD', 'SEM', 'Median', 'Min', 'Max'].join(','))
      gresult.descriptives.forEach((d) => lines.push([d.name, d.n, d.mean, d.sd, d.sem, d.median, d.min, d.max].map(q).join(',')))
      download(new Blob([lines.join('\n')], { type: 'text/csv' }), 'results.csv')
      return
    }
    if (!result) return
    const lines = [['Series', 'Parameter', 'Value', 'SE', 'CI low', 'CI high'].join(',')]
    result.series.forEach((s) => {
      s.fit?.params.forEach((p) => lines.push([s.name, p.name, p.value, p.se, p.ci_low, p.ci_high].join(',')))
      Object.entries(s.fit?.derived ?? {}).forEach(([k, v]) => lines.push([s.name, k, v, '', '', ''].join(',')))
      if (s.fit) lines.push([s.name, 'R squared', s.fit.r_squared, '', '', ''].join(','))
    })
    download(new Blob([lines.join('\n')], { type: 'text/csv' }), 'results.csv')
  }

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">MolPly-Graph</div>
        <div className="view-tabs" role="tablist">
          <button className={view === 'editor' ? 'active' : ''} onClick={() => setView('editor')}>Editor</button>
          <button className={view === 'layout' ? 'active' : ''} onClick={() => setView('layout')}>
            Layout{layoutState.panels.length ? ` (${layoutState.panels.length})` : ''}
          </button>
        </div>

        <section>
          <label>File</label>
          <button onClick={() => {
            const t = project.tableType
            loadSample(blankProject(t === 'column'
              ? { tableType: t, format: 'replicates', groups: 3, replicates: 1, rows: 6 }
              : { tableType: t, format: 'replicates', groups: 2, replicates: 3, rows: t === 'grouped' ? 3 : 8 }))
            setView('editor')
          }}>
            New table
          </button>
          <select value="" title="Load example data" onChange={(e) => {
            if (e.target.value === 'rep') loadSample(sampleProject())
            if (e.target.value === 'sum') loadSample(sampleSummaryProject())
            if (e.target.value === 'bind') loadSample(sampleBindingProject())
            if (e.target.value === 'enz') loadSample(sampleEnzymeProject())
            if (e.target.value === 'col') loadSample(sampleColumnProject())
            if (e.target.value === 'grp') loadSample(sampleGroupedProject())
            setView('editor')
          }}>
            <option value="" disabled>Sample…</option>
            <option value="rep">XY: replicates (dose–response)</option>
            <option value="sum">XY: Mean, SD, N</option>
            <option value="bind">XY: receptor binding (saturation)</option>
            <option value="enz">XY: enzyme substrate inhibition</option>
            <option value="col">Column: one-way ANOVA</option>
            <option value="grp">Grouped: two-way ANOVA</option>
          </select>
          <button onClick={() => fileRef.current?.click()}>Import CSV/XLSX</button>
          <button onClick={() => projRef.current?.click()}>Open project</button>
          <button
            onClick={() =>
              download(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), 'project.molply-graph.json')
            }
          >
            Save project
          </button>
          <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) openData(f); e.target.value = '' }} />
          <input ref={projRef} type="file" hidden accept=".json"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) openProject(f); e.target.value = '' }} />
        </section>

        {view === 'editor' && (<>
        <section>
          <label>Analysis</label>
          {isXY ? (<>
          <select value={project.model} onChange={(e) => set('model', e.target.value)} title={model?.equation}>
            <option value="none">No fit (data only)</option>
            {modelGroups.map(([cat, list]) => (
              <optgroup key={cat} label={cat}>
                {list.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </optgroup>
            ))}
            <option value="custom">User-defined equation…</option>
          </select>
          <select value={project.xTransform} onChange={(e) => set('xTransform', e.target.value as XTransform)}>
            <option value="none">X as is</option>
            <option value="log10">X → log10(X)</option>
          </select>
          <select value={project.error} onChange={(e) => set('error', e.target.value as ErrorKind)}>
            <option value="sem">Mean ± SEM</option>
            <option value="sd">Mean ± SD</option>
            <option value="none">Mean only</option>
          </select>
          <select value={project.band} onChange={(e) => set('band', e.target.value as Band)}>
            <option value="none">No band</option>
            <option value="confidence">95% confidence band</option>
            <option value="prediction">95% prediction band</option>
          </select>
          <select value={project.compare} onChange={(e) => {
              const compare = e.target.value as CompareMode
              setProject((p) => ({
                ...p, compare,
                compareParam: compare === 'param' && !paramList.includes(p.compareParam) ? paramList[0] ?? '' : p.compareParam,
              }))
            }}
            disabled={project.model === 'none'} title="Compare fits (extra sum-of-squares F test and AICc)">
            <option value="none">No comparison</option>
            <option value="models">Compare with another model</option>
            <option value="shared">One curve for all data sets?</option>
            <option value="param">Is a parameter the same for all data sets?</option>
          </select>
          {project.compare === 'param' && project.model !== 'none' && (
            <select value={project.compareParam} onChange={(e) => set('compareParam', e.target.value)}
              title="Parameter shared across data sets (null hypothesis)">
              {!paramList.includes(project.compareParam) && <option value={project.compareParam} disabled>parameter…</option>}
              {paramList.map((k) => <option key={k} value={k}>shared {k}?</option>)}
            </select>
          )}
          {project.compare === 'models' && project.model !== 'none' && (
            <select value={project.compareModel} onChange={(e) => set('compareModel', e.target.value)}
              title="Alternative model (drawn dashed)">
              <option value="none" disabled>vs. model…</option>
              {models.filter((m) => m.id !== project.model).map((m) => (
                <option key={m.id} value={m.id}>vs. {m.name}</option>
              ))}
              {project.model !== 'custom' && <option value="custom">vs. User-defined equation</option>}
            </select>
          )}
          </>) : (<>
            <select value={project.test} title="Statistical test"
              onChange={(e) => {
                const test = e.target.value
                setProject((p) => ({
                  ...p, test,
                  posthoc: test === 'kruskal' ? (p.posthoc === 'none' ? 'none' : 'dunn')
                    : p.posthoc === 'dunn' ? 'tukey' : p.posthoc,
                }))
              }}>
              {(project.tableType === 'column' ? COLUMN_TESTS : GROUPED_TESTS).map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
            {(project.test === 'anova1' || project.test === 'anova2') && (
              <select value={project.posthoc} onChange={(e) => set('posthoc', e.target.value)} title="Multiple comparisons">
                <option value="tukey">Tukey (all pairs)</option>
                {project.test === 'anova1' && <option value="dunnett">Dunnett (vs. first)</option>}
                <option value="sidak">Šídák</option>
                <option value="none">No post test</option>
              </select>
            )}
            {project.test === 'kruskal' && (
              <select value={project.posthoc === 'none' ? 'none' : 'dunn'} onChange={(e) => set('posthoc', e.target.value)}
                title="Multiple comparisons">
                <option value="dunn">Dunn's (all pairs)</option>
                <option value="none">No post test</option>
              </select>
            )}
            <select value={project.groupError} onChange={(e) => set('groupError', e.target.value as GroupError)}>
              <option value="sem">Mean ± SEM</option>
              <option value="sd">Mean ± SD</option>
              <option value="ci95">Mean ± 95% CI</option>
              <option value="none">Mean only</option>
            </select>
            <select value={project.plotKind} onChange={(e) => set('plotKind', e.target.value as PlotKind)}>
              <option value="bar">Bar graph</option>
              <option value="dot">Scatter dot plot</option>
              <option value="box">Box &amp; whiskers</option>
              <option value="violin">Violin plot</option>
            </select>
            {project.plotKind === 'box' && (
              <select value={project.whiskers} onChange={(e) => set('whiskers', e.target.value as 'minmax' | 'tukey')} title="Whiskers">
                <option value="minmax">Whiskers: min to max</option>
                <option value="tukey">Whiskers: Tukey (1.5×IQR)</option>
              </select>
            )}
            <label className="check">
              <input type="checkbox" checked={project.showPoints} onChange={(e) => set('showPoints', e.target.checked)} />
              points
            </label>
            <label className="check">
              <input type="checkbox" checked={project.showNs} onChange={(e) => set('showNs', e.target.checked)} />
              show ns
            </label>
          </>)}
        </section>

        <section>
          <label>Export</label>
          <button onClick={() => exportGraph('png')}>PNG</button>
          <button onClick={() => exportGraph('svg')}>SVG</button>
          <button onClick={() => exportGraph('pdf')}>PDF</button>
          <button onClick={exportResults} disabled={isXY ? !result || project.model === 'none' : !gresult}>Results CSV</button>
          <button className="layout-add" onClick={addCurrentToLayout} title="Add current graph as a panel in Multi-Graph Layout">
            {addedFlash ? 'Added ✓' : '+ Layout'}
          </button>
        </section>
        </>)}
      </header>

      {view === 'editor' && isXY && (project.model === 'custom' || (project.compare === 'models' && project.compareModel === 'custom')) && (
        <div className="custom-eq">
          <label>
            Equation
            <input className="eq" value={project.customEq} spellCheck={false}
              onChange={(e) => set('customEq', e.target.value)} placeholder="Y = Span*exp(-K*X) + Plateau" />
          </label>
          {equationParams(project.customEq).map((k) => (
            <label key={k} className="init">
              {k}
              <input value={project.customInit[k] ?? ''} placeholder="1"
                onChange={(e) => set('customInit', { ...project.customInit, [k]: e.target.value })} />
            </label>
          ))}
          <span className="hint">
            Use X and any parameter names · + − * / ^ · exp ln log10 sqrt abs sin cos erf … · initial values (blank = 1)
          </span>
        </div>
      )}
      {engineStatus && <div className="loading"><span className="spinner" />{engineStatus}</div>}
      {error && <div className="error" onClick={() => setError(null)}>{error}</div>}
      {view === 'editor' && isXY && model?.note && project.model !== 'none' && <div className="note">ℹ {model.note}</div>}
      {view === 'editor' && !isXY && gresult?.plot_error && <div className="note">ℹ {gresult.plot_error}</div>}

      {view === 'layout' ? (
        <LayoutView
          layout={layoutState}
          onChange={setLayout}
          onAddCurrent={addCurrentToLayout}
          onEditPanel={editPanel}
          onExportDownload={download}
          onError={setError}
        />
      ) : (
      <main className="panes">
        <div className="pane left">
          <h2>Data table <small>{TABLE_LABELS[project.tableType]} · {project.tableType === 'column' && project.format === 'replicates' ? 'Raw values' : FORMAT_LABELS[project.format]}</small></h2>
          <TableSetup project={project} onApply={(shape) => setProject((p) => reshape(p, shape))} />
          <DataGrid project={project} onChange={setProject} />
        </div>
        <div className="pane right">
          <h2>Graph {busy && <small className="busy">updating…</small>}</h2>
          <div className="labels">
            <input placeholder="Title" value={project.title} onChange={(e) => set('title', e.target.value)} />
            <input placeholder="X axis" value={project.xLabel} onChange={(e) => set('xLabel', e.target.value)} />
            <input placeholder="Y axis" value={project.yLabel} onChange={(e) => set('yLabel', e.target.value)} />
          </div>
          <StylePanel
            style={project.style}
            seriesNames={project.groups.map((g, i) => g.trim() || defaultGroupName(i))}
            onChange={(st) => set('style', st)}
            xy={isXY}
          >
            {!isXY && (
              <label>
                X labels
                <select value={project.xRotation} onChange={(e) => set('xRotation', +e.target.value)}>
                  <option value={0}>Horizontal</option>
                  <option value={45}>45°</option>
                  <option value={90}>Vertical</option>
                </select>
              </label>
            )}
          </StylePanel>
          {isXY ? (
            <GraphView result={result} band={project.band} title={project.title} xLabel={project.xLabel}
              yLabel={project.yLabel} style={graphStyle} />
          ) : (
            <BarGraph result={gresult} title={project.title} xLabel={project.xLabel} yLabel={project.yLabel}
              style={graphStyle} showPoints={project.showPoints} xRotation={project.xRotation} />
          )}
          <h2>Results</h2>
          {isXY ? <ResultsTable result={result} /> : <GroupResults result={gresult} />}
        </div>
      </main>
      )}
    </div>
  )
}
