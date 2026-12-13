"""Curve models used for trendline fitting.

Every model is a pure function ``f(x, *params)`` plus an automatic initial
guess. Good initial guesses matter far more than the optimizer itself for
nonlinear models such as the 4PL sigmoid.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

import numpy as np

LN2 = float(np.log(2.0))


@dataclass(frozen=True)
class Model:
    id: str
    name: str
    equation: str
    params: tuple[str, ...]
    func: Callable[..., np.ndarray]
    guess: Callable[[np.ndarray, np.ndarray], list[float]]
    derived: Callable[[dict[str, float]], dict[str, float]] | None = None
    note: str = ""
    # For models linear in their parameters: design matrix (n x k). Solved
    # exactly by linear least squares instead of iterative curve_fit.
    basis: Callable[[np.ndarray], np.ndarray] | None = None
    # Optional (lower, upper) bounds passed to scipy.optimize.curve_fit.
    bounds: tuple[tuple[float, ...], tuple[float, ...]] | None = None
    category: str = "Standard"


# ---------------------------------------------------------------- helpers
def _x_at_half(x: np.ndarray, y: np.ndarray, level: float) -> float:
    """X whose (sorted) Y is closest to ``level``."""
    order = np.argsort(x)
    xs, ys = x[order], y[order]
    return float(xs[int(np.argmin(np.abs(ys - level)))])


def _slope_sign(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 2 or np.ptp(x) == 0:
        return 1.0
    return 1.0 if np.polyfit(x, y, 1)[0] >= 0 else -1.0


def _poly_guess(deg: int):
    def g(x: np.ndarray, y: np.ndarray) -> list[float]:
        # polyfit returns highest power first; our params are lowest first
        return list(np.polyfit(x, y, deg)[::-1])

    return g


# ---------------------------------------------------------------- functions
def linear(x, slope, intercept):
    return slope * x + intercept


def poly2(x, b0, b1, b2):
    return b0 + b1 * x + b2 * x**2


def poly3(x, b0, b1, b2, b3):
    return b0 + b1 * x + b2 * x**2 + b3 * x**3


def four_pl(x, bottom, top, log_ec50, hill):
    return bottom + (top - bottom) / (1.0 + 10.0 ** ((log_ec50 - x) * hill))


def _four_pl_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    return [bottom, top, _x_at_half(x, y, (bottom + top) / 2), _slope_sign(x, y)]


def four_pl_raw(x, bottom, top, ec50, hill):
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        return bottom + (top - bottom) / (1.0 + (np.abs(ec50) / x) ** hill)


def _four_pl_raw_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    pos = x > 0
    ec50 = _x_at_half(x[pos], y[pos], (bottom + top) / 2) if pos.any() else 1.0
    return [bottom, top, ec50 or 1.0, _slope_sign(np.log10(x[pos]), y[pos]) if pos.sum() > 1 else 1.0]


def biphasic(x, bottom, top, frac, log_ec50_1, log_ec50_2, nh1, nh2):
    with np.errstate(over="ignore"):
        p1 = frac / (1.0 + 10.0 ** ((log_ec50_1 - x) * nh1))
        p2 = (1.0 - frac) / (1.0 + 10.0 ** ((log_ec50_2 - x) * nh2))
        return bottom + (top - bottom) * (p1 + p2)


def _biphasic_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    s = _slope_sign(x, y)
    q1 = float(np.percentile(x, 30))
    q3 = float(np.percentile(x, 70))
    return [bottom, top, 0.5, q1, q3, s, s]


def binding_one_site(x, bmax, kd):
    return bmax * x / (kd + x)


def _binding_one_site_guess(x, y):
    bmax = max(float(np.max(y)), 1e-6)
    kd = abs(_x_at_half(x, y, bmax / 2)) or abs(float(np.median(x))) or 1.0
    return [bmax, max(kd, 1e-9)]


def binding_total_ns(x, bmax, kd, ns, background):
    return bmax * x / (kd + x) + ns * x + background


def _binding_total_ns_guess(x, y):
    order = np.argsort(x)
    xs, ys = x[order], y[order]
    bg = float(ys[0]) if xs[0] == 0 else max(0.0, float(np.min(ys)))
    # Estimate nonspecific slope from the top 30% of X if available
    tail = max(2, len(xs) // 3)
    ns = float(np.polyfit(xs[-tail:], ys[-tail:], 1)[0]) if np.ptp(xs[-tail:]) > 0 else 0.0
    ns = max(ns, 0.0)
    spec = ys - ns * xs - bg
    bmax = max(float(np.max(spec)), float(np.ptp(ys)) * 0.5, 1e-6)
    kd = abs(_x_at_half(xs, spec, bmax / 2)) or float(np.median(xs[xs > 0])) if (xs > 0).any() else 1.0
    return [bmax, max(kd, 1e-9), ns, bg]


def binding_comp_1(x, bottom, top, log_ic50):
    with np.errstate(over="ignore"):
        return bottom + (top - bottom) / (1.0 + 10.0 ** (x - log_ic50))


def _binding_comp_1_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    return [bottom, top, _x_at_half(x, y, (bottom + top) / 2)]


def binding_comp_2(x, bottom, top, frac_high, log_ic50_hi, log_ic50_lo):
    with np.errstate(over="ignore"):
        hi = frac_high / (1.0 + 10.0 ** (x - log_ic50_hi))
        lo = (1.0 - frac_high) / (1.0 + 10.0 ** (x - log_ic50_lo))
        return bottom + (top - bottom) * (hi + lo)


def _binding_comp_2_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    return [bottom, top, 0.5, float(np.percentile(x, 30)), float(np.percentile(x, 70))]


def inhibitor_ic50(x, bottom, top, log_ic50, hill):
    with np.errstate(over="ignore"):
        return bottom + (top - bottom) / (1.0 + 10.0 ** ((x - log_ic50) * hill))


def _inhibitor_ic50_guess(x, y):
    bottom, top = float(np.min(y)), float(np.max(y))
    return [bottom, top, _x_at_half(x, y, (bottom + top) / 2), 1.0]


def exp_growth(x, y0, k):
    return y0 * np.exp(k * x)


def _exp_growth_guess(x, y):
    pos = y > 0
    if pos.sum() >= 2 and np.ptp(x[pos]) > 0:
        k, ln_y0 = np.polyfit(x[pos], np.log(y[pos]), 1)
        return [float(np.exp(ln_y0)), float(k)]
    return [float(y[np.argmin(x)]) or 1.0, 0.1]


def one_phase_decay(x, y0, plateau, k):
    return (y0 - plateau) * np.exp(-k * x) + plateau


def _decay_guess(x, y):
    order = np.argsort(x)
    y0, plateau = float(y[order][0]), float(y[order][-1])
    span = float(np.ptp(x)) or 1.0
    return [y0, plateau, 3.0 / span]


def michaelis_menten(x, vmax, km):
    return vmax * x / (km + x)


def _mm_guess(x, y):
    vmax = float(np.max(y))
    km = _x_at_half(x, y, vmax / 2) or float(np.median(x)) or 1.0
    return [vmax, abs(km)]


def substrate_inhibition(x, vmax, km, ki):
    return vmax * x / (km + x * (1.0 + x / ki))


def _sub_inhib_guess(x, y):
    peak_i = int(np.argmax(y))
    x_peak = float(x[peak_i])
    vmax = max(float(y[peak_i]) * 1.5, 1e-6)
    left = x <= x_peak
    km = abs(_x_at_half(x[left], y[left], float(y[peak_i]) / 2)) if left.sum() >= 2 else max(x_peak * 0.25, 1e-6)
    ki = max(x_peak * 2.0, float(np.max(x)) * 0.5, 1e-6)
    return [vmax, max(km, 1e-9), max(ki, 1e-9)]


def allosteric_sigmoidal(x, vmax, khalf, h):
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        xp = np.power(np.maximum(x, 0.0), h)
        kp = np.power(max(khalf, 1e-12), h)
        return vmax * xp / (kp + xp)


def _allosteric_guess(x, y):
    vmax = max(float(np.max(y)), 1e-6)
    pos = x > 0
    khalf = abs(_x_at_half(x[pos], y[pos], vmax / 2)) if pos.any() else 1.0
    return [vmax, max(khalf, 1e-9), 2.0]


INF = float("inf")


# ---------------------------------------------------------------- registry
MODELS: dict[str, Model] = {
    m.id: m
    for m in [
        # Standard
        Model("linear", "Linear", "Y = Slope·X + Intercept",
              ("Slope", "Intercept"), linear, _poly_guess(1),
              basis=lambda x: np.column_stack([x, np.ones_like(x)]),
              category="Standard"),
        Model("poly2", "Polynomial (2nd order)", "Y = B0 + B1·X + B2·X²",
              ("B0", "B1", "B2"), poly2, _poly_guess(2),
              basis=lambda x: np.vander(x, 3, increasing=True),
              category="Standard"),
        Model("poly3", "Polynomial (3rd order)", "Y = B0 + B1·X + B2·X² + B3·X³",
              ("B0", "B1", "B2", "B3"), poly3, _poly_guess(3),
              basis=lambda x: np.vander(x, 4, increasing=True),
              category="Standard"),
        # Dose–response
        Model("4pl", "Sigmoidal 4PL (log[X] vs response, variable slope)",
              "Y = Bottom + (Top−Bottom)/(1+10^((LogEC50−X)·HillSlope))",
              ("Bottom", "Top", "LogEC50", "HillSlope"), four_pl, _four_pl_guess,
              derived=lambda p: {"EC50": 10.0 ** p["LogEC50"]},
              note="X must be log10(concentration). Use the log10 X transform for raw doses.",
              category="Dose–response"),
        Model("4pl_raw", "Sigmoidal 4PL ([X] vs response, variable slope)",
              "Y = Bottom + (Top−Bottom)/(1+(EC50/X)^HillSlope)",
              ("Bottom", "Top", "EC50", "HillSlope"), four_pl_raw, _four_pl_raw_guess,
              derived=lambda p: {"LogEC50": float(np.log10(p["EC50"]))} if p["EC50"] > 0 else {},
              note="X = raw concentration (> 0). Combine with a Log10 X axis in Graph style.",
              category="Dose–response"),
        Model("inhibitor_ic50", "log[Inhibitor] vs response (variable slope, IC50)",
              "Y = Bottom + (Top−Bottom)/(1+10^((X−LogIC50)·HillSlope))",
              ("Bottom", "Top", "LogIC50", "HillSlope"), inhibitor_ic50, _inhibitor_ic50_guess,
              derived=lambda p: {"IC50": 10.0 ** p["LogIC50"]},
              note="X must be log10(inhibitor concentration). Positive HillSlope = decreasing curve.",
              category="Dose–response"),
        Model("biphasic", "Biphasic dose–response (log[X] vs response)",
              "Y = Bottom + (Top−Bottom)·[Frac/(1+10^((LogEC50_1−X)·nH1)) + (1−Frac)/(1+10^((LogEC50_2−X)·nH2))]",
              ("Bottom", "Top", "Frac", "LogEC50_1", "LogEC50_2", "nH1", "nH2"), biphasic, _biphasic_guess,
              derived=lambda p: {"EC50_1": 10.0 ** p["LogEC50_1"], "EC50_2": 10.0 ** p["LogEC50_2"]},
              bounds=((-INF, -INF, 0.01, -INF, -INF, -INF, -INF), (INF, INF, 0.99, INF, INF, INF, INF)),
              note="Two-phase sigmoidal response. Needs at least 8 data points across both transitions.",
              category="Dose–response"),
        # Receptor binding
        Model("binding_one_site", "One site — Specific binding (Saturation)",
              "Y = Bmax·X/(Kd + X)",
              ("Bmax", "Kd"), binding_one_site, _binding_one_site_guess,
              bounds=((0.0, 1e-12), (INF, INF)),
              note="X = radioligand concentration (≥ 0). Bmax = maximum specific binding, Kd = equilibrium dissociation constant.",
              category="Receptor binding"),
        Model("binding_total_ns", "One site — Total and nonspecific binding",
              "Y = Bmax·X/(Kd + X) + NS·X + Background",
              ("Bmax", "Kd", "NS", "Background"), binding_total_ns, _binding_total_ns_guess,
              bounds=((0.0, 1e-12, 0.0, -INF), (INF, INF, INF, INF)),
              note="Fits total binding (specific hyperbola + linear nonspecific NS·X + Background).",
              category="Receptor binding"),
        Model("binding_comp_1", "Competitive binding — One site (Fit logIC50)",
              "Y = Bottom + (Top−Bottom)/(1+10^(X−LogIC50))",
              ("Bottom", "Top", "LogIC50"), binding_comp_1, _binding_comp_1_guess,
              derived=lambda p: {"IC50": 10.0 ** p["LogIC50"]},
              note="X = log10(competitor concentration). Assumes standard Hill slope of −1.",
              category="Receptor binding"),
        Model("binding_comp_2", "Competitive binding — Two sites (Fit logIC50)",
              "Y = Bottom + (Top−Bottom)·[FracHigh/(1+10^(X−LogIC50_Hi)) + (1−FracHigh)/(1+10^(X−LogIC50_Lo))]",
              ("Bottom", "Top", "FracHigh", "LogIC50_Hi", "LogIC50_Lo"), binding_comp_2, _binding_comp_2_guess,
              derived=lambda p: {"IC50_Hi": 10.0 ** p["LogIC50_Hi"], "IC50_Lo": 10.0 ** p["LogIC50_Lo"]},
              bounds=((-INF, -INF, 0.01, -INF, -INF), (INF, INF, 0.99, INF, INF)),
              note="X = log10(competitor concentration). Two independent binding sites with high/low affinity.",
              category="Receptor binding"),
        # Enzyme kinetics & inhibition
        Model("michaelis_menten", "Michaelis–Menten",
              "Y = Vmax·X/(Km + X)",
              ("Vmax", "Km"), michaelis_menten, _mm_guess,
              category="Enzyme kinetics"),
        Model("substrate_inhibition", "Substrate inhibition",
              "Y = Vmax·X/(Km + X·(1 + X/Ki))",
              ("Vmax", "Km", "Ki"), substrate_inhibition, _sub_inhib_guess,
              bounds=((0.0, 1e-12, 1e-12), (INF, INF, INF)),
              note="X = substrate concentration (≥ 0). Captures velocity drop at high [S] via Ki.",
              category="Enzyme kinetics"),
        Model("allosteric_sigmoidal", "Allosteric sigmoidal (Hill kinetics)",
              "Y = Vmax·X^h/(Khalf^h + X^h)",
              ("Vmax", "Khalf", "h"), allosteric_sigmoidal, _allosteric_guess,
              derived=lambda p: {"Kprime": p["Khalf"] ** p["h"]} if p["Khalf"] > 0 else {},
              bounds=((0.0, 1e-12, 0.05), (INF, INF, 20.0)),
              note="X = substrate concentration (≥ 0). Cooperative enzyme kinetics with Hill coefficient h.",
              category="Enzyme kinetics"),
        # Exponential
        Model("exp_growth", "Exponential growth", "Y = Y0·exp(K·X)",
              ("Y0", "K"), exp_growth, _exp_growth_guess,
              derived=lambda p: {"DoublingTime": LN2 / p["K"]} if p["K"] else {},
              category="Exponential"),
        Model("one_phase_decay", "One-phase decay", "Y = (Y0−Plateau)·exp(−K·X) + Plateau",
              ("Y0", "Plateau", "K"), one_phase_decay, _decay_guess,
              derived=lambda p: {"HalfLife": LN2 / p["K"]} if p["K"] else {},
              category="Exponential"),
    ]
}


def get_model(model_id: str) -> Model:
    try:
        return MODELS[model_id]
    except KeyError as exc:
        raise ValueError(f"Unknown model '{model_id}'. Available: {', '.join(MODELS)}") from exc


def list_models() -> list[dict]:
    return [
        {"id": m.id, "name": m.name, "equation": m.equation,
         "params": list(m.params), "note": m.note, "category": m.category}
        for m in MODELS.values()
    ]

