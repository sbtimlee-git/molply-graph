// All 16 built-in regression models (exact mirror of molply_graph_core/models.py).
import type { ModelInfo } from '../api'
import { LN2, polyfit } from './math'

export interface ModelDef {
  id: string
  name: string
  equation: string
  params: string[]
  category: string
  note: string
  func: (x: number[], p: number[]) => number[]
  guess: (x: number[], y: number[]) => number[]
  derived?: (p: Record<string, number>) => Record<string, number>
  basis?: (x: number[]) => number[][]
  bounds?: [number[], number[]]
}

function xAtHalf(x: number[], y: number[], level: number): number {
  let bestI = 0
  let bestD = Infinity
  for (let i = 0; i < x.length; i++) {
    const d = Math.abs(y[i] - level)
    if (d < bestD) { bestD = d; bestI = i }
  }
  return x[bestI]
}

function slopeSign(x: number[], y: number[]): number {
  if (x.length < 2) return 1
  const minX = Math.min(...x), maxX = Math.max(...x)
  if (maxX === minX) return 1
  const [, b1] = polyfit(x, y, 1)
  return b1 >= 0 ? 1 : -1
}

function percentile(arr: number[], q: number): number {
  const s = [...arr].sort((a, b) => a - b)
  if (s.length === 0) return 0
  const idx = (q / 100) * (s.length - 1)
  const lo = Math.floor(idx), hi = Math.ceil(idx)
  return s[lo] + (idx - lo) * (s[hi] - s[lo])
}

const INF = Infinity

