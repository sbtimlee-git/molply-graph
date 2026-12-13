"""JSON-in / JSON-out entry points that mirror the HTTP API.

Used when the core runs *inside the browser* via Pyodide (static hosting such
as GitHub Pages) — and later by a desktop shell — so every frontend talks to
the exact same Python code, with or without a server.
"""
from __future__ import annotations

import base64
import json

from .analysis import SeriesInput, XYAnalysisRequest, run_xy_analysis
from .models import MODELS, list_models
from .groups import analyze_groups

_STYLE_KEYS = {"title", "x_label", "y_label", "band", "x_min", "x_max",
               "y_min", "y_max", "width", "height", "dpi", "x_scale", "y_scale",
               "points", "marker_size", "line_width", "legend", "series", "x_rotation"}


def _series(s: dict) -> SeriesInput:
    if (s.get("Y") is None) == (s.get("mean") is None):
        raise ValueError("Each series needs either 'Y' (replicates) or 'mean' (summary data)")
    return SeriesInput(name=s["name"], **{k: s.get(k) for k in ("Y", "mean", "sd", "sem", "n")})


def _request(body: dict) -> XYAnalysisRequest:
    model = body.get("model", "none")
    for m in (model, body.get("compare_model", "none")):
        if m not in ("none", "custom") and m not in MODELS:
            raise ValueError(f"Unknown model '{m}'")
    if body.get("compare", "none") not in ("none", "models", "shared", "param"):
        raise ValueError("compare must be 'none', 'models', 'shared' or 'param'")
    if body.get("x_transform", "none") not in ("none", "log10"):
        raise ValueError("x_transform must be 'none' or 'log10'")
    if body.get("error", "sem") not in ("sd", "sem", "none"):
        raise ValueError("error must be 'sd', 'sem' or 'none'")
    if not body.get("series"):
        raise ValueError("At least one Y series is required")
    return XYAnalysisRequest(
        x=body["x"],
        series=[_series(s) for s in body["series"]],
        model=model,
        x_transform=body.get("x_transform", "none"),
        error=body.get("error", "sem"),
        conf_level=float(body.get("conf_level", 0.95)),
        x_scale="log" if body.get("x_scale") == "log" else "linear",
        custom_equation=str(body.get("custom_equation") or ""),
        custom_initial=dict(body.get("custom_initial") or {}),
        compare=body.get("compare", "none"),
        compare_model=body.get("compare_model", "none"),
        compare_param=str(body.get("compare_param") or ""),
    )


def models_json() -> str:
    return json.dumps(list_models())


def analyze_json(body_json: str) -> str:
    return json.dumps(run_xy_analysis(_request(json.loads(body_json))))


def upload_json(content, filename: str) -> str:
    from .data import read_table, to_grid

    if hasattr(content, "to_bytes"):  # Pyodide JsProxy of a Uint8Array
        content = content.to_bytes()
    return json.dumps(to_grid(read_table(bytes(content), filename)))


def export_b64(body_json: str) -> str:
    from .plotting import render_xy

    body = json.loads(body_json)
    fmt = body.get("format", "png")
    if fmt not in ("png", "svg", "pdf"):
        raise ValueError("format must be png, svg or pdf")
    style = {k: v for k, v in (body.get("style") or {}).items() if k in _STYLE_KEYS}
    data = render_xy(run_xy_analysis(_request(body)), style, fmt)
    return base64.b64encode(data).decode("ascii")


def analyze_groups_json(body_json: str) -> str:
    """Column / Grouped tables (``table_type`` = "column" | "grouped")."""
    return json.dumps(analyze_groups(json.loads(body_json)))


def export_groups_b64(body_json: str) -> str:
    from .plotting import render_groups

    body = json.loads(body_json)
    fmt = body.get("format", "png")
    if fmt not in ("png", "svg", "pdf"):
        raise ValueError("format must be png, svg or pdf")
    style = {k: v for k, v in (body.get("style") or {}).items() if k in _STYLE_KEYS}
    return base64.b64encode(render_groups(analyze_groups(body), style, fmt)).decode("ascii")


def export_layout_b64(body_json: str) -> str:
    from .plotting import render_layout

    body = json.loads(body_json)
    fmt = body.get("format", "png")
    if fmt not in ("png", "svg", "pdf"):
        raise ValueError("format must be png, svg or pdf")
    raw_panels = body.get("panels") or []
    if not raw_panels:
        raise ValueError("At least one panel is required")
    panels = []
    for p in raw_panels:
        kind = p.get("kind", "xy")
        req = p["request"]
        res = analyze_groups(req) if kind == "groups" else run_xy_analysis(_request(req))
        style = {k: v for k, v in (p.get("style") or {}).items() if k in _STYLE_KEYS}
        panels.append({"kind": kind, "result": res, "style": style, "label": p.get("label")})
    data = render_layout(panels, body.get("layout") or {}, fmt)
    return base64.b64encode(data).decode("ascii")

