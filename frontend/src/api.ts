// Typed client for the analysis engine. In desktop mode the HTTP calls go to
// the bundled local sidecar, so nothing here needs to change.
import { pyodideEngine } from './pyodideEngine'
import { tsEngine } from './engine/tsEngine'

const BASE = import.meta.env.VITE_API_BASE ?? ''

export type Num = number | null

export interface ModelInfo {
  id: string
  name: string
  equation: string
  params: string[]
  note: string
  category?: string
}

export interface ParamEstimate {
  name: string
  value: Num
  se: Num
  ci_low: Num
  ci_high: Num
}

export interface FitResult {
  model_id: string
  equation: string
  params: ParamEstimate[]
  derived: Record<string, Num>
  r_squared: Num
  sse: Num
  sy_x: Num
  n: number
  dof: number
  conf_level: number
  curve_x: Num[]
  curve_y: Num[]
  conf_low: Num[]
  conf_high: Num[]
  pred_low: Num[]
  pred_high: Num[]
  resid_x: number[]
  resid_y: number[]
  warnings: string[]
}

export interface SeriesResult {
  name: string
  x: Num[]
  mean: Num[]
  err: Num[]
  n: Num[]
  points: { x: number[]; y: number[] }
  fit: FitResult | null
  fit_error: string | null
  fit_alt?: FitResult | null
  fit_alt_error?: string
  comparison?: ModelComparison
}

/** Extra sum-of-squares F test + AICc (see molply_graph_core/compare.py). */
export interface ComparisonCommon {
  n: number
  f: Num
  dfn: number | null
  dfd: number | null
  p: Num
  f_preferred: string | null
  aicc_a: Num
  aicc_b: Num
  delta: Num
  prob_a: Num
  prob_b: Num
  preferred: string | null
}
export interface ModelComparison extends ComparisonCommon {
  kind: 'models'
  a: string
  b: string
  k_a: number
  k_b: number
  sse_a: Num
  sse_b: Num
  df_a: number
  df_b: number
  f_note: string | null
}
export interface ParamComparison extends ComparisonCommon {
  kind: 'param'
  param: string
  data_sets: number
  k_shared: number
  k_separate: number
  sse_shared: Num
  df_shared: number
  sse_separate: Num
  df_separate: number
  shared_value: Num
  shared_se: Num
  shared_ci_low: Num
  shared_ci_high: Num
}
export interface SharedComparison extends ComparisonCommon {
  kind: 'shared'
  k_shared: number
  k_separate: number
  data_sets: number
  sse_shared: Num
  df_shared: number
  sse_separate: Num
  df_separate: number
}

export interface AnalysisResult {
  model: string
  x_transform: string
  error: string
  series: SeriesResult[]
  compare_names?: [string, string]
  shared_fit?: FitResult
  comparison?: SharedComparison | ParamComparison
  comparison_error?: string
  global_curves?: { name: string; curve_x: number[]; curve_y: number[] }[]
}

export type CompareMode = 'none' | 'models' | 'shared' | 'param'

export type XTransform = 'none' | 'log10'
export type ErrorKind = 'sem' | 'sd' | 'none'
export type Band = 'none' | 'confidence' | 'prediction'
export type ExportFormat = 'png' | 'svg' | 'pdf'

/** Raw replicates (Y = rows x replicates) or summary data (mean + sd|sem + n). */
export type SeriesData =
  | { name: string; Y: Num[][] }
  | { name: string; mean: Num[]; sd?: Num[]; sem?: Num[]; n: Num[] }

export interface AnalyzeRequest {
  x: Num[]
  series: SeriesData[]
  model: string
  x_transform: XTransform
  x_scale: 'linear' | 'log'
  error: ErrorKind
  custom_equation?: string
  custom_initial?: Record<string, number | null>
  compare?: CompareMode
  compare_model?: string
  compare_param?: string
}

export interface Style {
  title?: string
  x_label?: string
  y_label?: string
  band: Band
  dpi: number
  x_scale?: 'linear' | 'log'
  y_scale?: 'linear' | 'log'
  x_min?: number | null
  x_max?: number | null
  y_min?: number | null
  y_max?: number | null
  points?: 'mean' | 'individual'
  marker_size?: number
  line_width?: number
  legend?: boolean | null
  x_rotation?: number
  plot_width?: number
  plot_height?: number
  font_size?: number
  series?: { color?: string; marker?: string }[]
}

