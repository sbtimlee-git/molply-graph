// Project state: the single JSON document that is saved/loaded (web: download,
// desktop: local file). Keep it plain data so the format stays portable.
import type { AnalyzeRequest, Band, CellData, CompareMode, ErrorKind, GroupsRequest, LayoutPanelExport, Num, PlotKind, Style, XTransform } from './api'

/** Prism-style XY table formats. */
export type TableFormat = 'replicates' | 'mean_sd_n' | 'mean_sem_n'

export const FORMAT_LABELS: Record<TableFormat, string> = {
  replicates: 'Replicate values (Y1, Y2, …)',
  mean_sd_n: 'Mean, SD, N',
  mean_sem_n: 'Mean, SEM, N',
}

// ------------------------------------------------------------ graph style
export type MarkerId = 'circle' | 'square' | 'triangle-up' | 'triangle-down' | 'diamond' | 'cross' | 'x'
export const MARKERS: MarkerId[] = ['circle', 'square', 'triangle-up', 'triangle-down', 'diamond', 'cross', 'x']
// Prism's default series styling; shared by preview and export.
export const PALETTE = ['#000000', '#E41A1C', '#1F4FE0', '#1A9850', '#984EA3', '#FF7F00', '#A65628']

export interface SeriesStyle {
  color?: string
  marker?: MarkerId
}

export interface GraphStyle {
  xScale: 'linear' | 'log'
  yScale: 'linear' | 'log'
  xMin: string
  xMax: string
  yMin: string
  yMax: string
  points: 'mean' | 'individual'
  markerSize: number
  lineWidth: number
  legend: 'auto' | 'show' | 'hide'
  showResiduals: boolean
  plotWidth: number  // 0 = auto fit container, otherwise explicit px (320..960)
  plotHeight: number // px (260..760)
  fontSize: number   // base tick/legend font px (8..24); axis title = +2, title = +4
  series: SeriesStyle[] // by data set index
}

export const defaultStyle = (): GraphStyle => ({
  xScale: 'linear',
  yScale: 'linear',
  xMin: '',
  xMax: '',
  yMin: '',
  yMax: '',
  points: 'mean',
  markerSize: 7,
  lineWidth: 2,
  legend: 'auto',
  showResiduals: false,
  plotWidth: 0,
  plotHeight: 420,
  fontSize: 13,
  series: [],
})

export const seriesColor = (st: GraphStyle, i: number) => st.series[i]?.color || PALETTE[i % PALETTE.length]
export const seriesMarker = (st: GraphStyle, i: number): MarkerId => st.series[i]?.marker || MARKERS[i % MARKERS.length]

/** Fill in fields added after a project file was saved. */
export function withDefaults(p: Project): Project {
  return { ...GROUP_SETTINGS, ...p, style: { ...defaultStyle(), ...(p.style ?? {}) } }
}

/** Prism table types: XY (curve fitting), Column (groups), Grouped (rows × data sets). */
export type TableType = 'xy' | 'column' | 'grouped'
export const TABLE_LABELS: Record<TableType, string> = { xy: 'XY', column: 'Column', grouped: 'Grouped' }
export type GroupError = 'sem' | 'sd' | 'ci95' | 'none'

export const COLUMN_TESTS: [string, string][] = [
  ['none', 'No test'],
  ['t_unpaired', 'Unpaired t test'],
  ['t_welch', "Welch's t test"],
  ['t_paired', 'Paired t test'],
  ['mann_whitney', 'Mann-Whitney test'],
  ['anova1', 'One-way ANOVA'],
  ['kruskal', 'Kruskal-Wallis test'],
]
export const GROUPED_TESTS: [string, string][] = [
  ['none', 'No test'],
  ['anova2', 'Two-way ANOVA'],
]

const GROUP_SETTINGS = {
  tableType: 'xy' as TableType,
  test: 'none',
  posthoc: 'tukey',
  groupError: 'sem' as GroupError,
  plotKind: 'bar' as PlotKind,
  whiskers: 'minmax' as 'minmax' | 'tukey',
  showPoints: true,
  showNs: false,
  xRotation: 0,
  // v0.4: user-defined equation + model comparison (XY)
  customEq: 'Y = Span*exp(-K*X) + Plateau',
  customInit: {} as Record<string, string>,
  compare: 'none' as CompareMode,
  compareModel: 'none',
  compareParam: '',
}

