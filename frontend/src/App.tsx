import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { api, ENGINE, type AnalysisResult, type GroupResult, type Style, type Band, type ErrorKind, type CompareMode, type ExportFormat, type ModelInfo, type PlotKind, type XTransform } from './api'
import { subscribeStatus, warmup } from './pyodideEngine'
import { DataGrid } from './components/DataGrid'
import { StylePanel } from './components/StylePanel'
import { GraphSizeBar } from './components/GraphSizeBar'
import { TableSetup } from './components/TableSetup'
import { ResultsTable } from './components/ResultsTable'
import { GroupResults } from './components/GroupResults'
import {
  alignStyle, blankProject, createPanel, defaultLayout, effectiveEditorProject, equationParams,
  buildGroupsRequest, buildRequest, COLUMN_TESTS, defaultGroupName, FORMAT_LABELS, GROUPED_TESTS,
  parseCell, reshape, sampleBindingProject, sampleColumnProject, sampleEnzymeProject,
  sampleGroupedProject, sampleProject, sampleSummaryProject, TABLE_LABELS, withDefaults,
  type GroupError, type LayoutPanel, type LayoutState, type Project,
} from './project'
import { blankSynergyState, type SynergyState } from './engine/synergy'
import { blankScatterSheet, importScatterFile, type ScatterSheet } from './engine/scatterPlots'
import {
  buildEditorProjectsFromSelection, buildSynergyStateFromSelection, readClipboardTextToWorkbook, readWorkbookFile,
  type ParsedWorkbook,
} from './engine/spreadsheetImport'
import { copySvgToClipboard } from './engine/export'
import { useI18n } from './i18n'
import { ImportWizardModal } from './components/ImportWizardModal'
import type { ViewExportActions } from './viewActions'
import './App.css'

const IS_DEV = import.meta.env.VITE_EDITION === 'dev'

interface EditorSheet {
  id: string
  name: string
  project: Project
}

const makeBlankEditorProject = (): Project =>
  blankProject({ tableType: 'xy', format: 'replicates', groups: 2, replicates: 3, rows: 8 })

