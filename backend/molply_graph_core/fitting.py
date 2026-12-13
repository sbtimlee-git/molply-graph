"""Nonlinear least-squares fitting with Prism-style result statistics."""
from __future__ import annotations

import warnings
from dataclasses import asdict, dataclass, field

import numpy as np
from scipy import stats
from scipy.optimize import OptimizeWarning, curve_fit

from .models import Model, get_model


class FitError(Exception):
    """Raised when a model cannot be fitted to the data."""


@dataclass
class ParamEstimate:
    name: str
    value: float
    se: float
    ci_low: float
    ci_high: float


@dataclass
class FitResult:
    model_id: str
    equation: str
    params: list[ParamEstimate]
    derived: dict[str, float]
    r_squared: float
    sse: float
    sy_x: float
    n: int
    dof: int
    conf_level: float
    curve_x: list[float]
    curve_y: list[float]
    conf_low: list[float]
    conf_high: list[float]
    pred_low: list[float]
    pred_high: list[float]
    resid_x: list[float] = field(default_factory=list)
    resid_y: list[float] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return _clean(asdict(self))


def _clean(obj):
    """Replace NaN/inf with None so the result is valid JSON."""
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_clean(v) for v in obj]
    if isinstance(obj, float) and not np.isfinite(obj):
        return None
    return obj


def _jacobian(func, x: np.ndarray, p: np.ndarray) -> np.ndarray:
    """Numerical d f(x; p) / d p via central differences, shape (len(x), len(p))."""
    J = np.empty((len(x), len(p)))
    for j in range(len(p)):
        h = 1e-6 * max(abs(p[j]), 1.0)
        up, dn = p.copy(), p.copy()
        up[j] += h
        dn[j] -= h
        J[:, j] = (func(x, *up) - func(x, *dn)) / (2 * h)
    return J


def fit_model(
    model_id: str | Model,
    x,
    y,
    *,
    conf_level: float = 0.95,
    n_curve: int = 200,
    x_range: tuple[float, float] | None = None,
    log_x_grid: bool = False,
) -> FitResult:
    model = model_id if isinstance(model_id, Model) else get_model(model_id)
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]

    k, n = len(model.params), len(x)
    if n <= k:
        raise FitError(f"{model.name} needs more than {k} data points (got {n}).")

    notes: list[str] = []
    if model.basis is not None:
        # Linear-in-parameters model: exact least squares, covariance s²(AᵀA)⁻¹.
        A = model.basis(x)
        popt, *_ = np.linalg.lstsq(A, y, rcond=None)
        s2 = float(np.sum((y - A @ popt) ** 2)) / (n - k)
        try:
            pcov = s2 * np.linalg.inv(A.T @ A)
        except np.linalg.LinAlgError:
            pcov = np.full((k, k), np.inf)
            notes.append("Design matrix is singular (X values not distinct enough).")
    else:
        p0 = np.asarray(model.guess(x, y), dtype=float)
        # Retry from rescaled starting values if the first attempt fails
        # (matters most for user-defined equations with naive guesses).
        starts = [p0] + [p0 * f for f in (0.1, 10.0, -1.0)] + [p0 + 1.0]
        bounds = model.bounds
        if bounds is not None:
            lo_b = np.asarray(bounds[0], dtype=float)
            hi_b = np.asarray(bounds[1], dtype=float)
            eps = 1e-9
            starts = [
                np.clip(s, np.where(np.isfinite(lo_b), lo_b + eps, -np.inf),
                        np.where(np.isfinite(hi_b), hi_b - eps, np.inf))
                for s in starts
            ]
        last_exc: Exception | None = None
        for start in starts:
            try:
                with warnings.catch_warnings(record=True) as caught:
                    warnings.simplefilter("always")
                    kw = {"bounds": bounds} if bounds is not None else {}
                    popt, pcov = curve_fit(model.func, x, y, p0=start, maxfev=30000, **kw)
                if not np.all(np.isfinite(model.func(x, *popt))):
                    raise ValueError("model is not finite at the best-fit values")
                if any(issubclass(w.category, OptimizeWarning) for w in caught):
                    notes.append("Parameter covariance could not be estimated (ambiguous fit).")
                break
            except (RuntimeError, ValueError, FloatingPointError, ZeroDivisionError, OverflowError) as exc:
                last_exc = exc
        else:
            raise FitError(f"{model.name} fit did not converge: {last_exc}") from last_exc

    resid = y - model.func(x, *popt)
    sse = float(np.sum(resid**2))
    dof = n - k
    sy_x = float(np.sqrt(sse / dof))
    sst = float(np.sum((y - y.mean()) ** 2))
    r2 = 1.0 - sse / sst if sst > 0 else float("nan")

    se = np.sqrt(np.clip(np.diag(pcov), 0, None))
    t = float(stats.t.ppf((1 + conf_level) / 2, dof))
    params = [
        ParamEstimate(name, float(v), float(s), float(v - t * s), float(v + t * s))
        for name, v, s in zip(model.params, popt, se)
    ]
    pdict = {p.name: p.value for p in params}
    derived = {key: float(val) for key, val in (model.derived(pdict) if model.derived else {}).items()}

    lo, hi = x_range if x_range else (float(x.min()), float(x.max()))
    # On a log X axis, space the curve points logarithmically so it stays smooth.
    cx = np.geomspace(lo, hi, n_curve) if log_x_grid and lo > 0 else np.linspace(lo, hi, n_curve)
    cy = model.func(cx, *popt)
    if np.all(np.isfinite(pcov)):
        J = _jacobian(model.func, cx, popt)
        var = np.einsum("ij,jk,ik->i", J, pcov, J).clip(min=0)
        conf = t * np.sqrt(var)
        pred = t * np.sqrt(var + sy_x**2)
    else:
        conf = pred = np.full_like(cx, np.nan)

    return FitResult(
        model_id=model.id, equation=model.equation, params=params, derived=derived,
        r_squared=float(r2), sse=sse, sy_x=sy_x, n=n, dof=dof, conf_level=conf_level,
        curve_x=cx.tolist(), curve_y=cy.tolist(),
        conf_low=(cy - conf).tolist(), conf_high=(cy + conf).tolist(),
        pred_low=(cy - pred).tolist(), pred_high=(cy + pred).tolist(),
        resid_x=x.tolist(), resid_y=resid.tolist(),
        warnings=notes,
    )