const EQ_FUNCS = new Set(['exp', 'ln', 'log', 'log10', 'log2', 'sqrt', 'abs', 'sin', 'cos', 'tan', 'arctan', 'atan',
  'tanh', 'sinh', 'cosh', 'erf', 'pi', 'e', 'X', 'x', 'Y', 'y'])

/** Parameter names of a user-defined equation, in order of appearance (UI only; the core re-validates). */
export function equationParams(eq: string): string[] {
  const body = eq.replace(/^\s*[Yy]\s*=/, '')
  const out: string[] = []
  for (const m of body.matchAll(/[A-Za-z][A-Za-z0-9_]*/g)) {
    if (!EQ_FUNCS.has(m[0]) && !out.includes(m[0])) out.push(m[0])
  }
  return out
}

export type EditorBlankMode = 'none' | 'row' | 'mean'
export type EditorDataMode = 'raw' | 'blank_sub' | 'pct'
export type EditorPctScope = 'col' | 'group'

export interface Project {
  version: 2
  tableType: TableType
  test: string
  posthoc: string
  groupError: GroupError
  plotKind: PlotKind
  whiskers: 'minmax' | 'tukey'
  showPoints: boolean
  showNs: boolean
  xRotation: number
  customEq: string
  customInit: Record<string, string>
  compare: CompareMode
  compareModel: string
  compareParam: string
  format: TableFormat
  xTitle: string
  groups: string[] // data set names (one header block each)
  replicates: number // sub-columns per data set when format === 'replicates'
  rows: string[][] // [x, set0 sub0, set0 sub1, …, set1 sub0, …] raw cell text
  blanks?: string[] // optional per-row blank values (shown as rightmost column)
  blankMode?: EditorBlankMode
  editorDataMode?: EditorDataMode
  pctRefRow?: 'auto' | number // 0-indexed row used as 100% baseline in 'pct' mode ('auto' picks higher of top/bottom)
  pctNormScope?: EditorPctScope // 'col' = each column's ref cell is 100%, 'group' = data set mean is 100%
  excluded: string[] // "row:col" keys (col = index into a row array)
  model: string
  xTransform: XTransform
  error: ErrorKind
  band: Band
  title: string
  xLabel: string
  yLabel: string
  style: GraphStyle
  layout?: LayoutState
}

export interface LayoutPanel {
  id: string
  label?: string
  project: Omit<Project, 'layout'>
}

export interface LayoutState {
  cols: number
  panelWidth: number
  panelHeight: number
  labelStyle: 'ABC' | 'abc' | 'none'
  title: string
  panels: LayoutPanel[]
}

export function defaultLayout(): LayoutState {
  return { cols: 2, panelWidth: 4.5, panelHeight: 3.6, labelStyle: 'ABC', title: '', panels: [] }
}

export interface TableShape {
  tableType: TableType
  format: TableFormat
  groups: number
  replicates: number
  rows: number
}

/**
 * Column tables reuse the XY grid layout: each group is one header block.
 * Raw values -> 1 sub-column with replicates down the rows; Mean/SD/N -> a
 * single row with 3 sub-columns. Column 0 (X) is unused for Column tables and
 * holds row labels for Grouped tables.
 */
export function normalizeShape(s: TableShape): TableShape {
  if (s.tableType !== 'column') return s
  return s.format === 'replicates' ? { ...s, replicates: 1 } : { ...s, rows: 1 }
}

export const subcolCount = (p: Pick<Project, 'format' | 'replicates'>) =>
  p.format === 'replicates' ? p.replicates : 3

export function subcolLabels(p: Pick<Project, 'format' | 'replicates'>): string[] {
  if (p.format === 'mean_sd_n') return ['Mean', 'SD', 'N']
  if (p.format === 'mean_sem_n') return ['Mean', 'SEM', 'N']
  return Array.from({ length: p.replicates }, (_, i) => `Y${i + 1}`)
}