export interface Grid {
  columns: string[]
  rows: Num[][]
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* keep status text */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

export const httpEngine = {
  models: () => fetch(`${BASE}/api/models`).then((r) => json<ModelInfo[]>(r)),

  upload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return fetch(`${BASE}/api/upload`, { method: 'POST', body: fd }).then((r) => json<Grid>(r))
  },

  analyze: (req: AnalyzeRequest, signal?: AbortSignal) =>
    fetch(`${BASE}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    }).then((r) => json<AnalysisResult>(r)),

  export: async (req: AnalyzeRequest, style: Style, format: ExportFormat): Promise<Blob> => {
    const res = await fetch(`${BASE}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...req, style, format }),
    })
    if (!res.ok) await json(res)
    return res.blob()
  },

  analyzeGroups: (req: GroupsRequest, signal?: AbortSignal) =>
    fetch(`${BASE}/api/analyze_groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    }).then((r) => json<GroupResult>(r)),

  exportGroups: async (req: GroupsRequest, style: Style, format: ExportFormat): Promise<Blob> => {
    const res = await fetch(`${BASE}/api/export_groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...req, style, format }),
    })
    if (!res.ok) await json(res)
    return res.blob()
  },

  exportLayout: async (req: ExportLayoutRequest): Promise<Blob> => {
    const res = await fetch(`${BASE}/api/export_layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
    if (!res.ok) await json(res)
    return res.blob()
  },
}

export interface LayoutPanelExport {
  kind: 'xy' | 'groups'
  request: AnalyzeRequest | GroupsRequest
  style: Style
  label?: string | null
}

export interface LayoutConfig {
  cols: number
  panel_width: number
  panel_height: number
  label_style: 'ABC' | 'abc' | 'none'
  title: string
  dpi: number
}

export interface ExportLayoutRequest {
  panels: LayoutPanelExport[]
  layout: LayoutConfig
  format: ExportFormat
}

// ------------------------------------------------------------ Column / Grouped tables
export interface CellData {
  values?: number[]
  mean?: Num
  sd?: Num
  sem?: Num
  n?: Num
}

export interface GroupsRequest {
  table_type: 'column' | 'grouped'
  groups?: (CellData & { name: string })[]
  rows?: string[]
  datasets?: { name: string; cells: CellData[] }[]
  test: string
  posthoc: string
  error: 'sem' | 'sd' | 'ci95' | 'none'
  plot: PlotKind
  whiskers?: 'minmax' | 'tukey'
  show_ns: boolean
}

export type PlotKind = 'bar' | 'dot' | 'box' | 'violin'

/** Box / violin geometry computed by the core (null = empty cell). */
export interface ShapeStats {
  x: number
  half: number
  q1: number
  median: number
  q3: number
  lo: number
  hi: number
  outliers: number[]
  violin?: { y: number[]; w: number[] }
}

export interface Comparison {
  i: number
  j: number
  a: string
  b: string
  row: number | null
  row_label?: string
  diff: Num
  ci_low: Num
  ci_high: Num
  p: Num
  p_text: string
  stars: string
  significant: boolean
}

export interface GroupResult {
  table_type: 'column' | 'grouped'
  plot: PlotKind
  plot_error?: string | null
  error: string
  bar_width: number
  series: { name: string; x: number[]; mean: Num[]; err: Num[]; n: Num[]; points: { x: number[]; y: number[] }; shapes?: (ShapeStats | null)[] }[]
  ticks: { x: number[]; labels: string[] }
  descriptives: { name: string; n: Num; mean: Num; sd: Num; sem: Num; median: Num; min: Num; max: Num }[]
  test: { name: string; rows: [string, string][]; comparisons: Comparison[]; posthoc?: string; error?: string } | null
  brackets: { x1: number; x2: number; y: number; tick: number; label: string }[]
  y_extent: number | null
}

// VITE_ENGINE=ts      -> Pure TypeScript instant engine (GitHub Pages default, zero Pyodide).
// VITE_ENGINE=pyodide -> Python core runs in browser via Pyodide.
// Otherwise           -> FastAPI server (local dev, or desktop sidecar).
export const ENGINE: 'ts' | 'http' | 'pyodide' =
  import.meta.env.VITE_ENGINE === 'ts' ? 'ts'
    : import.meta.env.VITE_ENGINE === 'pyodide' ? 'pyodide'
      : 'http'
export const api = ENGINE === 'ts' ? tsEngine : ENGINE === 'pyodide' ? pyodideEngine : httpEngine
