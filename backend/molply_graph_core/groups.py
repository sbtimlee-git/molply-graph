"""Column & Grouped table analysis: descriptives, tests, and bar/dot layout.

Layout (bar positions, jittered points, significance brackets) is computed
here so the interactive preview and the exported figure are identical.
"""
from __future__ import annotations

import math

import numpy as np
from scipy import stats

from .fitting import _clean
from .stats_tests import (Cell, StatsError, anova_oneway, anova_twoway, kruskal, make_cell,
                          mann_whitney, t_test)

COLUMN_TESTS = {"none", "t_unpaired", "t_welch", "t_paired", "mann_whitney", "anova1", "kruskal"}
GROUPED_TESTS = {"none", "anova2"}
POSTHOCS = {"none", "tukey", "dunnett", "sidak", "dunn"}


def _err(c: Cell, kind: str) -> float:
    if kind == "sd":
        return c.sd
    if kind == "sem":
        return c.sem
    if kind == "ci95":
        return float(stats.t.ppf(0.975, c.n - 1) * c.sem) if c.n > 1 else float("nan")
    return float("nan")


def _jitter(values: np.ndarray, center: float, half: float) -> tuple[list, list]:
    """Deterministic scatter: points with similar values are spread sideways."""
    if values is None or len(values) == 0:
        return [], []
    v = np.asarray(values, dtype=float)
    span = float(np.ptp(v)) or 1.0
    bins = np.round((v - v.min()) / span * 12).astype(int)
    xs = np.empty(len(v))
    step = half / 3
    for b in np.unique(bins):
        idx = np.where(bins == b)[0]
        for k, i in enumerate(idx):
            off = ((-1) ** k) * math.ceil(k / 2) * step
            xs[i] = center + max(-half, min(half, off))
    return xs.tolist(), v.tolist()


SHAPE_PLOTS = {"box", "violin"}
PLOTS = {"bar", "dot"} | SHAPE_PLOTS


def _shape(c: Cell, x: float, half: float, plot: str, whiskers: str) -> dict | None:
    """Box (quartiles + whiskers) and optional violin (KDE) geometry for one cell.

    Quartiles use the (n+1)p rule, as Prism does. Whiskers: "minmax" (Prism
    default) or "tukey" (1.5 × IQR, points beyond are listed as outliers).
    """
    if not c.raw or len(c.values) == 0:
        return None
    v = np.sort(np.asarray(c.values, dtype=float))
    q1, med, q3 = (float(q) for q in np.percentile(v, [25, 50, 75], method="weibull"))
    if whiskers == "tukey":
        iqr = q3 - q1
        inside = v[(v >= q1 - 1.5 * iqr) & (v <= q3 + 1.5 * iqr)]
        lo, hi = float(inside.min()), float(inside.max())
        outliers = v[(v < lo) | (v > hi)].tolist()
    else:
        lo, hi, outliers = float(v[0]), float(v[-1]), []
    out = {"x": x, "half": half, "q1": q1, "median": med, "q3": q3, "lo": lo, "hi": hi, "outliers": outliers}
    if plot == "violin" and len(v) >= 3 and np.ptp(v) > 0:
        try:
            kde = stats.gaussian_kde(v)
            ys = np.linspace(v[0], v[-1], 60)
            d = kde(ys)
            out["violin"] = {"y": ys.tolist(), "w": (d / d.max() * half).tolist()}
        except (np.linalg.LinAlgError, ValueError):
            pass
    return out


def _check_plot(plot: str, cells: list[Cell]) -> tuple[str, str | None]:
    if plot not in PLOTS:
        raise ValueError(f"Unknown plot '{plot}'")
    if plot in SHAPE_PLOTS and not all(c.raw for c in cells if c.n and c.n > 0):
        return "bar", "Box and violin plots need raw values (not Mean/SD/N) — showing a bar graph."
    return plot, None