export const colIndex = (p: Project, g: number, s: number) => 1 + g * subcolCount(p) + s

export const defaultGroupName = (i: number) =>
  `Data set ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`

export function parseCell(s: string): Num {
  const t = s.trim().replace(/,/g, '')
  if (t === '') return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

/** Pick the higher of top vs bottom non-empty row for automatic 100% normalization. */
function autoPickRefRow(subNum: (number | null)[][]): number {
  const rowMean = (r: number): number | null => {
    const vals = (subNum[r] ?? []).filter((v): v is number => v !== null && Number.isFinite(v))
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null
  }
  let firstR = -1
  let lastR = -1
  for (let r = 0; r < subNum.length; r++) {
    if (rowMean(r) !== null) {
      if (firstR < 0) firstR = r
      lastR = r
    }
  }
  if (firstR < 0) return 0
  if (firstR === lastR) return firstR
  const mFirst = rowMean(firstR) ?? -Infinity
  const mLast = rowMean(lastR) ?? -Infinity
  return mLast > mFirst ? lastR : firstR
}

/** Return both the auto-detected 100% reference row and the currently active reference row. */
export function resolveEditorPctRefRow(p: Project): { autoRow: number; activeRow: number } {
  const R = p.rows.length
  const k = subcolCount(p)
  const ex = new Set(p.excluded)
  const bMode = p.blankMode ?? 'none'
  const bVals = Array.from({ length: R }, (_, r) => parseCell(p.blanks?.[r] ?? ''))
  const validB = bVals.filter((v): v is number => v !== null)
  const meanB = validB.length ? validB.reduce((a, b) => a + b, 0) / validB.length : 0
  const isYValueCol = (c: number) => (c === 0 ? false : p.format === 'replicates' ? true : (c - 1) % k === 0)
  const subNum: (number | null)[][] = p.rows.map((row, r) => {
    const b = bMode === 'row' ? (bVals[r] ?? meanB) : bMode === 'mean' ? meanB : 0
    return row.map((cell, c) => {
      if (!isYValueCol(c) || ex.has(`${r}:${c}`)) return null
      const v = parseCell(cell)
      return v === null ? null : v - b
    })
  })
  const autoRow = autoPickRefRow(subNum)
  const activeRow =
    typeof p.pctRefRow === 'number' && p.pctRefRow >= 0 && p.pctRefRow < R
      ? p.pctRefRow
      : autoRow
  return { autoRow, activeRow }
}

/**
 * Compute derived Editor rows for 'blank_sub' (Raw - Blank) or 'pct' (% normalized to control row = 100%).
 * Keeps raw cells & blank values completely non-destructive.
 * Excluded cells are ignored in baseline/mean calculations (never treated as 0).
 */
export function computeEditorDerivedRows(p: Project, mode: EditorDataMode): string[][] {
  if (mode === 'raw') return p.rows
  const R = p.rows.length
  const k = subcolCount(p)
  const ex = new Set(p.excluded)
  const bMode = p.blankMode ?? 'none'
  const bVals = Array.from({ length: R }, (_, r) => parseCell(p.blanks?.[r] ?? ''))
  const validB = bVals.filter((v): v is number => v !== null)
  const meanB = validB.length ? validB.reduce((a, b) => a + b, 0) / validB.length : 0

  const isYValueCol = (c: number) => {
    if (c === 0) return false
    if (p.format === 'replicates') return true
    return (c - 1) % k === 0 // only Mean column in Mean/SD/N or Mean/SEM/N
  }

  // Raw subtracted values (kept for display of excluded cells with strikethrough)
  const subNumAll: (number | null)[][] = p.rows.map((row, r) => {
    const b = bMode === 'row' ? (bVals[r] ?? meanB) : bMode === 'mean' ? meanB : 0
    return row.map((cell, c) => {
      if (!isYValueCol(c)) return null
      const v = parseCell(cell)
      return v === null ? null : v - b
    })
  })

  // Active (non-excluded) subtracted values used for baseline/average calculations
  const subNumActive: (number | null)[][] = subNumAll.map((row, r) =>
    row.map((v, c) => (ex.has(`${r}:${c}`) ? null : v)),
  )

  if (mode === 'blank_sub') {
    return p.rows.map((row, r) =>
      row.map((cell, c) => {
        if (!isYValueCol(c)) return cell
        const v = subNumAll[r][c]
        return v === null ? '' : Number(v.toPrecision(6)).toString()
      }),
    )
  }

  // mode === 'pct': normalize each data set to chosen ref row (auto = higher of top/bottom row) = 100%
  const autoRow = autoPickRefRow(subNumActive)
  const ctrlR =
    typeof p.pctRefRow === 'number' && p.pctRefRow >= 0 && p.pctRefRow < R
      ? p.pctRefRow
      : autoRow
  const allCtrl = (subNumActive[ctrlR] ?? []).filter((v): v is number => v !== null && v !== 0)
  const globalCtrl = allCtrl.length ? allCtrl.reduce((a, b) => a + b, 0) / allCtrl.length : null

  const groupCtrl: (number | null)[] = p.groups.map((_, g) => {
    const vals: number[] = []
    for (let s = 0; s < k; s++) {
      const c = 1 + g * k + s
      if (!isYValueCol(c)) continue
      const v = subNumActive[ctrlR]?.[c]
      if (v !== null && v !== undefined && v !== 0) vals.push(v)
    }
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : globalCtrl
  })

  const scope: EditorPctScope = p.pctNormScope ?? 'col'

  return p.rows.map((row, r) =>
    row.map((cell, c) => {
      if (!isYValueCol(c)) return cell
      const v = subNumAll[r][c]
      if (v === null) return ''
      const g = Math.floor((c - 1) / k)
      const colBase = subNumActive[ctrlR]?.[c]
      const base = scope === 'col' && colBase !== null && colBase !== undefined && colBase !== 0
        ? colBase
        : groupCtrl[g]
      if (base === null || base === undefined || base === 0) return ''
      return Number(((v / base) * 100).toFixed(2)).toString()
    }),
  )
}

/** Return a Project whose rows reflect the active Editor data mode (raw / blank_sub / pct). */
export function effectiveEditorProject(p: Project): Project {
  const mode = p.editorDataMode ?? 'raw'
  if (mode === 'raw') return p
  return { ...p, rows: computeEditorDerivedRows(p, mode) }
}

/**
 * Build a table of the requested shape. Existing names and values are kept
 * wherever they still fit (so this is used for both "new" and "resize").
 */
export function reshape(prev: Project, shape0: TableShape): Project {
  const shape = normalizeShape(shape0)
  const typeChanged = prev.tableType !== shape.tableType
  const next: Project = {
    ...prev,
    tableType: shape.tableType,
    ...(typeChanged ? { test: 'none', posthoc: shape.tableType === 'grouped' ? 'sidak' : 'tukey' } : {}),
    format: shape.format,
    replicates: Math.max(1, shape.replicates),
    groups: Array.from({ length: shape.groups }, (_, g) => prev.groups[g] ?? defaultGroupName(g)),
    excluded: [],
    rows: [],
  }
  const sameFormat = prev.format === shape.format
  const oldK = subcolCount(prev)
  const newK = subcolCount(next)
  next.rows = Array.from({ length: Math.max(1, shape.rows) }, (_, r) => {
    const old = prev.rows[r]
    const row = Array(1 + shape.groups * newK).fill('')
    if (!old) return row
    row[0] = old[0] ?? ''
    if (sameFormat) {
      for (let g = 0; g < Math.min(shape.groups, prev.groups.length); g++)
        for (let s = 0; s < Math.min(oldK, newK); s++) row[1 + g * newK + s] = old[1 + g * oldK + s] ?? ''
    }
    return row
  })
  if (sameFormat) {
    next.excluded = prev.excluded.filter((key) => {
      const [r, c] = key.split(':').map(Number)
      const g = Math.floor((c - 1) / oldK)
      const s = (c - 1) % oldK
      return r < shape.rows && g < shape.groups && s < newK && oldK === newK
    })
  }
  return next
}

export function buildRequest(p: Project): AnalyzeRequest {
  const ex = new Set(p.excluded)
  const cell = (r: number, c: number): Num => (ex.has(`${r}:${c}`) ? null : parseCell(p.rows[r][c] ?? ''))
  const k = subcolCount(p)
  const series: AnalyzeRequest['series'] = []
  p.groups.forEach((name0, g) => {
    const name = name0.trim() || defaultGroupName(g)
    const col = (s: number) => p.rows.map((_, r) => cell(r, 1 + g * k + s))
    if (p.format === 'replicates') {
      const Y = p.rows.map((_, r) => Array.from({ length: k }, (_, s) => cell(r, 1 + g * k + s)))
      if (Y.some((row) => row.some((v) => v !== null))) series.push({ name, Y })
    } else {
      const mean = col(0)
      if (!mean.some((v) => v !== null)) return
      const spread = col(1)
      series.push({
        name,
        mean,
        ...(p.format === 'mean_sd_n' ? { sd: spread } : { sem: spread }),
        n: col(2),
      })
    }
  })
  return {
    x: p.rows.map((r) => parseCell(r[0] ?? '')),
    series,
    model: p.model,
    x_transform: p.xTransform,
    x_scale: p.style.xScale,
    error: p.error,
    ...(p.model === 'custom' || (p.compare === 'models' && p.compareModel === 'custom')
      ? {
        custom_equation: p.customEq,
        custom_initial: Object.fromEntries(equationParams(p.customEq).map((k) => [k, parseCell(p.customInit[k] ?? '')])),
      }
      : {}),
    ...(p.model !== 'none' && p.compare !== 'none'
      ? {
        compare: p.compare,
        compare_model: p.compare === 'models' ? p.compareModel : 'none',
        ...(p.compare === 'param' ? { compare_param: p.compareParam } : {}),
      }
      : {}),
  }
}

/** Body for /api/analyze_groups (Column & Grouped tables). Empty groups/data sets are skipped. */
export function buildGroupsRequest(p: Project): GroupsRequest {
  const ex = new Set(p.excluded)
  const cell = (r: number, c: number): Num => (ex.has(`${r}:${c}`) ? null : parseCell(p.rows[r]?.[c] ?? ''))
  const k = subcolCount(p)
  const name = (g: number) => p.groups[g].trim() || defaultGroupName(g)
  const nums = (vs: Num[]) => vs.filter((v): v is number => v !== null)
  const summary = (r: number, c: number): CellData => ({
    mean: cell(r, c),
    ...(p.format === 'mean_sd_n' ? { sd: cell(r, c + 1) } : { sem: cell(r, c + 1) }),
    n: cell(r, c + 2),
  })
  const base = {
    test: p.test,
    posthoc: p.posthoc,
    error: p.groupError,
    plot: p.plotKind,
    whiskers: p.whiskers,
    show_ns: p.showNs,
  }
  if (p.tableType === 'column') {
    const groups: NonNullable<GroupsRequest['groups']> = []
    p.groups.forEach((_, g) => {
      const c = 1 + g * k
      if (p.format === 'replicates') {
        const values = nums(p.rows.map((_, r) => cell(r, c)))
        if (values.length) groups.push({ name: name(g), values })
      } else if (cell(0, c) !== null) {
        groups.push({ name: name(g), ...summary(0, c) })
      }
    })
    return { table_type: 'column', groups, ...base }
  }
  const datasets: NonNullable<GroupsRequest['datasets']> = []
  p.groups.forEach((_, g) => {
    const c = 1 + g * k
    const cells = p.rows.map((_, r): CellData =>
      p.format === 'replicates' ? { values: nums(Array.from({ length: k }, (_, s) => cell(r, c + s))) } : summary(r, c))
    const filled = cells.some((x) => (x.values ? x.values.length > 0 : x.mean !== null && x.mean !== undefined))
    if (filled) datasets.push({ name: name(g), cells })
  })
  return {
    table_type: 'grouped',
    rows: p.rows.map((r, i) => (r[0] ?? '').trim() || `Row ${i + 1}`),
    datasets,
    ...base,
  }
}

const BASE_SETTINGS = {
  version: 2 as const,
  ...GROUP_SETTINGS,
  excluded: [] as string[],
  model: 'linear',
  xTransform: 'none' as XTransform,
  error: 'sem' as ErrorKind,
  band: 'none' as Band,
  title: '',
  xLabel: 'X',
  yLabel: 'Y',
  style: defaultStyle(),
}

export function blankProject(shape: TableShape): Project {
  const empty: Project = {
    ...BASE_SETTINGS,
    format: shape.format,
    xTitle: shape.tableType === 'grouped' ? 'Row' : 'X',
    xLabel: shape.tableType === 'xy' ? 'X' : '',
    groups: [],
    replicates: shape.replicates,
    rows: [],
  }
  return reshape(empty, shape)
}

/** Seeded pseudo-normal noise so samples are reproducible. */
function noise(seed0: number) {
  let seed = seed0
  const u = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u())
}

