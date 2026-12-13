// XY analysis pipeline (replicates or Mean/SD/N summary -> summary -> fit -> comparison).
import type { AnalysisResult, AnalyzeRequest, FitResult, SeriesResult } from '../api'
import { compareParam, compareShared, compareTwo, fitSharedParam } from './compare'
import { customModel } from './custom'
import { FitError, fitModel } from './fitting'
import { cleanNum } from './math'
import { getModel, type ModelDef } from './models'

function resolveModel(id: string, customEq?: string, customInit?: Record<string, number | null>): ModelDef | null {
  if (id === 'none') return null
  if (id === 'custom') return customModel(customEq ?? '', customInit)
  return getModel(id)
}

export function runXYAnalysis(req: AnalyzeRequest): AnalysisResult {
  const xRaw = req.x.map((v) => (v === null || v === undefined ? NaN : Number(v)))
  const x = req.x_transform === 'log10'
    ? xRaw.map((v) => (v > 0 ? Math.log10(v) : NaN))
    : xRaw

  const primary = resolveModel(req.model, req.custom_equation, req.custom_initial)
  const alt = req.compare === 'models' && primary && req.compare_model && req.compare_model !== 'none'
    ? resolveModel(req.compare_model, req.custom_equation, req.custom_initial)
    : null
  const logXGrid = req.x_scale === 'log' && req.x_transform === 'none'

  const seriesOut: SeriesResult[] = []
  const fittedData: { name: string; x: number[]; y: number[]; fit: FitResult }[] = []

  for (const s of req.series) {
    const xSummary: (number | null)[] = []
    const meanOut: (number | null)[] = []
    const errOut: (number | null)[] = []
    const nOut: (number | null)[] = []
    const ptX: number[] = []
    const ptY: number[] = []

    if ('Y' in s) {
      for (let r = 0; r < x.length; r++) {
        const xr = x[r]
        const rowVals = (s.Y[r] ?? []).filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
        const n = rowVals.length
        if (!Number.isFinite(xr) || n === 0) continue
        const m = rowVals.reduce((a, b) => a + b, 0) / n
        const sd = n > 1 ? Math.sqrt(rowVals.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : NaN
        const sem = n > 1 ? sd / Math.sqrt(n) : NaN
        const err = req.error === 'sd' ? sd : req.error === 'sem' ? sem : NaN
        xSummary.push(cleanNum(xr))
        meanOut.push(cleanNum(m))
        errOut.push(cleanNum(err))
        nOut.push(n)
        for (const v of rowVals) { ptX.push(xr); ptY.push(v) }
      }
    } else {
      for (let r = 0; r < x.length; r++) {
        const xr = x[r]
        const m = s.mean[r]
        if (!Number.isFinite(xr) || m === null || m === undefined || !Number.isFinite(m)) continue
        const nv = s.n?.[r] ?? null
        const sdv = s.sd?.[r] ?? null
        const semv = s.sem?.[r] ?? null
        let err = NaN
        if (req.error === 'sd') {
          err = sdv !== null && Number.isFinite(sdv) ? sdv : (semv !== null && nv && nv > 0 ? semv * Math.sqrt(nv) : NaN)
        } else if (req.error === 'sem') {
          err = semv !== null && Number.isFinite(semv) ? semv : (sdv !== null && nv && nv > 0 ? sdv / Math.sqrt(nv) : NaN)
        }
        xSummary.push(cleanNum(xr))
        meanOut.push(cleanNum(m))
        errOut.push(cleanNum(err))
        nOut.push(nv !== null && Number.isFinite(nv) ? nv : 1)
        ptX.push(xr)
        ptY.push(m)
      }
    }

    let fit: FitResult | null = null
    let fitError: string | null = null
    if (primary) {
      try {
        fit = fitModel(primary, ptX, ptY, { logXGrid })
        fittedData.push({ name: s.name, x: ptX, y: ptY, fit })
      } catch (e) {
        fitError = (e as Error).message
      }
    }

    const entry: SeriesResult = {
      name: s.name,
      x: xSummary,
      mean: meanOut,
      err: errOut,
      n: nOut,
      points: { x: ptX, y: ptY },
      fit,
      fit_error: fitError,
    }

    if (alt && fit) {
      try {
        const fitAlt = fitModel(alt, ptX, ptY, { logXGrid })
        entry.fit_alt = fitAlt
        entry.comparison = compareTwo(fit, fitAlt, primary!.name, alt.name)
      } catch (e) {
        entry.fit_alt_error = (e as Error).message
      }
    }
    seriesOut.push(entry)
  }

  const out: AnalysisResult = {
    model: req.model,
    x_transform: req.x_transform,
    error: req.error,
    series: seriesOut,
  }
  if (primary && alt) out.compare_names = [primary.name, alt.name]

  if (primary && req.compare === 'shared') {
    if (fittedData.length < 2) {
      out.comparison_error = 'Need at least 2 fitted data sets to compare a shared curve.'
    } else {
      try {
        const allX = fittedData.flatMap((d) => d.x)
        const allY = fittedData.flatMap((d) => d.y)
        const sharedFit = fitModel(primary, allX, allY, { logXGrid })
        out.shared_fit = sharedFit
        out.comparison = compareShared(sharedFit, fittedData.map((d) => d.fit))
      } catch (e) {
        out.comparison_error = (e as Error).message
      }
    }
  } else if (primary && req.compare === 'param') {
    if (fittedData.length < 2) {
      out.comparison_error = 'Need at least 2 fitted data sets to compare a shared parameter.'
    } else {
      try {
        const glob = fitSharedParam(
          primary,
          fittedData.map((d) => ({ name: d.name, x: d.x, y: d.y })),
          req.compare_param || primary.params[0],
          fittedData.map((d) => d.fit),
          0.95,
          logXGrid,
        )
        out.global_curves = glob.curves
        out.comparison = compareParam(glob, fittedData.map((d) => d.fit))
      } catch (e) {
        if (e instanceof FitError || e instanceof Error) out.comparison_error = e.message
      }
    }
  }

  return out
}
