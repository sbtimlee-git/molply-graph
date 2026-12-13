// Pure TypeScript numerical linear algebra, special functions & probability distributions.
// Cross-validated against scipy.stats / numpy in our automated test suite.

export const LN2 = Math.LN2

// ------------------------------------------------------------------ Linear algebra
/** Solve A·x = b using Gaussian elimination with partial pivoting. Returns null if singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let piv = col
    let best = Math.abs(M[col][col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col])
      if (v > best) { best = v; piv = r }
    }
    if (best < 1e-15 || !Number.isFinite(best)) return null
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]]
    const diag = M[col][col]
    for (let j = col; j <= n; j++) M[col][j] /= diag
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      if (f === 0) continue
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j]
    }
  }
  return M.map((row) => row[n])
}

/** Invert an n×n matrix via Gauss-Jordan with partial pivoting. Returns null if singular. */
export function invertMatrix(A: number[][]): number[][] | null {
  const n = A.length
  const M = A.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ])
  for (let col = 0; col < n; col++) {
    let piv = col
    let best = Math.abs(M[col][col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col])
      if (v > best) { best = v; piv = r }
    }
    if (best < 1e-15 || !Number.isFinite(best)) return null
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]]
    const diag = M[col][col]
    for (let j = 0; j < 2 * n; j++) M[col][j] /= diag
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      if (f === 0) continue
      for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[col][j]
    }
  }
  return M.map((row) => row.slice(n))
}

/** Compute AᵀA (k×k) and Aᵀy (k) for an n×k design matrix A. */
export function normalEq(A: number[][], y: number[]): { ata: number[][]; aty: number[] } {
  const n = A.length
  const k = A[0].length
  const ata = Array.from({ length: k }, () => new Array<number>(k).fill(0))
  const aty = new Array<number>(k).fill(0)
  for (let i = 0; i < n; i++) {
    const row = A[i]
    const yi = y[i]
    for (let j = 0; j < k; j++) {
      const rj = row[j]
      aty[j] += rj * yi
      for (let l = j; l < k; l++) ata[j][l] += rj * row[l]
    }
  }
  for (let j = 0; j < k; j++) for (let l = 0; l < j; l++) ata[j][l] = ata[l][j]
  return { ata, aty }
}

/** Ordinary least squares: solve min ||Ax - y||₂. */
export function lstsq(A: number[][], y: number[]): { coef: number[]; ataInv: number[][] | null } {
  const { ata, aty } = normalEq(A, y)
  const inv = invertMatrix(ata)
  if (inv) {
    const coef = inv.map((row) => row.reduce((s, v, j) => s + v * aty[j], 0))
    return { coef, ataInv: inv }
  }
  // Tiny ridge fallback for rank-deficient design matrices
  const k = ata.length
  const reg = ata.map((row, i) => row.map((v, j) => v + (i === j ? 1e-12 : 0)))
  const coef = solveLinear(reg, aty) ?? new Array<number>(k).fill(0)
  return { coef, ataInv: null }
}

// ------------------------------------------------------------------ Special functions
const LANCZOS_G = 7
const LANCZOS_P = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
]

export function lgamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z)
  const zz = z - 1
  let x = LANCZOS_P[0]
  for (let i = 1; i < LANCZOS_P.length; i++) x += LANCZOS_P[i] / (zz + i)
  const t = zz + LANCZOS_G + 0.5
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x)
}

export function erf(x: number): number {
  // Abramowitz & Stegun 7.1.26 (max error 1.5e-7)
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * ax)
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax)
  return sign * y
}

export function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2))
}

export function normSf(x: number): number {
  return 0.5 * (1 - erf(x / Math.SQRT2))
}

export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)
}

/** Inverse standard normal CDF (Acklam's rational approximation, accuracy ~1e-9). */
export function normPpf(p: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pLow = 0.02425
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p <= 1 - pLow) {
    const q = p - 0.5
    const r = q * q
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  }
  const q = Math.sqrt(-2 * Math.log(1 - p))
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
}