/** Column demo: control vs three treatments, n = 6, one-way ANOVA + Tukey. */
export function sampleColumnProject(): Project {
  const rnd = noise(11)
  const groups = ['Control', 'Drug A', 'Drug B', 'Drug C']
  const means = [100, 128, 104, 151]
  const rows = Array.from({ length: 6 }, () => ['', ...means.map((m) => (m + rnd() * 12).toFixed(1))])
  return {
    ...BASE_SETTINGS,
    tableType: 'column',
    format: 'replicates',
    xTitle: '',
    groups,
    replicates: 1,
    rows,
    test: 'anova1',
    posthoc: 'tukey',
    title: 'Treatment effect',
    xLabel: '',
    yLabel: 'Activity (% of control)',
  }
}

/** Grouped demo: genotype × time, triplicates, two-way ANOVA + Šídák. */
export function sampleGroupedProject(): Project {
  const rnd = noise(5)
  const labels = ['Day 1', 'Day 7', 'Day 14']
  const wt = [10, 14, 17]
  const ko = [11, 22, 34]
  const rows = labels.map((l, i) => [
    l,
    ...[0, 1, 2].map(() => (wt[i] + rnd() * 2).toFixed(1)),
    ...[0, 1, 2].map(() => (ko[i] + rnd() * 2.5).toFixed(1)),
  ])
  return {
    ...BASE_SETTINGS,
    tableType: 'grouped',
    format: 'replicates',
    xTitle: 'Time',
    groups: ['WT', 'KO'],
    replicates: 3,
    rows,
    test: 'anova2',
    posthoc: 'sidak',
    title: 'Tumor volume',
    xLabel: '',
    yLabel: 'Volume (mm³)',
  }
}

