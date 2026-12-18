// Pure TypeScript statistical outlier detection for biological assay replicates & 2D plates.
// Supports small replicates (n = 3 via Dixon's Q test), larger replicates (n >= 4 via Grubbs' test
// + Modified Z-score / MAD), and 2D plate spatial-spike detection when n < 3.
import { tPpf } from './math'

export type OutlierSensitivity = 'sensitive' | 'standard' | 'strict'

export interface OutlierSuspect {
  /** Cell key: "r:c" in Editor, or "plateIdx:r:c" in Synergy */
  key: string
  row: number
  col: number
  plateIdx?: number
  value: number
  othersMean: number
  reason: string
  score: number
}

interface SensitivityParams {
  /** Dixon Q threshold for n = 3 */
  dixon3: number
  /** Grubbs two-sided alpha for n >= 4 */
  grubbsAlpha: number
  /** Modified Z-score (MAD) threshold for n >= 4 */
  modZ: number
  /** Minimum relative difference from other values to avoid flagging tiny measurement noise */
  minRelDiff: number
  /** Spatial spike threshold (% points jump from neighbor median) for single-plate Synergy */
  spatialJump: number
}

const PARAMS: Record<OutlierSensitivity, SensitivityParams> = {
  sensitive: { dixon3: 0.80, grubbsAlpha: 0.10, modZ: 2.8, minRelDiff: 0.04, spatialJump: 20 },
  standard:  { dixon3: 0.86, grubbsAlpha: 0.05, modZ: 3.5, minRelDiff: 0.05, spatialJump: 28 },
  strict:    { dixon3: 0.941, grubbsAlpha: 0.01, modZ: 4.2, minRelDiff: 0.08, spatialJump: 38 },
}

function median(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 === 1 ? s[m] : 0.5 * (s[m - 1] + s[m])
}

function grubbsCrit(n: number, alpha: number): number {
  if (n < 3) return Infinity
  const t = tPpf(1 - alpha / (2 * n), n - 2)
  const t2 = t * t
  return ((n - 1) / Math.sqrt(n)) * Math.sqrt(t2 / (n - 2 + t2))
}

/**
 * Find suspected outlier indices within a 1D group of replicate values.
 * Returns indices into the input `items` array that are suspected outliers.
 */
export function detectGroupOutliers(
  items: { idx: number; val: number }[],
  sensitivity: OutlierSensitivity = 'standard',
): { idx: number; val: number; othersMean: number; score: number; reason: string }[] {
  const n = items.length
  if (n < 3) return []
  const cfg = PARAMS[sensitivity]
  const vals = items.map((x) => x.val)
  const sorted = [...items].sort((a, b) => a.val - b.val)
  const range = sorted[n - 1].val - sorted[0].val
  if (!(range > 1e-12)) return []

  const flagged = new Map<number, { idx: number; val: number; othersMean: number; score: number; reason: string }>()

  if (n === 3) {
    // Dixon's Q test for n = 3 (gold standard for triplicates)
    const qLow = (sorted[1].val - sorted[0].val) / range
    const qHigh = (sorted[2].val - sorted[1].val) / range
    const check = (cand: { idx: number; val: number }, others: number[], q: number) => {
      if (q < cfg.dixon3) return
      const om = (others[0] + others[1]) / 2
      const scale = Math.max(Math.abs(om), 1e-9)
      if (Math.abs(cand.val - om) / scale < cfg.minRelDiff) return
      flagged.set(cand.idx, {
        idx: cand.idx,
        val: cand.val,
        othersMean: om,
        score: q,
        reason: `Q=${q.toFixed(2)}`,
      })
    }
    if (qLow >= qHigh) check(sorted[0], [sorted[1].val, sorted[2].val], qLow)
    else check(sorted[2], [sorted[0].val, sorted[1].val], qHigh)
    return [...flagged.values()]
  }

  // n >= 4: Modified Z-score (MAD, robust against multiple outliers) + Grubbs' test
  const med = median(vals)
  const absDevs = vals.map((v) => Math.abs(v - med))
  const mad = median(absDevs)

  for (const it of items) {
    const others = items.filter((o) => o.idx !== it.idx).map((o) => o.val)
    const om = others.reduce((a, b) => a + b, 0) / others.length
    const relDiff = Math.abs(it.val - om) / Math.max(Math.abs(om), 1e-9)
    if (relDiff < cfg.minRelDiff) continue

    if (mad > 1e-12) {
      const mz = (0.6745 * Math.abs(it.val - med)) / mad
      if (mz >= cfg.modZ) {
        flagged.set(it.idx, {
          idx: it.idx,
          val: it.val,
          othersMean: om,
          score: mz,
          reason: `Z=${mz.toFixed(1)}`,
        })
      }
    }
  }

  // Also check single most extreme point via Grubbs' test (handles cases where MAD=0 due to ties)
  const m = vals.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1))
  if (sd > 1e-12) {
    let best = items[0]
    let bestDiff = Math.abs(items[0].val - m)
    for (const it of items) {
      const d = Math.abs(it.val - m)
      if (d > bestDiff) { best = it; bestDiff = d }
    }
    const gStat = bestDiff / sd
    const gCrit = grubbsCrit(n, cfg.grubbsAlpha)
    if (gStat >= gCrit && !flagged.has(best.idx)) {
      const others = items.filter((o) => o.idx !== best.idx).map((o) => o.val)
      const om = others.reduce((a, b) => a + b, 0) / others.length
      const relDiff = Math.abs(best.val - om) / Math.max(Math.abs(om), 1e-9)
      if (relDiff >= cfg.minRelDiff) {
        flagged.set(best.idx, {
          idx: best.idx,
          val: best.val,
          othersMean: om,
          score: gStat,
          reason: `G=${gStat.toFixed(2)}`,
        })
      }
    }
  }

  return [...flagged.values()]
}

/**
 * Detect spatial spike outliers on a single 2D Synergy plate (when nReplicates < 3)
 * by comparing each cell's % value against the median of its orthogonal/diagonal neighbors.
 */
export function detectSpatialPlateOutliers(
  mat: (number | null)[][],
  plateIdx: number,
  sensitivity: OutlierSensitivity = 'standard',
): OutlierSuspect[] {
  const R = mat.length
  const C = mat[0]?.length ?? 0
  if (R < 2 || C < 2) return []
  const cfg = PARAMS[sensitivity]
  const out: OutlierSuspect[] = []

  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const v = mat[r][c]
      if (v === null || !Number.isFinite(v)) continue
      const nbrs: number[] = []
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const nv = mat[r + dr]?.[c + dc]
          if (nv !== null && nv !== undefined && Number.isFinite(nv)) nbrs.push(nv)
        }
      }
      if (nbrs.length < 3) continue
      const nMed = median(nbrs)
      const nMad = median(nbrs.map((x) => Math.abs(x - nMed)))
      const diff = Math.abs(v - nMed)
      const mz = nMad > 1e-6 ? (0.6745 * diff) / nMad : Infinity
      if (diff >= cfg.spatialJump && mz >= cfg.modZ) {
        out.push({
          key: `${plateIdx}:${r}:${c}`,
          plateIdx,
          row: r,
          col: c,
          value: v,
          othersMean: nMed,
          score: diff,
          reason: `Δ=${diff.toFixed(1)}%`,
        })
      }
    }
  }
  return out
}
