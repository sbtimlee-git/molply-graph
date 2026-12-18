import { useEffect, useState, type MutableRefObject } from 'react'
import { api, type AnalysisResult, type ExportFormat, type GroupResult } from '../api'
import { copySvgToClipboard } from '../engine/export'
import { useI18n } from '../i18n'
import {
  alignStyle, buildGroupsRequest, buildRequest, panelToExport, sampleLayoutPanels,
  type LayoutPanel, type LayoutState, type Project,
} from '../project'
import type { ViewExportActions } from '../viewActions'
import { GraphView } from './GraphView'
import { BarGraph } from './BarGraph'

interface Props {
  layout: LayoutState
  onChange: (next: LayoutState) => void
  onAddCurrent: () => void
  onEditPanel: (panel: LayoutPanel) => void
  onExportDownload: (blob: Blob, filename: string) => void
  onError: (msg: string) => void
  actionsRef?: MutableRefObject<ViewExportActions | null>
  sidebarOpen?: boolean
}

function panelLetter(index: number, style: LayoutState['labelStyle']): string {
  if (style === 'none') return ''
  const base = style === 'abc' ? 97 : 65
  if (index < 26) return String.fromCharCode(base + index)
  return String.fromCharCode(base + Math.floor(index / 26) - 1) + String.fromCharCode(base + (index % 26))
}

type CachedRes = { kind: 'xy'; data: AnalysisResult } | { kind: 'groups'; data: GroupResult } | { kind: 'err'; msg: string }

