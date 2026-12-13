"""XY analysis pipeline: replicates or summary data -> summary -> fit. UI-agnostic."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .data import flatten_points, summarize_replicates, transform_x
from .compare import compare_param, compare_shared, compare_two
from .custom import custom_model
from .fitting import FitError, _clean, fit_model
from .globalfit import fit_shared_param
from .models import Model, get_model


@dataclass
class SeriesInput:
    """One data set. Provide EITHER raw replicates ``Y`` OR summary data.

    * Replicates: ``Y`` = rows x replicates (None = empty/excluded).
    * Summary:    ``mean`` + (``sd`` or ``sem``) + ``n`` per row
      (Prism's "Enter mean, SD/SEM and N" table formats).
    """

    name: str
    Y: list[list[float | None]] | None = None
    mean: list[float | None] | None = None
    sd: list[float | None] | None = None
    sem: list[float | None] | None = None
    n: list[float | None] | None = None


@dataclass
class XYAnalysisRequest:
    x: list[float | None]
    series: list[SeriesInput]
    model: str = "none"  # "none" = plot data only
    x_transform: str = "none"
    error: str = "sem"  # "sd" | "sem" | "none"
    x_scale: str = "linear"  # "linear" | "log" (affects curve sampling only)
    conf_level: float = 0.95
    extra: dict = field(default_factory=dict)
    # User-defined equation (used when model or compare_model == "custom").
    custom_equation: str = ""
    custom_initial: dict = field(default_factory=dict)
    # "none" | "models" (model vs compare_model, per data set) |
    # "shared" (one curve for all data sets vs separate curves)
    compare: str = "none"  # also "param": is <compare_param> the same for all data sets?
    compare_model: str = "none"
    compare_param: str = ""


def _arr(values, length: int | None = None) -> np.ndarray:
    if values is None:
        return np.full(length or 0, np.nan)
    return np.array([np.nan if v is None else v for v in values], dtype=float)


def _summary_from_stats(s: SeriesInput, rows: int) -> dict[str, np.ndarray]:
    mean = _arr(s.mean, rows)
    n = _arr(s.n, rows)
    if s.sd is not None:
        sd = _arr(s.sd, rows)
    elif s.sem is not None:
        sd = _arr(s.sem, rows) * np.sqrt(n)
    else:
        sd = np.full(rows, np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        sem = sd / np.sqrt(n)
    return {"mean": mean, "sd": sd, "sem": sem, "n": n}


def resolve_model(model_id: str, req: XYAnalysisRequest) -> Model:
    if model_id == "custom":
        return custom_model(req.custom_equation, req.custom_initial)
    return get_model(model_id)


def run_xy_analysis(req: XYAnalysisRequest) -> dict:
    x = transform_x(_arr(req.x), req.x_transform)
    rows = len(x)
    out_series = []
    model = resolve_model(req.model, req) if req.model != "none" else None
    alt = None
    if req.compare == "models" and req.compare_model not in ("none", "", req.model) and model is not None:
        alt = resolve_model(req.compare_model, req)
    pooled_x: list[np.ndarray] = []
    pooled_y: list[np.ndarray] = []
    pooled_names: list[str] = []
    fit_kw = {"conf_level": req.conf_level, "log_x_grid": req.x_scale == "log"}
    for s in req.series:
        if s.mean is not None:
            summ = _summary_from_stats(s, rows)
            ok = np.isfinite(x) & np.isfinite(summ["mean"])
            xs, ys = x[ok], summ["mean"][ok]  # summary data: fit the means
        else:
            Y = np.array([[np.nan if v is None else v for v in row] for row in (s.Y or [])], dtype=float)
            if Y.ndim == 1:
                Y = Y.reshape(rows, -1) if Y.size else np.full((rows, 1), np.nan)
            summ = summarize_replicates(Y)
            xs, ys = flatten_points(x, Y)  # replicates: fit every point (Prism default)
        err = summ[req.error] if req.error in ("sd", "sem") else np.full(rows, np.nan)
        entry = {
            "name": s.name,
            "x": x.tolist(),
            "mean": summ["mean"].tolist(),
            "err": err.tolist(),
            "n": np.asarray(summ["n"], dtype=float).tolist(),
            "points": {"x": xs.tolist(), "y": ys.tolist()},
            "fit": None,
            "fit_error": None,
        }
        if model is not None:
            try:
                entry["fit"] = fit_model(model, xs, ys, **fit_kw).to_dict()
            except FitError as exc:
                entry["fit_error"] = str(exc)
        if alt is not None:
            entry["fit_alt"] = None
            try:
                entry["fit_alt"] = fit_model(alt, xs, ys, **fit_kw).to_dict()
            except FitError as exc:
                entry["fit_alt_error"] = str(exc)
            if entry["fit"] and entry["fit_alt"]:
                entry["comparison"] = compare_two(model.name, entry["fit"], alt.name, entry["fit_alt"])
        if entry["fit"]:
            pooled_x.append(xs)
            pooled_y.append(ys)
            pooled_names.append(s.name)
        out_series.append(entry)

    out = {"model": req.model, "x_transform": req.x_transform, "error": req.error, "series": out_series}
    if model is not None and req.compare == "models" and alt is not None:
        out["compare_names"] = [model.name, alt.name]
    if model is not None and req.compare == "shared":
        fitted = [s["fit"] for s in out_series if s["fit"]]
        if len(fitted) < 2:
            out["comparison_error"] = "Need at least two fitted data sets to compare."
        else:
            try:
                shared = fit_model(model, np.concatenate(pooled_x), np.concatenate(pooled_y), **fit_kw).to_dict()
                out["shared_fit"] = shared
                out["comparison"] = compare_shared(shared, fitted)
            except FitError as exc:
                out["comparison_error"] = f"Shared fit failed: {exc}"
    if model is not None and req.compare == "param":
        fitted = [s["fit"] for s in out_series if s["fit"]]
        if len(fitted) < 2:
            out["comparison_error"] = "Need at least two fitted data sets to compare."
        else:
            try:
                glob = fit_shared_param(model, list(zip(pooled_names, pooled_x, pooled_y)), req.compare_param,
                                        fitted, **fit_kw)
                out["global_curves"] = glob["curves"]
                out["comparison"] = compare_param(glob, fitted)
            except (FitError, ValueError) as exc:
                out["comparison_error"] = str(exc)
    return _clean(out)