export const MODELS: Record<string, ModelDef> = Object.fromEntries(
  ([
    // Standard
    {
      id: 'linear', name: 'Linear', equation: 'Y = Slope·X + Intercept',
      params: ['Slope', 'Intercept'], category: 'Standard', note: '',
      func: (x, [s, b]) => x.map((xi) => s * xi + b),
      guess: (x, y) => { const [b0, b1] = polyfit(x, y, 1); return [b1, b0] },
      basis: (x) => x.map((xi) => [xi, 1]),
    },
    {
      id: 'poly2', name: 'Polynomial (2nd order)', equation: 'Y = B0 + B1·X + B2·X²',
      params: ['B0', 'B1', 'B2'], category: 'Standard', note: '',
      func: (x, [b0, b1, b2]) => x.map((xi) => b0 + b1 * xi + b2 * xi * xi),
      guess: (x, y) => polyfit(x, y, 2),
      basis: (x) => x.map((xi) => [1, xi, xi * xi]),
    },
    {
      id: 'poly3', name: 'Polynomial (3rd order)', equation: 'Y = B0 + B1·X + B2·X² + B3·X³',
      params: ['B0', 'B1', 'B2', 'B3'], category: 'Standard', note: '',
      func: (x, [b0, b1, b2, b3]) => x.map((xi) => b0 + b1 * xi + b2 * xi * xi + b3 * xi * xi * xi),
      guess: (x, y) => polyfit(x, y, 3),
      basis: (x) => x.map((xi) => [1, xi, xi * xi, xi * xi * xi]),
    },
    // Dose–response
    {
      id: '4pl', name: 'Sigmoidal 4PL (log[X] vs response, variable slope)',
      equation: 'Y = Bottom + (Top−Bottom)/(1+10^((LogEC50−X)·HillSlope))',
      params: ['Bottom', 'Top', 'LogEC50', 'HillSlope'], category: 'Dose–response',
      note: 'X must be log10(concentration). Use the log10 X transform for raw doses.',
      func: (x, [b, t, ec, h]) => x.map((xi) => b + (t - b) / (1 + Math.pow(10, (ec - xi) * h))),
      guess: (x, y) => {
        const b = Math.min(...y), t = Math.max(...y)
        return [b, t, xAtHalf(x, y, (b + t) / 2), slopeSign(x, y)]
      },
      derived: (p) => ({ EC50: Math.pow(10, p.LogEC50) }),
    },
    {
      id: '4pl_raw', name: 'Sigmoidal 4PL ([X] vs response, variable slope)',
      equation: 'Y = Bottom + (Top−Bottom)/(1+(EC50/X)^HillSlope)',
      params: ['Bottom', 'Top', 'EC50', 'HillSlope'], category: 'Dose–response',
      note: 'X = raw concentration (> 0). Combine with a Log10 X axis in Graph style.',
      func: (x, [b, t, ec, h]) => x.map((xi) => b + (t - b) / (1 + Math.pow(Math.abs(ec) / xi, h))),
      guess: (x, y) => {
        const b = Math.min(...y), t = Math.max(...y)
        const px: number[] = [], py: number[] = []
        for (let i = 0; i < x.length; i++) if (x[i] > 0) { px.push(x[i]); py.push(y[i]) }
        const ec = px.length ? xAtHalf(px, py, (b + t) / 2) : 1
        const s = px.length > 1 ? slopeSign(px.map((v) => Math.log10(v)), py) : 1
        return [b, t, ec || 1, s]
      },
      derived: (p) => (p.EC50 > 0 ? { LogEC50: Math.log10(p.EC50) } : {}),
    },
    {
      id: 'inhibitor_ic50', name: 'log[Inhibitor] vs response (variable slope, IC50)',
      equation: 'Y = Bottom + (Top−Bottom)/(1+10^((X−LogIC50)·HillSlope))',
      params: ['Bottom', 'Top', 'LogIC50', 'HillSlope'], category: 'Dose–response',
      note: 'X must be log10(inhibitor concentration). Positive HillSlope = decreasing curve.',
      func: (x, [b, t, ic, h]) => x.map((xi) => b + (t - b) / (1 + Math.pow(10, (xi - ic) * h))),
      guess: (x, y) => {
        const b = Math.min(...y), t = Math.max(...y)
        return [b, t, xAtHalf(x, y, (b + t) / 2), 1]
      },
      derived: (p) => ({ IC50: Math.pow(10, p.LogIC50) }),
    },
    {
      id: 'biphasic', name: 'Biphasic dose–response (log[X] vs response)',
      equation: 'Y = Bottom + (Top−Bottom)·[Frac/(1+10^((LogEC50_1−X)·nH1)) + (1−Frac)/(1+10^((LogEC50_2−X)·nH2))]',
      params: ['Bottom', 'Top', 'Frac', 'LogEC50_1', 'LogEC50_2', 'nH1', 'nH2'], category: 'Dose–response',
      note: 'Two-phase sigmoidal response. Needs at least 8 data points across both transitions.',
      func: (x, [b, t, f, ec1, ec2, h1, h2]) => x.map((xi) => {
        const p1 = f / (1 + Math.pow(10, (ec1 - xi) * h1))
        const p2 = (1 - f) / (1 + Math.pow(10, (ec2 - xi) * h2))
        return b + (t - b) * (p1 + p2)
      }),
      guess: (x, y) => {
        const b = Math.min(...y), t = Math.max(...y), s = slopeSign(x, y)
        return [b, t, 0.5, percentile(x, 30), percentile(x, 70), s, s]
      },
      derived: (p) => ({ EC50_1: Math.pow(10, p.LogEC50_1), EC50_2: Math.pow(10, p.LogEC50_2) }),
      bounds: [[-INF, -INF, 0.01, -INF, -INF, -INF, -INF], [INF, INF, 0.99, INF, INF, INF, INF]],
    },
    // Receptor binding
    {
      id: 'binding_one_site', name: 'One site — Specific binding (Saturation)',
      equation: 'Y = Bmax·X/(Kd + X)',
      params: ['Bmax', 'Kd'], category: 'Receptor binding',
      note: 'X = radioligand concentration (≥ 0). Bmax = maximum specific binding, Kd = equilibrium dissociation constant.',
      func: (x, [bmax, kd]) => x.map((xi) => bmax * xi / (kd + xi)),
      guess: (x, y) => {
        const bmax = Math.max(Math.max(...y), 1e-6)
        const kd = Math.abs(xAtHalf(x, y, bmax / 2)) || Math.abs(percentile(x, 50)) || 1
        return [bmax, Math.max(kd, 1e-9)]
      },
      bounds: [[0, 1e-12], [INF, INF]],
    },
    {
      id: 'binding_total_ns', name: 'One site — Total and nonspecific binding',
      equation: 'Y = Bmax·X/(Kd + X) + NS·X + Background',
      params: ['Bmax', 'Kd', 'NS', 'Background'], category: 'Receptor binding',
      note: 'Fits total binding (specific hyperbola + linear nonspecific NS·X + Background).',
      func: (x, [bmax, kd, ns, bg]) => x.map((xi) => bmax * xi / (kd + xi) + ns * xi + bg),
      guess: (x, y) => {
        const ord = x.map((v, i) => ({ x: v, y: y[i] })).sort((a, b) => a.x - b.x)
        const xs = ord.map((o) => o.x), ys = ord.map((o) => o.y)
        const bg = xs[0] === 0 ? ys[0] : Math.max(0, Math.min(...ys))
        const tail = Math.max(2, Math.floor(xs.length / 3))
        const tx = xs.slice(-tail), ty = ys.slice(-tail)
        const ns = Math.max(...tx) > Math.min(...tx) ? Math.max(0, polyfit(tx, ty, 1)[1]) : 0
        const spec = ys.map((yi, i) => yi - ns * xs[i] - bg)
        const bmax = Math.max(Math.max(...spec), (Math.max(...ys) - Math.min(...ys)) * 0.5, 1e-6)
        const posX = xs.filter((v) => v > 0)
        const kd = Math.abs(xAtHalf(xs, spec, bmax / 2)) || (posX.length ? percentile(posX, 50) : 1)
        return [bmax, Math.max(kd, 1e-9), ns, bg]
      },
      bounds: [[0, 1e-12, 0, -INF], [INF, INF, INF, INF]],
    },
    {
      id: 'binding_comp_1', name: 'Competitive binding — One site (Fit logIC50)',
      equation: 'Y = Bottom + (Top−Bottom)/(1+10^(X−LogIC50))',
      params: ['Bottom', 'Top', 'LogIC50'], category: 'Receptor binding',
      note: 'X = log10(competitor concentration). Assumes standard Hill slope of −1.',
      func: (x, [b, t, ic]) => x.map((xi) => b + (t - b) / (1 + Math.pow(10, xi - ic))),
      guess: (x, y) => { const b = Math.min(...y), t = Math.max(...y); return [b, t, xAtHalf(x, y, (b + t) / 2)] },
      derived: (p) => ({ IC50: Math.pow(10, p.LogIC50) }),
    },
    {
      id: 'binding_comp_2', name: 'Competitive binding — Two sites (Fit logIC50)',
      equation: 'Y = Bottom + (Top−Bottom)·[FracHigh/(1+10^(X−LogIC50_Hi)) + (1−FracHigh)/(1+10^(X−LogIC50_Lo))]',
      params: ['Bottom', 'Top', 'FracHigh', 'LogIC50_Hi', 'LogIC50_Lo'], category: 'Receptor binding',
      note: 'X = log10(competitor concentration). Two independent binding sites with high/low affinity.',
      func: (x, [b, t, fh, hi, lo]) => x.map((xi) =>
        b + (t - b) * (fh / (1 + Math.pow(10, xi - hi)) + (1 - fh) / (1 + Math.pow(10, xi - lo)))),
      guess: (x, y) => [Math.min(...y), Math.max(...y), 0.5, percentile(x, 30), percentile(x, 70)],
      derived: (p) => ({ IC50_Hi: Math.pow(10, p.LogIC50_Hi), IC50_Lo: Math.pow(10, p.LogIC50_Lo) }),
      bounds: [[-INF, -INF, 0.01, -INF, -INF], [INF, INF, 0.99, INF, INF]],
    },
    // Enzyme kinetics
    {
      id: 'michaelis_menten', name: 'Michaelis–Menten', equation: 'Y = Vmax·X/(Km + X)',
      params: ['Vmax', 'Km'], category: 'Enzyme kinetics', note: '',
      func: (x, [vmax, km]) => x.map((xi) => vmax * xi / (km + xi)),
      guess: (x, y) => {
        const vmax = Math.max(...y)
        const km = xAtHalf(x, y, vmax / 2) || percentile(x, 50) || 1
        return [vmax, Math.abs(km)]
      },
    },
    {
      id: 'substrate_inhibition', name: 'Substrate inhibition', equation: 'Y = Vmax·X/(Km + X·(1 + X/Ki))',
      params: ['Vmax', 'Km', 'Ki'], category: 'Enzyme kinetics',
      note: 'X = substrate concentration (≥ 0). Captures velocity drop at high [S] via Ki.',
      func: (x, [vmax, km, ki]) => x.map((xi) => vmax * xi / (km + xi * (1 + xi / ki))),
      guess: (x, y) => {
        let peakI = 0
        for (let i = 1; i < y.length; i++) if (y[i] > y[peakI]) peakI = i
        const xPeak = x[peakI]
        const vmax = Math.max(y[peakI] * 1.5, 1e-6)
        const lx: number[] = [], ly: number[] = []
        for (let i = 0; i < x.length; i++) if (x[i] <= xPeak) { lx.push(x[i]); ly.push(y[i]) }
        const km = lx.length >= 2 ? Math.abs(xAtHalf(lx, ly, y[peakI] / 2)) : Math.max(xPeak * 0.25, 1e-6)
        const ki = Math.max(xPeak * 2, Math.max(...x) * 0.5, 1e-6)
        return [vmax, Math.max(km, 1e-9), Math.max(ki, 1e-9)]
      },
      bounds: [[0, 1e-12, 1e-12], [INF, INF, INF]],
    },
    {
      id: 'allosteric_sigmoidal', name: 'Allosteric sigmoidal (Hill kinetics)', equation: 'Y = Vmax·X^h/(Khalf^h + X^h)',
      params: ['Vmax', 'Khalf', 'h'], category: 'Enzyme kinetics',
      note: 'X = substrate concentration (≥ 0). Cooperative enzyme kinetics with Hill coefficient h.',
      func: (x, [vmax, kh, h]) => {
        const kp = Math.pow(Math.max(kh, 1e-12), h)
        return x.map((xi) => {
          const xp = Math.pow(Math.max(xi, 0), h)
          return vmax * xp / (kp + xp)
        })
      },
      guess: (x, y) => {
        const vmax = Math.max(Math.max(...y), 1e-6)
        const px: number[] = [], py: number[] = []
        for (let i = 0; i < x.length; i++) if (x[i] > 0) { px.push(x[i]); py.push(y[i]) }
        const kh = px.length ? Math.abs(xAtHalf(px, py, vmax / 2)) : 1
        return [vmax, Math.max(kh, 1e-9), 2]
      },
      derived: (p) => (p.Khalf > 0 ? { Kprime: Math.pow(p.Khalf, p.h) } : {}),
      bounds: [[0, 1e-12, 0.05], [INF, INF, 20]],
    },
    // Exponential
    {
      id: 'exp_growth', name: 'Exponential growth', equation: 'Y = Y0·exp(K·X)',
      params: ['Y0', 'K'], category: 'Exponential', note: '',
      func: (x, [y0, k]) => x.map((xi) => y0 * Math.exp(k * xi)),
      guess: (x, y) => {
        const px: number[] = [], ly: number[] = []
        for (let i = 0; i < x.length; i++) if (y[i] > 0) { px.push(x[i]); ly.push(Math.log(y[i])) }
        if (px.length >= 2 && Math.max(...px) > Math.min(...px)) {
          const [lnY0, k] = polyfit(px, ly, 1)
          return [Math.exp(lnY0), k]
        }
        let minI = 0
        for (let i = 1; i < x.length; i++) if (x[i] < x[minI]) minI = i
        return [y[minI] || 1, 0.1]
      },
      derived: (p) => (p.K ? { DoublingTime: LN2 / p.K } : {}),
    },
    {
      id: 'one_phase_decay', name: 'One-phase decay', equation: 'Y = (Y0−Plateau)·exp(−K·X) + Plateau',
      params: ['Y0', 'Plateau', 'K'], category: 'Exponential', note: '',
      func: (x, [y0, plat, k]) => x.map((xi) => (y0 - plat) * Math.exp(-k * xi) + plat),
      guess: (x, y) => {
        const ord = x.map((v, i) => ({ x: v, y: y[i] })).sort((a, b) => a.x - b.x)
        const span = (ord[ord.length - 1].x - ord[0].x) || 1
        return [ord[0].y, ord[ord.length - 1].y, 3 / span]
      },
      derived: (p) => (p.K ? { HalfLife: LN2 / p.K } : {}),
    },
  ] as ModelDef[]).map((m) => [m.id, m]),
)

export function getModel(id: string): ModelDef {
  const m = MODELS[id]
  if (!m) throw new Error(`Unknown model '${id}'`)
  return m
}

export function listModels(): ModelInfo[] {
  return Object.values(MODELS).map((m) => ({
    id: m.id,
    name: m.name,
    equation: m.equation,
    params: [...m.params],
    note: m.note,
    category: m.category,
  }))
}