export function LayoutView({
  layout, onChange, onAddCurrent, onEditPanel, onExportDownload, onError, actionsRef, sidebarOpen = true,
}: Props) {
  const { t, lang } = useI18n()
  const [cache, setCache] = useState<Record<string, CachedRes>>({})
  const [exporting, setExporting] = useState(false)
  const [copiedFlash, setCopiedFlash] = useState(false)

  // Compute analysis results for any panels not yet in cache
  useEffect(() => {
    let cancelled = false
    const missing = layout.panels.filter((p) => !cache[p.id])
    if (!missing.length) return
    ;(async () => {
      for (const panel of missing) {
        if (cancelled) return
        const p: Project = { ...panel.project }
        try {
          if (p.tableType === 'xy') {
            const data = await api.analyze(buildRequest(p))
            if (!cancelled) setCache((c) => ({ ...c, [panel.id]: { kind: 'xy', data } }))
          } else {
            const data = await api.analyzeGroups(buildGroupsRequest(p))
            if (!cancelled) setCache((c) => ({ ...c, [panel.id]: { kind: 'groups', data } }))
          }
        } catch (e) {
          if (!cancelled) setCache((c) => ({ ...c, [panel.id]: { kind: 'err', msg: (e as Error).message } }))
        }
      }
    })()
    return () => { cancelled = true }
  }, [layout.panels, cache])

  const setField = <K extends keyof LayoutState>(k: K, v: LayoutState[K]) => onChange({ ...layout, [k]: v })

  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir
    if (j < 0 || j >= layout.panels.length) return
    const panels = [...layout.panels]
    ;[panels[idx], panels[j]] = [panels[j], panels[idx]]
    onChange({ ...layout, panels })
  }

  const remove = (id: string) => onChange({ ...layout, panels: layout.panels.filter((p) => p.id !== id) })

  const duplicate = (panel: LayoutPanel) => {
    const copy: LayoutPanel = {
      id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      project: JSON.parse(JSON.stringify(panel.project)),
    }
    const idx = layout.panels.findIndex((p) => p.id === panel.id)
    const panels = [...layout.panels]
    panels.splice(idx + 1, 0, copy)
    onChange({ ...layout, panels })
  }

  const buildLayoutExportPayload = (format: ExportFormat) => {
    const panels = layout.panels.map((panel, idx) => {
      const c = cache[panel.id]
      const seriesNames = c && c.kind !== 'err'
        ? c.data.series.map((s) => s.name)
        : panel.project.groups
      const exp = panelToExport(panel, seriesNames)
      if (panel.label) exp.label = panel.label
      else exp.label = panelLetter(idx, layout.labelStyle) || ''
      return exp
    })
    return {
      panels,
      layout: {
        cols: layout.cols,
        panel_width: layout.panelWidth,
        panel_height: layout.panelHeight,
        label_style: layout.labelStyle,
        title: layout.title,
        dpi: 300,
      },
      format,
    }
  }

  const exportFigure = async (format: ExportFormat) => {
    if (!layout.panels.length) return
    setExporting(true)
    try {
      const blob = await api.exportLayout(buildLayoutExportPayload(format))
      const base = (layout.title || 'figure').replace(/[^a-z0-9_-]+/gi, '_')
      onExportDownload(blob, `${base}.${format}`)
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  const copyFigure = async () => {
    if (!layout.panels.length) return
    setExporting(true)
    try {
      const svgBlob = await api.exportLayout(buildLayoutExportPayload('svg'))
      await copySvgToClipboard(await svgBlob.text(), undefined, undefined, 300)
      setCopiedFlash(true)
      setTimeout(() => setCopiedFlash(false), 1600)
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = {
      copy: copyFigure,
      exportFormat: exportFigure,
      canExport: layout.panels.length > 0 && !exporting,
    }
    return () => { actionsRef.current = null }
  })

  return (
    <div className="app-layout">
      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sb-section">
            <div className="sec-title">{t('layoutSettingsSec')}</div>
            <div className="sb-field">
              <label>{t('figureTitle')}</label>
              <input
                value={layout.title}
                placeholder="Figure 1"
                onChange={(e) => setField('title', e.target.value)}
              />
            </div>
            <div className="sb-row-2">
              <div className="sb-field">
                <label>{t('columns')}</label>
                <select value={layout.cols} onChange={(e) => setField('cols', +e.target.value)}>
                  {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} col{n > 1 ? 's' : ''}</option>)}
                </select>
              </div>
              <div className="sb-field">
                <label>{t('labels')}</label>
                <select value={layout.labelStyle} onChange={(e) => setField('labelStyle', e.target.value as LayoutState['labelStyle'])}>
                  <option value="ABC">A, B, C…</option>
                  <option value="abc">a, b, c…</option>
                  <option value="none">None</option>
                </select>
              </div>
            </div>
            <div className="sb-row-2">
              <div className="sb-field">
                <label>{lang === 'kr' ? '패널 너비 (in)' : 'Width (in)'}</label>
                <input
                  type="number" min={2.5} max={10} step={0.5} value={layout.panelWidth}
                  onChange={(e) => setField('panelWidth', Math.max(2.5, +e.target.value || 4.5))}
                />
              </div>
              <div className="sb-field">
                <label>{lang === 'kr' ? '패널 높이 (in)' : 'Height (in)'}</label>
                <input
                  type="number" min={2.5} max={10} step={0.5} value={layout.panelHeight}
                  onChange={(e) => setField('panelHeight', Math.max(2.5, +e.target.value || 3.6))}
                />
              </div>
            </div>
            <div className="sb-btn-stack">
              <button type="button" className="btn btn-primary" onClick={onAddCurrent}>{t('addToLayout')}</button>
              <button
                type="button"
                className="btn"
                onClick={() => onChange({ ...layout, cols: 2, title: layout.title || 'Figure 1', panels: sampleLayoutPanels() })}
              >
                {t('loadSampleLayout')}
              </button>
              {layout.panels.length > 0 && (
                <button type="button" className="btn btn-danger-soft" onClick={() => onChange({ ...layout, panels: [] })}>
                  {t('clearAll')}
                </button>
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
        <div className="card">
          <div className="card-head">
            <div className="card-title">
              {layout.title || (lang === 'kr' ? '멀티 그래프 레이아웃' : 'Multi-Graph Figure Layout')}
              {layout.panels.length > 0 && <span className="badge">{layout.panels.length} panels</span>}
            </div>
            <div className="card-head-actions">
              <button
                type="button"
                className="btn btn-sm"
                disabled={!layout.panels.length || exporting}
                onClick={copyFigure}
                title={t('copyTransparentTip')}
              >
                {copiedFlash ? t('copied') : t('copyGraph')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!layout.panels.length || exporting}
                onClick={() => exportFigure('png')}
              >
                {exporting ? '…' : 'PNG'}
              </button>
              <button type="button" className="btn btn-sm" disabled={!layout.panels.length || exporting} onClick={() => exportFigure('svg')}>SVG</button>
              <button type="button" className="btn btn-sm" disabled={!layout.panels.length || exporting} onClick={() => exportFigure('pdf')}>PDF</button>
            </div>
          </div>

          <div className="card-body">
            {layout.panels.length === 0 ? (
              <div className="layout-empty">
                <h3>Multi-Graph Figure Layout</h3>
                <p>
                  {lang === 'kr'
                    ? '여러 XY 곡선, 결합 곡선, ANOVA 막대그래프 및 Box/Violin 플롯을 하나의 논문용 멀티 패널 Figure로 조합해 300 dpi PNG · SVG · PDF로 내보낼 수 있습니다.'
                    : 'Compose multiple XY curves, receptor binding fits, ANOVA bar charts, and Box/Violin plots into one publication-ready Figure (300 dpi PNG, editable SVG, or PDF).'}
                </p>
                <div className="layout-empty-btns">
                  <button className="btn btn-primary" onClick={onAddCurrent}>{t('addToLayout')}</button>
                  <button className="btn" onClick={() => onChange({ ...layout, cols: 2, title: 'Figure 1', panels: sampleLayoutPanels() })}>
                    {t('loadSampleLayout')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="layout-canvas">
                {layout.title && <h2 className="layout-suptitle">{layout.title}</h2>}
                <div className="layout-grid" style={{ gridTemplateColumns: `repeat(${Math.min(layout.cols, layout.panels.length)}, minmax(0, 1fr))` }}>
                  {layout.panels.map((panel, idx) => {
                    const p: Project = { ...panel.project }
                    const c = cache[panel.id]
                    const letter = panel.label ?? panelLetter(idx, layout.labelStyle)
                    const seriesNames = c && c.kind !== 'err' ? c.data.series.map((s) => s.name) : p.groups
                    const style = alignStyle(p, seriesNames)
                    return (
                      <div key={panel.id} className="layout-card">
                        <div className="layout-card-head">
                          <span className="panel-letter">{letter || `#${idx + 1}`}</span>
                          <span className="panel-title">{p.title || (p.tableType === 'xy' ? p.model : p.tableType)}</span>
                          <div className="panel-tools">
                            <button title="Move left" disabled={idx === 0} onClick={() => move(idx, -1)}>←</button>
                            <button title="Move right" disabled={idx === layout.panels.length - 1} onClick={() => move(idx, 1)}>→</button>
                            <button title="Load into editor" onClick={() => onEditPanel(panel)}>Edit</button>
                            <button title="Duplicate panel" onClick={() => duplicate(panel)}>Dup</button>
                            <button title="Remove panel" onClick={() => remove(panel.id)}>×</button>
                          </div>
                        </div>
                        <div className="layout-card-body">
                          {!c ? (
                            <div className="empty">Rendering panel…</div>
                          ) : c.kind === 'err' ? (
                            <div className="error">{c.msg}</div>
                          ) : c.kind === 'xy' ? (
                            <GraphView result={c.data} band={p.band} title={p.title} xLabel={p.xLabel} yLabel={p.yLabel} style={style} />
                          ) : (
                            <BarGraph result={c.data} title={p.title} xLabel={p.xLabel} yLabel={p.yLabel}
                              style={style} showPoints={p.showPoints} xRotation={p.xRotation} />
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