def _descriptives(c: Cell) -> dict:
    d = {"name": c.name, "n": c.n, "mean": c.mean, "sd": c.sd, "sem": c.sem,
         "median": float("nan"), "min": float("nan"), "max": float("nan")}
    if c.raw and len(c.values):
        d.update(median=float(np.median(c.values)), min=float(c.values.min()), max=float(c.values.max()))
    return d


def layout_brackets(comps: list[dict], pos: dict, tops: list[tuple[float, float]], show_ns: bool) -> tuple[list, float]:
    """Stack significance brackets so they never overlap each other or the data.

    comps: comparisons with keys a_x/b_x resolved via ``pos`` ((row, idx) -> x).
    tops:  (x, highest drawn y) for every bar/point column.
    """
    if not tops:
        return [], 0.0
    ymax = max(t for _, t in tops)
    ymin = min(0.0, min(t for _, t in tops))
    rng = (ymax - ymin) or 1.0
    step, tick = 0.09 * rng, 0.025 * rng
    items = []
    for c in comps:
        if not show_ns and not c["significant"]:
            continue
        x1, x2 = sorted((pos[(c.get("row"), c["i"])], pos[(c.get("row"), c["j"])]))
        items.append((x1, x2, c["stars"]))
    placed: list[dict] = []
    for x1, x2, label in sorted(items, key=lambda t: (t[1] - t[0], t[0])):
        base = max([t for x, t in tops if x1 - 1e-9 <= x <= x2 + 1e-9] or [ymax])
        for p in placed:
            if p["x1"] <= x2 + 1e-9 and x1 <= p["x2"] + 1e-9:
                base = max(base, p["y"])
        placed.append({"x1": x1, "x2": x2, "y": base + step, "tick": tick, "label": label})
    extent = max([p["y"] for p in placed], default=ymax) + (step * 0.9 if placed else 0)
    return placed, extent


def _run_test(fn, *args) -> dict:
    try:
        return fn(*args)
    except StatsError as exc:
        return {"name": "", "rows": [], "comparisons": [], "error": str(exc)}


def analyze_column(body: dict) -> dict:
    test, posthoc = body.get("test", "none"), body.get("posthoc", "tukey")
    if test not in COLUMN_TESTS:
        raise ValueError(f"Unknown test '{test}'")
    if posthoc not in POSTHOCS:
        raise ValueError(f"Unknown post test '{posthoc}'")
    err_kind, plot = body.get("error", "sem"), body.get("plot", "bar")
    cells = [make_cell(g["name"], g) for g in body.get("groups", [])]
    cells = [c for c in cells if c.n and c.n > 0]
    if not cells:
        raise ValueError("Enter data in at least one column.")
    plot, plot_error = _check_plot(plot, cells)
    whiskers = body.get("whiskers", "minmax")

    width = 0.7
    series, tops, pos = [], [], {}
    for i, c in enumerate(cells):
        e = _err(c, err_kind)
        px, py = _jitter(c.values, i, width * 0.32) if c.raw else ([], [])
        top = max([c.mean + (e if np.isfinite(e) else 0), *py])
        tops.append((i, top if plot == "dot" else max(top, 0)))
        pos[(None, i)] = i
        series.append({"name": c.name, "x": [i], "mean": [c.mean], "err": [e], "n": [c.n],
                       "points": {"x": px, "y": py},
                       "shapes": [_shape(c, i, width / 2, plot, whiskers)] if plot in SHAPE_PLOTS else []})

    tests = {"t_unpaired": (t_test, cells, "unpaired"), "t_welch": (t_test, cells, "welch"),
             "t_paired": (t_test, cells, "paired"), "mann_whitney": (mann_whitney, cells),
             "anova1": (anova_oneway, cells, "tukey" if posthoc == "dunn" else posthoc),
             "kruskal": (kruskal, cells, "none" if posthoc == "none" else "dunn")}
    result = _run_test(*tests[test]) if test != "none" else None
    brackets, extent = layout_brackets(result["comparisons"] if result else [], pos, tops,
                                       bool(body.get("show_ns", False)))
    return _clean({
        "table_type": "column", "plot": plot, "plot_error": plot_error, "error": err_kind, "bar_width": width,
        "series": series, "ticks": {"x": list(range(len(cells))), "labels": [c.name for c in cells]},
        "descriptives": [_descriptives(c) for c in cells],
        "test": result, "brackets": brackets, "y_extent": extent,
    })