/** Demo dataset: two agonists, log-spaced doses, triplicates (4PL-shaped). */
export function sampleProject(): Project {
  const doses = [1e-9, 3e-9, 1e-8, 3e-8, 1e-7, 3e-7, 1e-6, 3e-6, 1e-5]
  let seed = 7
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed / 2147483647) * 2 - 1
  }
  const fourPL = (x: number, b: number, t: number, ec: number, h: number) =>
    b + (t - b) / (1 + 10 ** ((ec - Math.log10(x)) * h))
  const rows = doses.map((d) => {
    const a = [0, 1, 2].map(() => (fourPL(d, 3, 98, -7.3, 1.1) + rand() * 5).toFixed(1))
    const b = [0, 1, 2].map(() => (fourPL(d, 6, 85, -6.4, 0.9) + rand() * 6).toFixed(1))
    return [String(d), ...a, ...b]
  })
  return {
    ...BASE_SETTINGS,
    format: 'replicates',
    xTitle: 'Dose (M)',
    groups: ['Agonist A', 'Agonist B'],
    replicates: 3,
    rows,
    model: '4pl',
    xTransform: 'log10',
    title: 'Dose–response',
    xLabel: 'log[Agonist] (M)',
    yLabel: 'Response (%)',
  }
}

// ------------------------------------------------------------ file import
const SUMMARY_SUFFIX = /[\s_.:-]*(mean|avg|average|sd|stdev|std|sem|se|n|count)$/i
const kindOf = (h: string): 'mean' | 'sd' | 'sem' | 'n' | null => {
  const m = h.trim().match(/(mean|avg|average|sd|stdev|std|sem|se|n|count)$/i)
  if (!m) return null
  const t = m[1].toLowerCase()
  if (['mean', 'avg', 'average'].includes(t)) return 'mean'
  if (['sd', 'stdev', 'std'].includes(t)) return 'sd'
  if (['sem', 'se'].includes(t)) return 'sem'
  return 'n'
}

