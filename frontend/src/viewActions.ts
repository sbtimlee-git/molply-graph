import type { ExportFormat } from './api'

export interface ViewExportActions {
  copy: () => Promise<void>
  exportFormat: (format: ExportFormat) => Promise<void>
  exportCsv?: () => void
  canExport: boolean
}