def analyze_grouped(body: dict) -> dict:
    test, posthoc = body.get("test", "none"), body.get("posthoc", "sidak")
    if test not in GROUPED_TESTS:
        raise ValueError(f"Unknown test '{test}'")
    if posthoc not in POSTHOCS - {"dunnett", "dunn"}:
        raise ValueError("Grouped tables support Tukey, Šídák or no post test.")
    err_kind, plot = body.get("error", "sem"), body.get("plot", "bar")
    labels = list(body.get("rows", []))
    ds = body.get("datasets", [])
    grid_all = [[make_cell(d["name"], d["cells"][r] if r < len(d["cells"]) else {}) for d in ds]
                for r in range(len(labels))]
    keep_rows = [r for r in range(len(labels)) if any(c.n and c.n > 0 for c in grid_all[r])]
    keep_ds = [j for j in range(len(ds)) if any(grid_all[r][j].n and grid_all[r][j].n > 0 for r in keep_rows)]
    if not keep_rows or not keep_ds:
        raise ValueError("Enter data in at least one cell.")
    grid = [[grid_all[r][j] for j in keep_ds] for r in keep_rows]
    labels = [labels[r] or f"Row {r + 1}" for r in keep_rows]
    C = len(keep_ds)
    plot, plot_error = _check_plot(plot, [c for row in grid for c in row])
    whiskers = body.get("whiskers", "minmax")

    group_w = 0.8
    bw = group_w / C
    series, tops, pos = [], [], {}
    for j in range(C):
        xs, means, errs, ns, px, py, shapes = [], [], [], [], [], [], []
        for r, row in enumerate(grid):
            c = row[j]
            x = r + (j - (C - 1) / 2) * bw
            e = _err(c, err_kind)
            pos[(r, j)] = x
            xs.append(x), means.append(c.mean), errs.append(e), ns.append(c.n)
            jx, jy = _jitter(c.values, x, bw * 0.3) if c.raw else ([], [])
            px += jx
            py += jy
            if plot in SHAPE_PLOTS:
                shapes.append(_shape(c, x, bw * 0.46, plot, whiskers))
            if np.isfinite(c.mean):
                top = max([c.mean + (e if np.isfinite(e) else 0), *jy])
                tops.append((x, top if plot == "dot" else max(top, 0)))
        series.append({"name": ds[keep_ds[j]]["name"], "x": xs, "mean": means, "err": errs, "n": ns,
                       "points": {"x": px, "y": py}, "shapes": shapes})

    result = _run_test(anova_twoway, grid, labels, posthoc) if test == "anova2" else None
    if result:
        for c in result["comparisons"]:
            c["row_label"] = labels[c["row"]]
    brackets, extent = layout_brackets(result["comparisons"] if result else [], pos, tops,
                                       bool(body.get("show_ns", False)))
    return _clean({
        "table_type": "grouped", "plot": plot, "plot_error": plot_error, "error": err_kind, "bar_width": bw * 0.92,
        "series": series, "ticks": {"x": list(range(len(labels))), "labels": labels},
        "descriptives": [dict(_descriptives(c), name=f"{labels[r]} · {c.name}")
                         for r, row in enumerate(grid) for c in row],
        "test": result, "brackets": brackets, "y_extent": extent,
    })


def analyze_groups(body: dict) -> dict:
    kind = body.get("table_type")
    if kind == "column":
        return analyze_column(body)
    if kind == "grouped":
        return analyze_grouped(body)
    raise ValueError("table_type must be 'column' or 'grouped'")