/** "Drug A_1", "Drug A rep2", "Drug A.3" -> "Drug A" (replicate grouping). */
export function baseName(col: string): string {
  return col.replace(/[\s_.-]*(rep|r)?\s*\d+$/i, '').trim() || col
}

/**
 * Map an uploaded sheet (first column = X) onto a structured table.
 * Detects "<name> Mean / SD|SEM / N" triplets, otherwise groups replicate
 * columns by base name ("A_1, A_2, A_3" -> data set "A" with 3 replicates).
 */
export function projectFromGrid(columns: string[], data: Num[][]): Project {
  const ycols = columns.slice(1)
  const str = (v: Num | undefined) => (v === null || v === undefined ? '' : String(v))
  const settings = { ...BASE_SETTINGS, xTitle: columns[0] ?? 'X', xLabel: columns[0] ?? 'X' }

  const kinds = ycols.map(kindOf)
  const triplets = ycols.length > 0 && ycols.length % 3 === 0 &&
    Array.from({ length: ycols.length / 3 }).every((_, g) => {
      const [a, b, c] = kinds.slice(g * 3, g * 3 + 3)
      return a === 'mean' && (b === 'sd' || b === 'sem') && c === 'n'
    })
  if (triplets) {
    const format: TableFormat = kinds[1] === 'sem' ? 'mean_sem_n' : 'mean_sd_n'
    return {
      ...settings,
      format,
      replicates: 3,
      groups: Array.from({ length: ycols.length / 3 }, (_, g) =>
        ycols[g * 3].replace(SUMMARY_SUFFIX, '').trim() || defaultGroupName(g)),
      rows: data.map((r) => r.map(str)),
    }
  }

  // Replicates: consecutive columns sharing a base name form one data set.
  const sets: { name: string; cols: number[] }[] = []
  ycols.forEach((h, i) => {
    const name = baseName(h)
    const last = sets[sets.length - 1]
    if (last && last.name === name) last.cols.push(i + 1)
    else sets.push({ name, cols: [i + 1] })
  })
  const k = Math.max(1, ...sets.map((s) => s.cols.length))
  return {
    ...settings,
    format: 'replicates',
    replicates: k,
    groups: sets.map((s) => s.name),
    rows: data.map((r) => [
      str(r[0]),
      ...sets.flatMap((s) => Array.from({ length: k }, (_, j) => (j < s.cols.length ? str(r[s.cols[j]]) : ''))),
    ]),
  }
}

