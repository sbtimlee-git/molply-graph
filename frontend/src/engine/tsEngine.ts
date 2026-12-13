// Pure TypeScript instant engine (zero Pyodide, zero server, < 20ms analysis & export).
import type {
  AnalysisResult, AnalyzeRequest, ExportFormat, ExportLayoutRequest, Grid,
  GroupResult, GroupsRequest, ModelInfo, Style,
} from '../api'
import { runXYAnalysis } from './analysis'
import { exportSvgAs, renderGroupsToSvg, renderLayoutToSvg, renderXYToSvg } from './export'
import { analyzeGroups } from './groups'
import { listModels } from './models'
import { parseUploadFile } from './upload'

export const tsEngine = {
  models: async (): Promise<ModelInfo[]> => listModels(),

  upload: (file: File): Promise<Grid> => parseUploadFile(file),

  analyze: async (req: AnalyzeRequest, _signal?: AbortSignal): Promise<AnalysisResult> =>
    runXYAnalysis(req),

  export: async (req: AnalyzeRequest, style: Style, format: ExportFormat): Promise<Blob> => {
    const res = runXYAnalysis(req)
    const { svg, width, height } = renderXYToSvg(res, style)
    return exportSvgAs(svg, width, height, format, style.dpi || 300)
  },

  analyzeGroups: async (req: GroupsRequest, _signal?: AbortSignal): Promise<GroupResult> =>
    analyzeGroups(req),

  exportGroups: async (req: GroupsRequest, style: Style, format: ExportFormat): Promise<Blob> => {
    const res = analyzeGroups(req)
    const { svg, width, height } = renderGroupsToSvg(res, style)
    return exportSvgAs(svg, width, height, format, style.dpi || 300)
  },

  exportLayout: async (req: ExportLayoutRequest): Promise<Blob> => {
    const rendered = req.panels.map((p) => {
      if (p.kind === 'groups') {
        return { kind: 'groups' as const, result: analyzeGroups(p.request as GroupsRequest), style: p.style, label: p.label }
      }
      return { kind: 'xy' as const, result: runXYAnalysis(p.request as AnalyzeRequest), style: p.style, label: p.label }
    })
    const { svg, width, height } = renderLayoutToSvg(rendered, req.layout)
    return exportSvgAs(svg, width, height, req.format, req.layout.dpi || 300)
  },
}
