// Serverless engine: runs the *same* Python core (backend/molply_graph_core) inside
// the browser with Pyodide, so the app can be hosted as static files
// (GitHub Pages). The .py sources are bundled at build time.
import type { AnalysisResult, AnalyzeRequest, ExportFormat, ExportLayoutRequest, Grid, GroupResult, GroupsRequest, ModelInfo, Style } from './api'

const PYODIDE_VERSION = '314.0.8'
const INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`
const PKG_DIR = '/home/pyodide/molply_graph_core'

const sources = import.meta.glob('../../backend/molply_graph_core/*.py', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

interface PyProxy {
  [fn: string]: (...args: unknown[]) => unknown
}
interface Pyodide {
  loadPackage(names: string[]): Promise<void>
  runPythonAsync(code: string): Promise<unknown>
  pyimport(name: string): PyProxy
  FS: { mkdirTree(p: string): void; writeFile(p: string, data: string): void }
}
declare global {
  interface Window {
    loadPyodide?: (opts: { indexURL: string }) => Promise<Pyodide>
  }
}

type Listener = (status: string | null) => void
const listeners = new Set<Listener>()
let status: string | null = 'Loading Python runtime…'
function setStatus(s: string | null) {
  status = s
  listeners.forEach((l) => l(s))
}
export function subscribeStatus(l: Listener): () => void {
  listeners.add(l)
  l(status)
  return () => listeners.delete(l)
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = () => resolve()
    s.onerror = () => reject(new Error(`Failed to load ${src}`))
    document.head.appendChild(s)
  })
}

let booting: Promise<{ py: Pyodide; bridge: PyProxy }> | null = null

function boot() {
  booting ??= (async () => {
    setStatus('Warming up Python engine…')
    await loadScript(`${INDEX_URL}pyodide.js`)
    const py = await window.loadPyodide!({ indexURL: INDEX_URL })
    setStatus('Loading numpy · scipy… (first visit only)')
    await py.loadPackage(['numpy', 'scipy'])
    py.FS.mkdirTree(PKG_DIR)
    for (const [path, src] of Object.entries(sources)) {
      py.FS.writeFile(`${PKG_DIR}/${path.split('/').pop()}`, src)
    }
    setStatus('Starting analysis engine…')
    await py.runPythonAsync('import sys; sys.path.insert(0, "/home/pyodide"); import molply_graph_core.bridge')
    setStatus(null)
    return { py, bridge: py.pyimport('molply_graph_core.bridge') }
  })().catch((e: Error) => {
    setStatus(`Engine failed to start: ${e.message}`)
    booting = null
    throw e
  })
  return booting
}

/** Kick off Pyodide startup quietly in the background while the user edits the data table. */
export function warmup(): void {
  boot().catch(() => { /* error is surfaced via status / next API call */ })
}

/** Turn a Python traceback into its final "ValueError: ..." line. */
async function call<T>(fn: (b: PyProxy, py: Pyodide) => Promise<T> | T): Promise<T> {
  const { bridge, py } = await boot()
  try {
    return await fn(bridge, py)
  } catch (e) {
    const lines = String((e as Error).message ?? e).trim().split('\n')
    throw new Error(lines[lines.length - 1].replace(/^[\w.]*(EquationError|ValueError):\s*/, ''))
  }
}

let matplotlibReady: Promise<void> | null = null
let pandasReady: Promise<void> | null = null
let openpyxlReady: Promise<unknown> | null = null

function ensureMatplotlib(py: Pyodide): Promise<void> {
  matplotlibReady ??= (async () => {
    setStatus('Loading matplotlib for export… (first export only)')
    try {
      await py.loadPackage(['matplotlib'])
    } finally {
      setStatus(null)
    }
  })()
  return matplotlibReady
}

function ensurePandas(py: Pyodide): Promise<void> {
  pandasReady ??= (async () => {
    setStatus('Loading pandas for file import…')
    try {
      await py.loadPackage(['pandas'])
    } finally {
      setStatus(null)
    }
  })()
  return pandasReady
}

export const pyodideEngine = {
  models: () => call((b) => JSON.parse(b.models_json() as string) as ModelInfo[]),

  upload: async (file: File) => {
    const buf = new Uint8Array(await file.arrayBuffer())
    return call(async (b, py) => {
      await ensurePandas(py)
      if (/\.xls[xm]?$/i.test(file.name)) {
        openpyxlReady ??= (async () => {
          setStatus('Loading Excel reader (openpyxl)…')
          try {
            await py.loadPackage(['micropip'])
            await py.runPythonAsync("import micropip; await micropip.install('openpyxl')")
          } finally {
            setStatus(null)
          }
        })()
        await openpyxlReady
      }
      return JSON.parse(b.upload_json(buf, file.name) as string) as Grid
    })
  },

  analyze: (req: AnalyzeRequest) =>
    call((b) => JSON.parse(b.analyze_json(JSON.stringify(req)) as string) as AnalysisResult),

  export: (req: AnalyzeRequest, style: Style, format: ExportFormat) =>
    call(async (b, py) => {
      await ensureMatplotlib(py)
      return toBlob(b.export_b64(JSON.stringify({ ...req, style, format })) as string, format)
    }),

  analyzeGroups: (req: GroupsRequest, _signal?: AbortSignal) =>
    call((b) => JSON.parse(b.analyze_groups_json(JSON.stringify(req)) as string) as GroupResult),

  exportGroups: (req: GroupsRequest, style: Style, format: ExportFormat) =>
    call(async (b, py) => {
      await ensureMatplotlib(py)
      return toBlob(b.export_groups_b64(JSON.stringify({ ...req, style, format })) as string, format)
    }),

  exportLayout: (req: ExportLayoutRequest) =>
    call(async (b, py) => {
      await ensureMatplotlib(py)
      return toBlob(b.export_layout_b64(JSON.stringify(req)) as string, req.format)
    }),
}

function toBlob(b64: string, format: ExportFormat): Blob {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const mime = { png: 'image/png', svg: 'image/svg+xml', pdf: 'application/pdf' }[format]
  return new Blob([bin], { type: mime })
}