/** Same demo, entered as Mean / SD / N (Prism's summary-data table). */
export function sampleSummaryProject(): Project {
  const rep = sampleProject()
  const rows = rep.rows.map((r) => {
    const out = [r[0]]
    for (let g = 0; g < rep.groups.length; g++) {
      const v = r.slice(1 + g * 3, 4 + g * 3).map(Number)
      const m = v.reduce((a, b) => a + b, 0) / v.length
      const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1))
      out.push(m.toFixed(2), sd.toFixed(2), String(v.length))
    }
    return out
  })
  return { ...rep, format: 'mean_sd_n', rows, error: 'sd', title: 'Dose–response (Mean ± SD, N)' }
}

/**
 * Empty data sets are not sent for analysis, so result series may be a subset
 * of the table's data sets. Resolve each result series' color/marker by its
 * data set (stable even when another set is empty).
 */
export function alignStyle(p: Project, resultNames: string[]): GraphStyle {
  const names = p.groups.map((g, i) => g.trim() || defaultGroupName(i))
  const used = new Set<number>()
  return {
    ...p.style,
    series: resultNames.map((n, i) => {
      const gi = names.findIndex((nm, k) => nm === n && !used.has(k))
      const idx = gi >= 0 ? gi : i
      used.add(idx)
      return { color: seriesColor(p.style, idx), marker: seriesMarker(p.style, idx) }
    }),
  }
}