/** Regularized incomplete beta function I_x(a, b) via Lentz's continued fraction. */
export function betainc(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return bt * betacf(x, a, b) / a
  return 1 - bt * betacf(1 - x, b, a) / b
}

function betacf(x: number, a: number, b: number): number {
  const MAXIT = 200
  const EPS = 3e-12
  const FPMIN = 1e-30
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - qab * x / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2))
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return h
}

/** Regularized upper incomplete gamma Q(a, x) = 1 - P(a, x). */
export function gammaincc(a: number, x: number): number {
  if (x <= 0) return 1
  if (x < a + 1) {
    // Series for P(a, x)
    let ap = a, sum = 1 / a, del = sum
    for (let n = 1; n <= 200; n++) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * 3e-12) break
    }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - lgamma(a)))
  }
  // Continued fraction for Q(a, x)
  const FPMIN = 1e-30
  let b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d
  for (let i = 1; i <= 200; i++) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN
    c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 3e-12) break
  }
  return Math.max(0, Math.exp(-x + a * Math.log(x) - lgamma(a)) * h)
}

// ------------------------------------------------------------------ Distributions
export function tCdf(t: number, df: number): number {
  if (!Number.isFinite(t) || df <= 0) return NaN
  const x = df / (df + t * t)
  const ib = 0.5 * betainc(x, df / 2, 0.5)
  return t >= 0 ? 1 - ib : ib
}

export function tSf(t: number, df: number): number {
  return 1 - tCdf(t, df)
}

export function tTwoSidedP(t: number, df: number): number {
  if (!Number.isFinite(t) || df <= 0) return NaN
  return Math.min(1, 2 * tSf(Math.abs(t), df))
}

/** Inverse Student's t CDF via bracketed Newton/bisection. */
export function tPpf(p: number, df: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  if (p === 0.5) return 0
  if (p < 0.5) return -tPpf(1 - p, df)
  if (df > 1e6) return normPpf(p)
  let lo = 0
  let hi = Math.max(2, normPpf(p) * 2)
  while (tCdf(hi, df) < p && hi < 1e6) hi *= 2
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi)
    if (tCdf(mid, df) < p) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

export function fSf(f: number, d1: number, d2: number): number {
  if (!Number.isFinite(f) || d1 <= 0 || d2 <= 0) return NaN
  if (f <= 0) return 1
  const x = d2 / (d2 + d1 * f)
  return betainc(x, d2 / 2, d1 / 2)
}

export function chi2Sf(x: number, df: number): number {
  if (!Number.isFinite(x) || df <= 0) return NaN
  if (x <= 0) return 1
  return gammaincc(df / 2, x / 2)
}

// Gauss-Legendre nodes/weights on [-1, 1] (32-point, computed once)
const GL32 = (() => {
  const n = 32
  const xs: number[] = []
  const ws: number[] = []
  const m = (n + 1) >> 1
  for (let i = 0; i < m; i++) {
    let z = Math.cos(Math.PI * (i + 0.75) / (n + 0.5))
    let pp = 0
    for (let it = 0; it < 20; it++) {
      let p1 = 1, p2 = 0
      for (let j = 1; j <= n; j++) {
        const p3 = p2; p2 = p1
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j
      }
      pp = n * (z * p1 - p2) / (z * z - 1)
      const z1 = z
      z = z1 - p1 / pp
      if (Math.abs(z - z1) < 1e-15) break
    }
    const w = 2 / ((1 - z * z) * pp * pp)
    xs.push(-z, z)
    ws.push(w, w)
  }
  return { xs, ws }
})()

