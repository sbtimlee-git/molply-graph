"""Global fitting with one parameter shared across data sets.

Prism's "Compare: is <parameter> the same for all data sets?":

* null hypothesis    — the chosen parameter takes ONE value shared by every
  data set; all other parameters are fitted separately per data set;
* alternative        — every data set gets its own complete fit.

The global fit is one least-squares problem over the stacked data, with a
parameter vector [shared, set1 others…, set2 others…, …].
"""
from __future__ import annotations

import warnings

import numpy as np
from scipy import stats
from scipy.optimize import OptimizeWarning, curve_fit

from .fitting import FitError
from .models import Model


def fit_shared_param(model: Model, data: list[tuple[str, np.ndarray, np.ndarray]], param: str,
                     separate: list[dict], *, conf_level: float = 0.95, log_x_grid: bool = False,
                     n_curve: int = 200) -> dict:
    names = list(model.params)
    if param not in names:
        raise ValueError(f"'{param}' is not a parameter of {model.name} ({', '.join(names)})")
    k, m = len(names), len(data)
    si = names.index(param)
    others = [i for i in range(k) if i != si]
    xs = [np.asarray(x, dtype=float) for _, x, _ in data]
    ys = [np.asarray(y, dtype=float) for _, _, y in data]
    x_all, y_all = np.concatenate(xs), np.concatenate(ys)
    bounds = np.cumsum([0] + [len(x) for x in xs])
    n_theta = 1 + (k - 1) * m
    N = len(x_all)
    if N <= n_theta:
        raise FitError(f"Not enough points for a global fit ({N} points, {n_theta} parameters).")

    def unpack(theta, j):
        p = np.empty(k)
        p[si] = theta[0]
        p[others] = theta[1 + j * (k - 1): 1 + (j + 1) * (k - 1)]
        return p

    def f(_x, *theta):
        out = np.empty(N)
        for j in range(m):
            sl = slice(bounds[j], bounds[j + 1])
            out[sl] = model.func(x_all[sl], *unpack(theta, j))
        return out

    sep_vals = [[p["value"] for p in fit["params"]] for fit in separate]
    p0 = [float(np.mean([v[si] for v in sep_vals]))]
    for v in sep_vals:
        p0 += [v[i] for i in others]
    p0 = np.asarray(p0, dtype=float)
    last = None
    for start in (p0, p0 * 1.1 + 1e-3, p0 * 0.9 - 1e-3):
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", OptimizeWarning)
                theta, pcov = curve_fit(f, x_all, y_all, p0=start, maxfev=40000)
            if np.all(np.isfinite(f(x_all, *theta))):
                break
        except (RuntimeError, ValueError) as exc:
            last = exc
    else:
        raise FitError(f"Global fit with shared {param} did not converge: {last}")

    sse = float(np.sum((y_all - f(x_all, *theta)) ** 2))
    dof = N - n_theta
    se = float(np.sqrt(pcov[0, 0])) if np.isfinite(pcov[0, 0]) and pcov[0, 0] >= 0 else float("nan")
    t = float(stats.t.ppf((1 + conf_level) / 2, dof))
    curves = []
    for j, (name, x, _) in enumerate(data):
        lo, hi = float(np.min(x)), float(np.max(x))
        cx = np.geomspace(lo, hi, n_curve) if log_x_grid and lo > 0 else np.linspace(lo, hi, n_curve)
        curves.append({"name": name, "curve_x": cx.tolist(), "curve_y": model.func(cx, *unpack(theta, j)).tolist(),
                       "params": dict(zip(names, unpack(theta, j).tolist()))})
    return {"param": param, "value": float(theta[0]), "se": se, "ci_low": float(theta[0] - t * se),
            "ci_high": float(theta[0] + t * se), "sse": sse, "dof": dof, "n": N, "k": n_theta, "curves": curves}