const loadGraphView = () => import('./components/GraphView').then((m) => ({ default: m.GraphView }))
const loadBarGraph = () => import('./components/BarGraph').then((m) => ({ default: m.BarGraph }))
const loadLayoutView = () => import('./components/LayoutView').then((m) => ({ default: m.LayoutView }))
const loadSynergyView = () => import('./components/SynergyView').then((m) => ({ default: m.SynergyView }))
const loadScatterView = () => import('./components/ScatterView').then((m) => ({ default: m.ScatterView }))
const GraphView = lazy(loadGraphView)
const BarGraph = lazy(loadBarGraph)
const LayoutView = lazy(loadLayoutView)
const SynergyView = lazy(loadSynergyView)
const ScatterView = lazy(loadScatterView)

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export default function App() {
  const { lang, setLang, t } = useI18n()
  const [sheets, setSheets] = useState<EditorSheet[]>(() => [
    { id: 'sheet-1', name: 'Sheet 1', project: makeBlankEditorProject() },
  ])
  const [activeSheetIdx, setActiveSheetIdx] = useState(0)
  const [layoutState, setLayoutState] = useState<LayoutState>(() => defaultLayout())
  const [models, setModels] = useState<ModelInfo[]>([])
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [gresult, setGresult] = useState<GroupResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'editor' | 'layout' | 'synergy' | 'scatter'>('editor')
  const [synergyState, setSynergyState] = useState<SynergyState>(blankSynergyState)
  const [scatterSheets, setScatterSheets] = useState<ScatterSheet[]>(() => [blankScatterSheet('volcano', 'Sheet 1')])
  const [activeScatterIdx, setActiveScatterIdx] = useState(0)
  const [graphVisible, setGraphVisible] = useState(false)
  const [addedFlash, setAddedFlash] = useState(false)
  const [copiedFlash, setCopiedFlash] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sheetsOpen, setSheetsOpen] = useState(true)
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [openMenu, setOpenMenu] = useState<'upload' | 'export' | null>(null)
  const [pendingImport, setPendingImport] = useState<{
    workbook: ParsedWorkbook
    mode: 'editor' | 'synergy'
    targetPlateIndex?: number
    targetPlateName?: string
  } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const dragCounterRef = useRef(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const projRef = useRef<HTMLInputElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const childActionsRef = useRef<ViewExportActions | null>(null)

  const safeSheetIdx = Math.min(Math.max(0, activeSheetIdx), Math.max(0, sheets.length - 1))
  const activeSheet = sheets[safeSheetIdx] ?? sheets[0]
  const project = activeSheet.project

  const setProject = (updater: Project | ((prev: Project) => Project)) => {
    setSheets((prev) =>
      prev.map((sh, idx) =>
        idx === safeSheetIdx
          ? { ...sh, project: typeof updater === 'function' ? updater(sh.project) : updater }
          : sh,
      ),
    )
  }

  useEffect(() => {
    if (!openMenu) return
    const onDocDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenMenu(null) }
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  const isXY = project.tableType === 'xy'
  const setLayout = (next: LayoutState) => setLayoutState(next)
  const addCurrentToLayout = () => {
    setLayoutState((cur) => ({ ...cur, panels: [...cur.panels, createPanel(effectiveEditorProject(project))] }))
    setAddedFlash(true)
    setTimeout(() => setAddedFlash(false), 1400)
  }
  const loadSample = (next: Project, name?: string) => {
    setSheets((prev) =>
      prev.map((sh, idx) =>
        idx === safeSheetIdx ? { ...sh, name: name ?? (next.title || sh.name), project: next } : sh,
      ),
    )
  }
  const addEditorSheet = () => {
    const nextNum = sheets.length + 1
    setSheets((prev) => [
      ...prev,
      { id: `sheet-${Date.now()}-${nextNum}`, name: `Sheet ${nextNum}`, project: makeBlankEditorProject() },
    ])
    setActiveSheetIdx(sheets.length)
  }
  const removeEditorSheet = (idx: number) => {
    if (sheets.length <= 1) return
    setSheets((prev) => prev.filter((_, i) => i !== idx))
    setActiveSheetIdx((cur) => Math.min(cur > idx ? cur - 1 : cur, sheets.length - 2))
  }
  const clearEditorSheets = () => {
    setSheets([{ id: `sheet-${Date.now()}`, name: 'Sheet 1', project: makeBlankEditorProject() }])
    setActiveSheetIdx(0)
  }
  const editPanel = (panel: LayoutPanel) => {
    setProject(JSON.parse(JSON.stringify(panel.project)) as Project)
    setGraphVisible(true)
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
  const effProject = useMemo(() => effectiveEditorProject(project), [project])
  const request = useMemo(() => buildRequest(effProject), [effProject])
  const requestKey = isXY ? JSON.stringify(request) : ''
  const groupsRequest = useMemo(() => buildGroupsRequest(effProject), [effProject])
  const groupsKey = isXY ? '' : JSON.stringify(groupsRequest)
  const model = models.find((m) => m.id === project.model)
  const graphStyle = useMemo(
    () =>
      alignStyle(
        project,
        isXY
          ? result?.series.map((s) => s.name) ?? request.series.map((s) => s.name)
          : gresult?.series.map((s) => s.name) ??
            (groupsRequest.table_type === 'column'
              ? (groupsRequest.groups ?? []).map((g) => g.name)
              : (groupsRequest.datasets ?? []).map((d) => d.name)),
      ),
    [project, result, gresult, request, groupsRequest, isXY],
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

  useEffect(() => {
    const unsub = ENGINE === 'pyodide' ? subscribeStatus(setEngineStatus) : undefined
    if (ENGINE === 'pyodide') warmup()
    void loadGraphView()
    void loadBarGraph()
    api.models().then(setModels).catch((e: Error) => setError(`Engine unavailable: ${e.message}`))
    return unsub
  }, [])

  // Live recalculation (debounced): runs once the user clicks "Plot Graph".
  useEffect(() => {
    if (!graphVisible || !isXY || request.series.length === 0) {
      if (!isXY || request.series.length === 0) setResult(null)
      return
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      setBusy(true)
      api
        .analyze(request, ctrl.signal)
        .then((r) => {
          setResult(r)
          setError(null)
        })
        .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
        .finally(() => setBusy(false))
    }, 200)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, graphVisible])

  // Column / Grouped: descriptives + test + brackets, same live loop.
  useEffect(() => {
    const empty = groupsRequest.table_type === 'column' ? !groupsRequest.groups?.length : !groupsRequest.datasets?.length
    if (!graphVisible || isXY || empty) {
      if (isXY || empty) setGresult(null)
      return
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      setBusy(true)
      api
        .analyzeGroups(groupsRequest, ctrl.signal)
        .then((r) => {
          setGresult(r)
          setError(null)
        })
        .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
        .finally(() => setBusy(false))
    }, 200)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupsKey, graphVisible])

  const openImportWizard = async (f: File, targetMode: 'editor' | 'synergy') => {
    try {
      const workbook = await readWorkbookFile(f)
      setPendingImport({ workbook, mode: targetMode })
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const openData = async (f: File) => {
    if (IS_DEV && view === 'scatter') {
      try {
        const safeSc = Math.min(Math.max(0, activeScatterIdx), Math.max(0, scatterSheets.length - 1))
        const cur = scatterSheets[safeSc] ?? scatterSheets[0]
        const next = await importScatterFile(f, cur)
        setScatterSheets((prev) => prev.map((s, i) => (i === safeSc ? { ...next, name: f.name.replace(/\.[^.]+$/, '') } : s)))
        setError(null)
      } catch (e) {
        setError((e as Error).message)
      }
      return
    }
    await openImportWizard(f, view === 'synergy' ? 'synergy' : 'editor')
  }

  const openProject = async (f: File) => {
    try {
      const p = JSON.parse(await f.text()) as Project
      if (p.version !== 2 || !Array.isArray(p.rows) || !Array.isArray(p.groups)) throw new Error('Not a MolPly-Graph project file')
      const normalized = withDefaults(p)
      if (normalized.layout) setLayoutState(normalized.layout)
      loadSample(normalized, f.name.replace(/\.json$/i, ''))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    dragCounterRef.current += 1
    setDragOver(true)
  }
  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }
  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1)
    if (dragCounterRef.current === 0) setDragOver(false)
  }
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    dragCounterRef.current = 0
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    if (/\.json$/i.test(file.name)) {
      void openProject(file)
    } else if (/\.(xlsx|xls|xlsm|csv|tsv|txt)$/i.test(file.name)) {
      void openData(file)
    } else {
      setError(`Unsupported file type: ${file.name} (expected .xlsx, .xls, .csv, .tsv, or .json)`)
    }
  }

  const buildExportStyle = (): Style => ({
    title: project.title, x_label: project.xLabel, y_label: project.yLabel, band: project.band, dpi: 300,
    x_scale: graphStyle.xScale, y_scale: graphStyle.yScale,
    x_min: parseCell(graphStyle.xMin), x_max: parseCell(graphStyle.xMax),
    y_min: parseCell(graphStyle.yMin), y_max: parseCell(graphStyle.yMax),
    points: graphStyle.points, marker_size: graphStyle.markerSize, line_width: graphStyle.lineWidth,
    legend: graphStyle.legend === 'auto' ? null : graphStyle.legend === 'show',
    plot_width: graphStyle.plotWidth > 0 ? graphStyle.plotWidth : undefined,
    plot_height: graphStyle.plotHeight || 420,
    font_size: graphStyle.fontSize || 13,
    series: graphStyle.series,
  })

  const exportGraph = async (format: ExportFormat) => {
    try {
      const style = buildExportStyle()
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

  const copyGraph = async () => {
    try {
      const style = buildExportStyle()
      const svgBlob = isXY
        ? await api.export(request, style, 'svg')
        : await api.exportGroups(
          groupsRequest,
          { ...style, x_min: null, x_max: null, points: project.showPoints ? 'individual' : 'mean', x_rotation: project.xRotation },
          'svg',
        )
      await copySvgToClipboard(await svgBlob.text(), undefined, undefined, 300)
      setCopiedFlash(true)
      setTimeout(() => setCopiedFlash(false), 1600)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const exportResults = () => {
    if (!isXY) {
      if (!gresult) return
      const q = (v: unknown) => (typeof v === 'string' && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v ?? ''))
      const lines: string[] = []
      const tRes = gresult.test
      if (tRes && !tRes.error) {
        lines.push(q(tRes.name))
        tRes.rows.forEach(([k, v]) => lines.push([q(k), q(v)].join(',')))
        if (tRes.comparisons.length) {
          lines.push('', ['Comparison', 'Row', 'Mean diff', 'CI low', 'CI high', 'Adjusted P', 'Summary'].join(','))
          tRes.comparisons.forEach((c) =>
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

  const triggerGlobalCopy = () => {
    setOpenMenu(null)
    if (view === 'editor') void copyGraph()
    else void childActionsRef.current?.copy()
  }
  const triggerGlobalExport = (format: ExportFormat) => {
    setOpenMenu(null)
    if (view === 'editor') void exportGraph(format)
    else void childActionsRef.current?.exportFormat(format)
  }
  const triggerGlobalCsv = () => {
    setOpenMenu(null)
    if (view === 'editor') exportResults()
    else childActionsRef.current?.exportCsv?.()
  }

  const newBlankTable = () => {
    setOpenMenu(null)
    if (view === 'synergy') {
      setSynergyState(blankSynergyState())
      return
    }
    if (IS_DEV && view === 'scatter') {
      const safeSc = Math.min(Math.max(0, activeScatterIdx), Math.max(0, scatterSheets.length - 1))
      const curKind = scatterSheets[safeSc]?.kind ?? 'volcano'
      setScatterSheets([blankScatterSheet(curKind, 'Sheet 1')])
      setActiveScatterIdx(0)
      return
    }
    const tt = project.tableType
    loadSample(blankProject(tt === 'column'
      ? { tableType: tt, format: 'replicates', groups: 3, replicates: 1, rows: 6 }
      : { tableType: tt, format: 'replicates', groups: 2, replicates: 3, rows: tt === 'grouped' ? 3 : 8 }))
    setView('editor')
  }

  const sampleItems: { id: string; title: string; badge1: string; badge2: string; load: () => Project }[] = [
    { id: 'rep', title: 'Dose–Response (4PL)', badge1: 'XY', badge2: 'Replicates', load: sampleProject },
    { id: 'sum', title: 'Mean ± SD, N', badge1: 'XY', badge2: 'Summary', load: sampleSummaryProject },
    { id: 'bind', title: 'Receptor Binding', badge1: 'XY', badge2: 'Saturation', load: sampleBindingProject },
    { id: 'enz', title: 'Enzyme Kinetics', badge1: 'XY', badge2: 'Inhibition', load: sampleEnzymeProject },
    { id: 'col', title: 'One-way ANOVA', badge1: 'Column', badge2: 'Tukey', load: sampleColumnProject },
    { id: 'grp', title: 'Two-way ANOVA', badge1: 'Grouped', badge2: 'Šídák', load: sampleGroupedProject },
  ]

  return (
    <div
      className="app"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) openData(f); e.target.value = '' }} />
      <input ref={projRef} type="file" hidden accept=".json"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) openProject(f); e.target.value = '' }} />

      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-box">
            <strong>{t('dropTitle')}</strong>
            <span>{view === 'synergy' ? t('dropSubSynergy') : view === 'scatter' ? t('dropSubScatter') : t('dropSubEditor')}</span>
          </div>
        </div>
      )}

      {/* MolPly-LCMS-unified Sticky 3-Column Header */}
      <header className="app-header">
        <div className="brand">
          <button
            type="button"
            className="sidebar-toggle"
            onClick={() => setSidebarOpen((o) => !o)}
            title={sidebarOpen ? (lang === 'kr' ? '사이드바 접기' : 'Hide sidebar') : (lang === 'kr' ? '사이드바 열기' : 'Show sidebar')}
            aria-label="Toggle sidebar"
          >
            ☰
          </button>
          <div className="brand-icon">GR</div>
          <div className="brand-title">
            MolPly-Graph
            {IS_DEV && <span className="badge badge-amber">DEV</span>}
          </div>
        </div>

        <nav className="tabs" role="tablist">
          <button type="button" className={`tab-btn ${view === 'editor' ? 'active' : ''}`} onClick={() => setView('editor')}>
            {t('navEditor')}
          </button>
          <button type="button" className={`tab-btn ${view === 'synergy' ? 'active' : ''}`} onClick={() => setView('synergy')}>
            {t('navSynergy')}
          </button>
          {IS_DEV && (
            <button type="button" className={`tab-btn ${view === 'scatter' ? 'active' : ''}`} onClick={() => setView('scatter')}>
              {t('navScatter')}
            </button>
          )}
          {IS_DEV && (
            <button type="button" className={`tab-btn ${view === 'layout' ? 'active' : ''}`} onClick={() => setView('layout')}>
              {t('navLayout')}{layoutState.panels.length ? ` (${layoutState.panels.length})` : ''}
            </button>
          )}
        </nav>

        <div className="header-actions" ref={menuWrapRef}>
          <div className="lang-switch" role="group" aria-label="Language">
            <button type="button" className={`lang-btn ${lang === 'kr' ? 'active' : ''}`} onClick={() => setLang('kr')}>KR</button>
            <button type="button" className={`lang-btn ${lang === 'en' ? 'active' : ''}`} onClick={() => setLang('en')}>EN</button>
          </div>

          <div className="dropdown">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setOpenMenu((m) => (m === 'upload' ? null : 'upload'))}
            >
              {t('uploadMenu')} ▾
            </button>
            {openMenu === 'upload' && (
              <div className="dropdown-menu">
                <button type="button" onClick={() => { setOpenMenu(null); fileRef.current?.click() }}>
                  <span>{t('importCsvXlsx')}</span>
                  <small>.xlsx / .csv</small>
                </button>
                <button type="button" onClick={() => { setOpenMenu(null); projRef.current?.click() }}>
                  <span>{t('openProject')}</span>
                  <small>.json</small>
                </button>
                <div className="dropdown-divider" />
                <button type="button" onClick={newBlankTable}>
                  <span>{t('newTable')}</span>
                  <small>Blank</small>
                </button>
              </div>
            )}
          </div>

          <div className="dropdown">
            <button
              type="button"
              className="btn"
              onClick={() => setOpenMenu((m) => (m === 'export' ? null : 'export'))}
            >
              {t('exportMenu')} ▾
            </button>
            {openMenu === 'export' && (
              <div className="dropdown-menu">
                <button type="button" onClick={triggerGlobalCopy}>
                  <span>{lang === 'kr' ? '그래프 복사 (투명 배경)' : 'Copy Graph (Transparent)'}</span>
                  <small>PNG</small>
                </button>
                <button type="button" onClick={() => triggerGlobalExport('png')}>
                  <span>{lang === 'kr' ? '그래프 이미지 (PNG)' : 'Graph Image (PNG)'}</span>
                  <small>.png</small>
                </button>
                <button type="button" onClick={() => triggerGlobalExport('svg')}>
                  <span>{lang === 'kr' ? '벡터 그래픽 (SVG)' : 'Vector Graphic (SVG)'}</span>
                  <small>.svg</small>
                </button>
                <button type="button" onClick={() => triggerGlobalExport('pdf')}>
                  <span>{lang === 'kr' ? '논문용 PDF' : 'Publication PDF'}</span>
                  <small>.pdf</small>
                </button>
                <div className="dropdown-divider" />
                {view !== 'layout' && (
                  <button
                    type="button"
                    disabled={view === 'editor' && (isXY ? !result || project.model === 'none' : !gresult)}
                    onClick={triggerGlobalCsv}
                  >
                    <span>{t('resultsCsv')}</span>
                    <small>.csv</small>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null)
                    download(
                      new Blob([JSON.stringify({ ...project, layout: layoutState }, null, 2)], { type: 'application/json' }),
                      'project.molply-graph.json',
                    )
                  }}
                >
                  <span>{t('saveProject')}</span>
                  <small>.json</small>
                </button>
                {IS_DEV && view === 'editor' && (
                  <>
                    <div className="dropdown-divider" />
                    <button type="button" onClick={() => { setOpenMenu(null); addCurrentToLayout() }}>
                      <span>{t('addToLayout')}</span>
                      <small>Layout</small>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {engineStatus && (graphVisible || (IS_DEV && view === 'layout')) && (
        <div className="loading"><span className="spinner" />{engineStatus}</div>
      )}
      {error && <div className="error" onClick={() => setError(null)}>{error}</div>}
      {view === 'editor' && graphVisible && isXY && model?.note && project.model !== 'none' && <div className="note">ℹ {model.note}</div>}
      {view === 'editor' && graphVisible && !isXY && gresult?.plot_error && <div className="note">ℹ {gresult.plot_error}</div>}

      {view === 'synergy' ? (
        <Suspense fallback={<div className="empty">Loading matrix workspace…</div>}>
          <SynergyView
            state={synergyState}
            onChange={setSynergyState}
            onDownload={download}
            onError={setError}
            actionsRef={childActionsRef}
            sidebarOpen={sidebarOpen}
            onImportFile={(f) => void openImportWizard(f, 'synergy')}
            onPasteBlock={(text, targetPlateIndex, targetPlateName) => {
              setPendingImport({
                workbook: readClipboardTextToWorkbook(text),
                mode: 'synergy',
                targetPlateIndex,
                targetPlateName,
              })
            }}
          />
        </Suspense>
      ) : IS_DEV && view === 'scatter' ? (
        <Suspense fallback={<div className="empty">Loading scatter workspace…</div>}>
          <ScatterView
            sheets={scatterSheets}
            activeIdx={activeScatterIdx}
            onChangeSheets={(next, nextIdx) => {
              setScatterSheets(next)
              if (nextIdx !== undefined) setActiveScatterIdx(nextIdx)
            }}
            onDownload={download}
            onError={setError}
            actionsRef={childActionsRef}
            sidebarOpen={sidebarOpen}
          />
        </Suspense>
      ) : IS_DEV && view === 'layout' ? (
        <Suspense fallback={<div className="empty">Loading layout…</div>}>
          <LayoutView
            layout={layoutState}
            onChange={setLayout}
            onAddCurrent={addCurrentToLayout}
            onEditPanel={editPanel}
            onExportDownload={download}
            onError={setError}
            actionsRef={childActionsRef}
            sidebarOpen={sidebarOpen}
          />
        </Suspense>
      ) : (
        <div className="app-layout">
          {sidebarOpen && (
            <aside className="sidebar">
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
                          className={`sample-item ${idx === safeSheetIdx ? 'active' : ''}`}
                          onClick={() => setActiveSheetIdx(idx)}
                        >
                          <div className="sample-item-top">
                            <strong>{sh.name}</strong>
                            {sheets.length > 1 && (
                              <button
                                type="button"
                                className="sample-del"
                                title={lang === 'kr' ? '시트 삭제' : 'Remove sheet'}
                                onClick={(e) => { e.stopPropagation(); removeEditorSheet(idx) }}
                              >
                                ×
                              </button>
                            )}
                          </div>
                          <div className="sample-badges">
                            <span className="badge">{TABLE_LABELS[sh.project.tableType]}</span>
                            <span className="badge badge-teal">{sh.project.rows.length}×{sh.project.groups.length}</span>
                          </div>
                        </div>
                      ))}
                      <div className="sb-row-2" style={{ marginTop: 4 }}>
                        <button type="button" className="btn btn-sm" onClick={addEditorSheet}>{t('addSheet')}</button>
                        <button type="button" className="btn btn-sm" onClick={clearEditorSheets}>{t('clear')}</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className={`run-folder ${examplesOpen ? 'open' : ''}`}>
                  <button type="button" className="run-folder-head" onClick={() => setExamplesOpen((o) => !o)}>
                    <span>{examplesOpen ? '▾' : '▸'} {t('examplesSec')}</span>
                    <span className="badge">{sampleItems.length}</span>
                  </button>
                  {examplesOpen && (
                    <div className="run-folder-body">
                      {sampleItems.map((it) => (
                        <div key={it.id} className="sample-item" onClick={() => loadSample(it.load(), it.title)}>
                          <div className="sample-item-top"><strong>{it.title}</strong></div>
                          <div className="sample-badges">
                            <span className="badge">{it.badge1}</span>
                            <span className="badge badge-teal">{it.badge2}</span>
                          </div>
                        </div>
                      ))}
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
              <div className="card pane-card">
                <div className="card-head">
                  <div className="card-title">
                    {t('dataTable')}
                    <span className="badge">{activeSheet.name}</span>
                    <span className="badge badge-teal">
                      {TABLE_LABELS[project.tableType]} · {project.tableType === 'column' && project.format === 'replicates' ? 'Raw' : FORMAT_LABELS[project.format]}
                    </span>
                  </div>
                </div>
                <div className="card-body">
                  {/* Table Setup right above Data Table */}
                  <div className="pane-setup-bar">
                    <TableSetup project={project} onApply={(shape) => setProject((p) => reshape(p, shape))} />
                  </div>
                  <DataGrid
                    project={project}
                    onChange={setProject}
                    onPasteBlock={(text) => {
                      setPendingImport({
                        workbook: readClipboardTextToWorkbook(text),
                        mode: 'editor',
                      })
                    }}
                  />
                </div>
              </div>

              <div className="card pane-card">
                <div className="card-head">
                  <div className="card-title">
                    {lang === 'kr' ? '그래프 · 분석 결과' : 'Graph & Results'}
                    {busy && <span className="badge badge-amber">updating…</span>}
                  </div>
                  <div className="card-head-actions">
                    {graphVisible && (
                      <>
                        <button type="button" className="btn btn-sm" onClick={copyGraph} title={t('copyTransparentTip')}>
                          {copiedFlash ? t('copied') : t('copyGraph')}
                        </button>
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => exportGraph('png')}>PNG</button>
                        {IS_DEV && (
                          <button type="button" className="btn btn-sm btn-toggle-on" onClick={addCurrentToLayout}>
                            {addedFlash ? t('addedToLayout') : t('addToLayout')}
                          </button>
                        )}
                        <button type="button" className="btn btn-sm" onClick={() => setGraphVisible(false)}>
                          {t('graphSetup')}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="card-body">
                  {/* Analysis settings right above Graph */}
                  <div className="analysis-bar">
                    {isXY ? (
                      <>
                        <label className="ab-field ab-grow">
                          {lang === 'kr' ? '회귀 모델' : 'Regression Model'}
                          <select value={project.model} onChange={(e) => set('model', e.target.value)} title={model?.equation}>
                            <option value="none">No fit (data only)</option>
                            {modelGroups.length > 0 ? modelGroups.map(([cat, list]) => (
                              <optgroup key={cat} label={cat}>
                                {list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                              </optgroup>
                            )) : (
                              <option value={project.model}>{project.model}</option>
                            )}
                            <option value="custom">User-defined equation…</option>
                          </select>
                        </label>
                        <label className="ab-field">
                          {lang === 'kr' ? 'X 변환' : 'X Transform'}
                          <select value={project.xTransform} onChange={(e) => set('xTransform', e.target.value as XTransform)}>
                            <option value="none">X as is</option>
                            <option value="log10">log10(X)</option>
                          </select>
                        </label>
                        <label className="ab-field">
                          {t('errorBar')}
                          <select value={project.error} onChange={(e) => set('error', e.target.value as ErrorKind)}>
                            <option value="sem">Mean ± SEM</option>
                            <option value="sd">Mean ± SD</option>
                            <option value="none">Mean only</option>
                          </select>
                        </label>
                        <label className="ab-field">
                          {lang === 'kr' ? '신뢰/예측 구간' : 'Band'}
                          <select value={project.band} onChange={(e) => set('band', e.target.value as Band)}>
                            <option value="none">No band</option>
                            <option value="confidence">95% CI band</option>
                            <option value="prediction">95% prediction</option>
                          </select>
                        </label>
                        <label className="ab-field">
                          {lang === 'kr' ? '모델 비교' : 'Compare Fits'}
                          <select
                            value={project.compare}
                            onChange={(e) => {
                              const compare = e.target.value as CompareMode
                              setProject((p) => ({
                                ...p, compare,
                                compareParam: compare === 'param' && !paramList.includes(p.compareParam) ? paramList[0] ?? '' : p.compareParam,
                              }))
                            }}
                            disabled={project.model === 'none'}
                          >
                            <option value="none">No comparison</option>
                            <option value="models">Compare with another model</option>
                            <option value="shared">One curve for all data sets?</option>
                            <option value="param">Is a parameter shared?</option>
                          </select>
                        </label>
                        {project.compare === 'param' && project.model !== 'none' && (
                          <label className="ab-field">
                            {lang === 'kr' ? '공유 파라미터' : 'Shared Parameter'}
                            <select value={project.compareParam} onChange={(e) => set('compareParam', e.target.value)}>
                              {!paramList.includes(project.compareParam) && <option value={project.compareParam} disabled>parameter…</option>}
                              {paramList.map((k) => <option key={k} value={k}>shared {k}?</option>)}
                            </select>
                          </label>
                        )}
                        {project.compare === 'models' && project.model !== 'none' && (
                          <label className="ab-field">
                            {lang === 'kr' ? '비교 모델' : 'Alternative Model'}
                            <select value={project.compareModel} onChange={(e) => set('compareModel', e.target.value)}>
                              <option value="none" disabled>vs. model…</option>
                              {models.filter((m) => m.id !== project.model).map((m) => (
                                <option key={m.id} value={m.id}>vs. {m.name}</option>
                              ))}
                              {project.model !== 'custom' && <option value="custom">vs. User-defined equation</option>}
                            </select>
                          </label>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="ab-field">
                          <span>{lang === 'kr' ? '그래프 유형' : 'Plot Type'}</span>
                          <div className="plot-pills">
                            {([
                              ['bar', 'Bar'],
                              ['dot', 'Scatter dot'],
                              ['box', 'Box'],
                              ['violin', 'Violin'],
                            ] as [PlotKind, string][]).map(([id, lbl]) => (
                              <button
                                key={id}
                                type="button"
                                className={project.plotKind === id ? 'active' : ''}
                                onClick={() => set('plotKind', id)}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                        <label className="ab-field ab-grow">
                          {lang === 'kr' ? '통계 검정' : 'Statistical Test'}
                          <select
                            value={project.test}
                            onChange={(e) => {
                              const test = e.target.value
                              setProject((p) => ({
                                ...p, test,
                                posthoc: test === 'kruskal' ? (p.posthoc === 'none' ? 'none' : 'dunn')
                                  : p.posthoc === 'dunn' ? 'tukey' : p.posthoc,
                              }))
                            }}
                          >
                            {(project.tableType === 'column' ? COLUMN_TESTS : GROUPED_TESTS).map(([id, label]) => (
                              <option key={id} value={id}>{label}</option>
                            ))}
                          </select>
                        </label>
                        {(project.test === 'anova1' || project.test === 'anova2') && (
                          <label className="ab-field">
                            {lang === 'kr' ? '사후 검정' : 'Post-hoc'}
                            <select value={project.posthoc} onChange={(e) => set('posthoc', e.target.value)}>
                              <option value="tukey">Tukey (all pairs)</option>
                              {project.test === 'anova1' && <option value="dunnett">Dunnett (vs. first)</option>}
                              <option value="sidak">Šídák</option>
                              <option value="none">No post test</option>
                            </select>
                          </label>
                        )}
                        {project.test === 'kruskal' && (
                          <label className="ab-field">
                            {lang === 'kr' ? '사후 검정' : 'Post-hoc'}
                            <select value={project.posthoc === 'none' ? 'none' : 'dunn'} onChange={(e) => set('posthoc', e.target.value)}>
                              <option value="dunn">Dunn&apos;s (all pairs)</option>
                              <option value="none">No post test</option>
                            </select>
                          </label>
                        )}
                        <label className="ab-field">
                          {t('errorBar')}
                          <select value={project.groupError} onChange={(e) => set('groupError', e.target.value as GroupError)}>
                            <option value="sem">Mean ± SEM</option>
                            <option value="sd">Mean ± SD</option>
                            <option value="ci95">Mean ± 95% CI</option>
                            <option value="none">Mean only</option>
                          </select>
                        </label>
                        {project.plotKind === 'box' && (
                          <label className="ab-field">
                            Whiskers
                            <select value={project.whiskers} onChange={(e) => set('whiskers', e.target.value as 'minmax' | 'tukey')}>
                              <option value="minmax">Min to max</option>
                              <option value="tukey">Tukey (1.5×IQR)</option>
                            </select>
                          </label>
                        )}
                        <div className="ab-checks">
                          <label className="chk-box">
                            <input type="checkbox" checked={project.showPoints} onChange={(e) => set('showPoints', e.target.checked)} />
                            <span>Points</span>
                          </label>
                          <label className="chk-box">
                            <input type="checkbox" checked={project.showNs} onChange={(e) => set('showNs', e.target.checked)} />
                            <span>Show ns</span>
                          </label>
                        </div>
                      </>
                    )}
                  </div>

                  {isXY && (project.model === 'custom' || (project.compare === 'models' && project.compareModel === 'custom')) && (
                    <div className="custom-eq" style={{ marginBottom: 10 }}>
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
                        Use X and parameter names · + − * / ^ · exp ln log10 sqrt abs sin cos erf …
                      </span>
                    </div>
                  )}

                  {!graphVisible ? (
                    <div className="graph-launch">
                      <h2>{t('createGraph')}</h2>
                      <p className="launch-sub">{t('createGraphSub')}</p>
                      <button className="plot-btn" onClick={() => setGraphVisible(true)}>
                        {t('plotGraph')} ▶
                      </button>
                      <div className={`engine-pill ${engineStatus ? 'warming' : 'ready'}`}>
                        {engineStatus ? (
                          <><span className="spinner" /> {engineStatus}</>
                        ) : (
                          <>{t('engineReady')}</>
                        )}
                      </div>
                    </div>
                  ) : (<>
                    <div className="labels">
                      <input placeholder="Title" value={project.title} onChange={(e) => set('title', e.target.value)} />
                      <input placeholder="X axis" value={project.xLabel} onChange={(e) => set('xLabel', e.target.value)} />
                      <input placeholder="Y axis" value={project.yLabel} onChange={(e) => set('yLabel', e.target.value)} />
                    </div>
                    <GraphSizeBar
                      width={project.style.plotWidth ?? 0}
                      height={project.style.plotHeight ?? 420}
                      fontSize={project.style.fontSize ?? 13}
                      defaultHeight={420}
                      defaultFontSize={13}
                      onChange={(patch) => set('style', {
                        ...project.style,
                        ...(patch.width !== undefined ? { plotWidth: patch.width } : {}),
                        ...(patch.height !== undefined ? { plotHeight: patch.height } : {}),
                        ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
                      })}
                    />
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
                    <Suspense fallback={<div className="empty">Loading graph…</div>}>
                      {isXY ? (
                        <GraphView result={result} band={project.band} title={project.title} xLabel={project.xLabel}
                          yLabel={project.yLabel} style={graphStyle} />
                      ) : (
                        <BarGraph result={gresult} title={project.title} xLabel={project.xLabel} yLabel={project.yLabel}
                          style={graphStyle} showPoints={project.showPoints} xRotation={project.xRotation} />
                      )}
                    </Suspense>
                    <h3 className="results-heading">{t('results')}</h3>
                    {isXY ? <ResultsTable result={result} /> : <GroupResults result={gresult} />}
                  </>)}
                </div>
              </div>
            </div>
          </main>
        </div>
      )}

      {pendingImport && (
        pendingImport.mode === 'synergy' ? (
          <ImportWizardModal
            mode="synergy"
            workbook={pendingImport.workbook}
            targetPlateIndex={pendingImport.targetPlateIndex}
            targetPlateName={pendingImport.targetPlateName}
            onCancel={() => setPendingImport(null)}
            onConfirmSynergy={(cfg) => {
              setSynergyState((cur) => buildSynergyStateFromSelection(pendingImport.workbook, cfg, cur))
              setPendingImport(null)
              setView('synergy')
            }}
          />
        ) : (
          <ImportWizardModal
            mode="editor"
            workbook={pendingImport.workbook}
            onCancel={() => setPendingImport(null)}
            onConfirmEditor={(cfg) => {
              const imported = buildEditorProjectsFromSelection(pendingImport.workbook, cfg)
              if (imported.length > 1) {
                setSheets(
                  imported.map((item, i) => ({
                    id: `sheet-${Date.now()}-${i}`,
                    name: item.name,
                    project: item.project,
                  })),
                )
                setActiveSheetIdx(0)
              } else if (imported.length === 1) {
                const one = imported[0]
                const fromFile = pendingImport.workbook.fileName !== 'Clipboard (Paste)'
                setSheets((prev) =>
                  prev.map((sh, idx) =>
                    idx === safeSheetIdx
                      ? { ...sh, name: fromFile ? one.name : sh.name, project: one.project }
                      : sh,
                  ),
                )
              }
              setPendingImport(null)
              setView('editor')
            }}
          />
        )
      )}
    </div>
  )
}