function integrateGL(fn: (x: number) => number, a: number, b: number): number {
  const half = 0.5 * (b - a)
  const mid = 0.5 * (a + b)
  let sum = 0
  for (let i = 0; i < GL32.xs.length; i++) sum += GL32.ws[i] * fn(mid + half * GL32.xs[i])
  return half * sum
}

/**
 * Studentized range survival function P(Q >= q) for k groups and df degrees of freedom.
 * Uses exact double integral over s (chi) and z (min of k normals), matching scipy.stats.studentized_range.sf.
 */
export function studentizedRangeSf(q: number, k: number, df: number): number {
  if (!Number.isFinite(q) || k < 2 || df <= 0) return NaN
  if (q <= 0) return 1
  // Inner integral: P(max - min <= w) for k i.i.d. N(0,1)
  const rangeCdf = (w: number): number => {
    if (w <= 0) return 0
    if (w > 16) return 1
    // k * integral_{-7}^{7} phi(z) * (Phi(z + w) - Phi(z))^(k-1) dz
    const f = (z: number) => {
      const diff = normCdf(z + w) - normCdf(z)
      return diff <= 0 ? 0 : normPdf(z) * Math.pow(diff, k - 1)
    }
    return Math.min(1, k * (integrateGL(f, -7, 0) + integrateGL(f, 0, 7)))
  }
  if (df > 1e5) return Math.max(0, 1 - rangeCdf(q))
  // Outer integral over S = sqrt(chi2_df / df): density of S on (0, inf)
  // Transform u = S / (1 + S) or integrate around mode sqrt(1 - 1/df)
  const halfDf = df / 2
  const logC = Math.log(2) + halfDf * Math.log(halfDf) - lgamma(halfDf)
  const sPdf = (s: number) => {
    if (s <= 0) return 0
    const lp = logC + (df - 1) * Math.log(s) - halfDf * s * s
    return lp < -700 ? 0 : Math.exp(lp)
  }
  const sdS = 1 / Math.sqrt(2 * df)
  const lo = Math.max(1e-6, 1 - 7 * sdS)
  const hi = 1 + 7 * sdS
  const cdf = integrateGL((s) => sPdf(s) * rangeCdf(q * s), lo, 1) +
    integrateGL((s) => sPdf(s) * rangeCdf(q * s), 1, hi)
  return Math.max(0, Math.min(1, 1 - cdf))
}