/** Receptor binding demo: saturation binding (WT vs Mutant), triplicates. */
export function sampleBindingProject(): Project {
  const rnd = noise(23)
  const concs = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64]
  const rows = concs.map((c) => [
    String(c),
    ...[0, 1, 2].map(() => Math.max(0, 145 * c / (3.2 + c) + rnd() * 4.5).toFixed(1)),
    ...[0, 1, 2].map(() => Math.max(0, 110 * c / (12.5 + c) + rnd() * 4.0).toFixed(1)),
  ])
  return {
    ...BASE_SETTINGS,
    format: 'replicates',
    xTitle: '[Radioligand] (nM)',
    groups: ['WT receptor', 'Mutant'],
    replicates: 3,
    rows,
    model: 'binding_one_site',
    xTransform: 'none',
    error: 'sem',
    band: 'none',
    title: 'Saturation binding',
    xLabel: '[Radioligand] (nM)',
    yLabel: 'Specific binding (cpm)',
  }
}

/** Enzyme kinetics demo: substrate inhibition, triplicates. */
export function sampleEnzymeProject(): Project {
  const rnd = noise(31)
  const subs = [0.5, 1, 2, 4, 8, 15, 30, 60, 120]
  const rows = subs.map((s) => [
    String(s),
    ...[0, 1, 2].map(() => Math.max(0, 95 * s / (4.0 + s * (1 + s / 28.0)) + rnd() * 2.2).toFixed(1)),
  ])
  return {
    ...BASE_SETTINGS,
    format: 'replicates',
    xTitle: '[Substrate] (mM)',
    groups: ['Enzyme velocity'],
    replicates: 3,
    rows,
    model: 'substrate_inhibition',
    xTransform: 'none',
    error: 'sem',
    band: 'none',
    title: 'Substrate inhibition',
    xLabel: '[Substrate] (mM)',
    yLabel: 'Velocity (μM/min)',
  }
}

export function stripLayout(p: Project): Omit<Project, 'layout'> {
  const { layout: _omit, ...rest } = p
  return JSON.parse(JSON.stringify(rest))
}

export function createPanel(p: Project): LayoutPanel {
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    project: stripLayout(p),
  }
}

export function panelToExport(panel: LayoutPanel, seriesNames: string[]): LayoutPanelExport {
  const p: Project = { ...panel.project }
  const isXY = p.tableType === 'xy'
  const st = alignStyle(p, seriesNames)
  const style: Style = {
    title: p.title,
    x_label: p.xLabel,
    y_label: p.yLabel,
    band: p.band,
    dpi: 300,
    x_scale: st.xScale,
    y_scale: st.yScale,
    x_min: parseCell(st.xMin),
    x_max: parseCell(st.xMax),
    y_min: parseCell(st.yMin),
    y_max: parseCell(st.yMax),
    points: isXY ? st.points : (p.showPoints ? 'individual' : 'mean'),
    marker_size: st.markerSize,
    line_width: st.lineWidth,
    legend: st.legend === 'auto' ? null : st.legend === 'show',
    x_rotation: p.xRotation,
    series: st.series,
  }
  return {
    kind: isXY ? 'xy' : 'groups',
    request: isXY ? buildRequest(p) : buildGroupsRequest(p),
    style,
    label: panel.label ?? null,
  }
}

/** Ready-made 2×2 publication figure combining XY, binding, ANOVA bar, and Violin. */
export function sampleLayoutPanels(): LayoutPanel[] {
  const violinCol: Project = {
    ...sampleColumnProject(),
    test: 'kruskal',
    posthoc: 'dunn',
    plotKind: 'violin',
    title: 'Distribution (Violin)',
  }
  return [
    createPanel(sampleProject()),
    createPanel(sampleBindingProject()),
    createPanel(sampleEnzymeProject()),
    createPanel(violinCol),
  ]
}