/** Inverse studentized range CDF q(1 - alpha, k, df) via bisection. */
export function studentizedRangePpf(p: number, k: number, df: number): number {
  let lo = 0, hi = 6
  while (1 - studentizedRangeSf(hi, k, df) < p && hi < 200) hi *= 2
  for (let i = 0; i < 45; i++) {
    const mid = 0.5 * (lo + hi)
    if (1 - studentizedRangeSf(mid, k, df) < p) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

/**
 * Two-sided Dunnett adjusted p-value for comparing m treatments vs 1 control.
 * rhos[j] = sqrt(n_j / (n_j + n_0)). Integrates over common normal Z and chi S.
 */
export function dunnettTwoSidedP(absT: number, df: number, rhos: number[]): number {
  if (!Number.isFinite(absT) || df <= 0 || rhos.length === 0) return NaN
  if (absT <= 0) return 1
  const m = rhos.length
  const probsGivenS = (s: number): number => {
    const f = (z: number) => {
      let prod = 1
      for (let j = 0; j < m; j++) {
        const r = rhos[j]
        const den = Math.sqrt(Math.max(1e-12, 1 - r * r))
        const hi = (absT * s + r * z) / den
        const lo = (-absT * s + r * z) / den
        const pj = normCdf(hi) - normCdf(lo)
        if (pj <= 0) return 0
        prod *= pj
      }
      return normPdf(z) * prod
    }
    return integrateGL(f, -6.5, 0) + integrateGL(f, 0, 6.5)
  }
  const halfDf = df / 2
  const logC = Math.log(2) + halfDf * Math.log(halfDf) - lgamma(halfDf)
  const sPdf = (s: number) => {
    if (s <= 0) return 0
    const lp = logC + (df - 1) * Math.log(s) - halfDf * s * s
    return lp < -700 ? 0 : Math.exp(lp)
  }
  const sdS = 1 / Math.sqrt(2 * df)
  const lo = Math.max(1e-6, 1 - 7 * sdS)
  const hi = 1 + 7 * sdS
  const cdf = integrateGL((s) => sPdf(s) * probsGivenS(s), lo, 1) +
    integrateGL((s) => sPdf(s) * probsGivenS(s), 1, hi)
  return Math.max(0, Math.min(1, 1 - cdf))
}

export function dunnettCrit(alpha: number, df: number, rhos: number[]): number {
  let lo = 0, hi = 5
  while (dunnettTwoSidedP(hi, df, rhos) > alpha && hi < 200) hi *= 2
  for (let i = 0; i < 42; i++) {
    const mid = 0.5 * (lo + hi)
    if (dunnettTwoSidedP(mid, df, rhos) > alpha) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

// ------------------------------------------------------------------ Array / Stats helpers
export function mean(a: number[]): number {
  return a.reduce((s, v) => s + v, 0) / a.length
}

export function variance(a: number[], ddof = 1): number {
  if (a.length <= ddof) return NaN
  const m = mean(a)
  return a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - ddof)
}

export function sd(a: number[], ddof = 1): number {
  return Math.sqrt(variance(a, ddof))
}

/** Weibull quantile (Prism's (n+1)p rule, matches numpy.quantile(..., method="weibull")). */
export function quantileWeibull(sorted: number[], p: number): number {
  const n = sorted.length
  if (n === 0) return NaN
  if (n === 1) return sorted[0]
  const h = (n + 1) * p - 1
  if (h <= 0) return sorted[0]
  if (h >= n - 1) return sorted[n - 1]
  const i = Math.floor(h)
  return sorted[i] + (h - i) * (sorted[i + 1] - sorted[i])
}

/** Average ranks (1-indexed), matching scipy.stats.rankdata. */
export function rankdata(vals: number[]): number[] {
  const idx = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const ranks = new Array<number>(vals.length)
  let i = 0
  while (i < idx.length) {
    let j = i
    while (j + 1 < idx.length && idx[j + 1].v === idx[i].v) j++
    const avg = 0.5 * (i + j) + 1
    for (let k = i; k <= j; k++) ranks[idx[k].i] = avg
    i = j + 1
  }
  return ranks
}

/** Gaussian KDE with Scott's factor (matches scipy.stats.gaussian_kde). */
export function gaussianKde(vals: number[], grid: number[]): number[] {
  const n = vals.length
  const s = sd(vals, 1)
  if (!(s > 0)) return grid.map(() => 0)
  const bw = s * Math.pow(n, -0.2) // Scott's rule for 1D
  const invBw = 1 / bw
  const scale = invBw / (n * Math.sqrt(2 * Math.PI))
  return grid.map((gx) => {
    let sum = 0
    for (let i = 0; i < n; i++) {
      const u = (gx - vals[i]) * invBw
      sum += Math.exp(-0.5 * u * u)
    }
    return sum * scale
  })
}

export function cleanNum(v: number): number | null {
  return Number.isFinite(v) ? v : null
}

/** Linearly fit y = a*x + b (for slope sign / poly initial guesses). */
export function polyfit(x: number[], y: number[], deg: number): number[] {
  // Returns coefficients [b0, b1, ..., b_deg] (lowest power first)
  const A = x.map((xi) => Array.from({ length: deg + 1 }, (_, p) => Math.pow(xi, p)))
  return lstsq(A, y).coef
}

export function linspace(a: number, b: number, n: number): number[] {
  if (n <= 1) return [a]
  const step = (b - a) / (n - 1)
  return Array.from({ length: n }, (_, i) => a + i * step)
}
