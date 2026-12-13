"""FastAPI layer — a thin HTTP wrapper around molply_graph_core (no math here)."""
from __future__ import annotations

from typing import Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator

import molply_graph_core as core

app = FastAPI(title="MolPly-Graph API", version="0.6.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class SeriesIn(BaseModel):
    """Either raw replicates ``Y`` or summary data ``mean`` + ``sd``/``sem`` + ``n``."""

    name: str
    Y: list[list[float | None]] | None = None
    mean: list[float | None] | None = None
    sd: list[float | None] | None = None
    sem: list[float | None] | None = None
    n: list[float | None] | None = None

    @model_validator(mode="after")
    def _one_kind(self):
        if (self.Y is None) == (self.mean is None):
            raise ValueError("Provide either 'Y' (replicates) or 'mean' (summary data)")
        return self


class AnalyzeIn(BaseModel):
    x: list[float | None]
    series: list[SeriesIn] = Field(min_length=1)
    model: str = "none"
    x_transform: Literal["none", "log10"] = "none"
    x_scale: Literal["linear", "log"] = "linear"
    error: Literal["sd", "sem", "none"] = "sem"
    conf_level: float = Field(0.95, gt=0, lt=1)
    custom_equation: str = Field("", max_length=400)
    custom_initial: dict[str, float | None] = {}
    compare: Literal["none", "models", "shared", "param"] = "none"
    compare_model: str = "none"
    compare_param: str = ""


class SeriesStyleIn(BaseModel):
    color: str | None = None
    marker: Literal["circle", "square", "triangle-up", "triangle-down", "diamond", "cross", "x"] | None = None


class StyleIn(BaseModel):
    title: str | None = None
    x_label: str | None = None
    y_label: str | None = None
    band: Literal["none", "confidence", "prediction"] = "none"
    x_min: float | None = None
    x_max: float | None = None
    y_min: float | None = None
    y_max: float | None = None
    x_scale: Literal["linear", "log"] = "linear"
    y_scale: Literal["linear", "log"] = "linear"
    points: Literal["mean", "individual"] = "mean"
    marker_size: float = Field(7, ge=1, le=30)
    line_width: float = Field(2, ge=0.25, le=10)
    legend: bool | None = None
    x_rotation: float = 0
    series: list[SeriesStyleIn] = []
    width: float = 4.5
    height: float = 3.6
    dpi: int = Field(300, ge=72, le=1200)


class ExportIn(AnalyzeIn):
    style: StyleIn = StyleIn()
    format: Literal["png", "svg", "pdf"] = "png"


MIME = {"png": "image/png", "svg": "image/svg+xml", "pdf": "application/pdf"}


def _run(req: AnalyzeIn) -> dict:
    for m in (req.model, req.compare_model):
        if m not in ("none", "custom") and m not in core.MODELS:
            raise HTTPException(400, f"Unknown model '{m}'")
    try:
        return core.run_xy_analysis(core.XYAnalysisRequest(
            x=req.x,
            series=[core.SeriesInput(**s.model_dump()) for s in req.series],
            model=req.model, x_transform=req.x_transform,
            error=req.error, conf_level=req.conf_level, x_scale=req.x_scale,
            custom_equation=req.custom_equation, custom_initial=req.custom_initial,
            compare=req.compare, compare_model=req.compare_model, compare_param=req.compare_param,
        ))
    except ValueError as exc:  # e.g. invalid user-defined equation
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/models")
def models():
    return core.list_models()


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    try:
        df = core.read_table(await file.read(), file.filename or "data.csv")
    except Exception as exc:  # noqa: BLE001 - report any parse error to the user
        raise HTTPException(400, f"Could not read file: {exc}") from exc
    return core.to_grid(df)


@app.post("/api/analyze")
def analyze(req: AnalyzeIn):
    return _run(req)


@app.post("/api/export")
def export(req: ExportIn):
    result = _run(req)
    data = core.render_xy(result, req.style.model_dump(), req.format)
    return Response(data, media_type=MIME[req.format],
                    headers={"Content-Disposition": f'attachment; filename="graph.{req.format}"'})


# ---------------------------------------------------------------- Column / Grouped tables
class CellIn(BaseModel):
    values: list[float | None] | None = None
    mean: float | None = None
    sd: float | None = None
    sem: float | None = None
    n: float | None = None


class GroupIn(CellIn):
    name: str


class DatasetIn(BaseModel):
    name: str
    cells: list[CellIn]


class GroupsIn(BaseModel):
    table_type: Literal["column", "grouped"]
    groups: list[GroupIn] = []  # column table
    rows: list[str] = []  # grouped table: row labels
    datasets: list[DatasetIn] = []  # grouped table: one per data set
    test: str = "none"
    posthoc: str = "tukey"
    error: Literal["sd", "sem", "ci95", "none"] = "sem"
    plot: Literal["bar", "dot", "box", "violin"] = "bar"
    whiskers: Literal["minmax", "tukey"] = "minmax"
    show_ns: bool = False


class ExportGroupsIn(GroupsIn):
    style: StyleIn = StyleIn()
    format: Literal["png", "svg", "pdf"] = "png"


def _groups(req: GroupsIn) -> dict:
    try:
        return core.analyze_groups(req.model_dump(exclude={"style", "format"}))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/analyze_groups")
def analyze_groups(req: GroupsIn):
    return _groups(req)


@app.post("/api/export_groups")
def export_groups(req: ExportGroupsIn):
    data = core.render_groups(_groups(req), req.style.model_dump(), req.format)
    return Response(data, media_type=MIME[req.format],
                    headers={"Content-Disposition": f'attachment; filename="graph.{req.format}"'})


# ---------------------------------------------------------------- Multi-graph layout
class LayoutPanelIn(BaseModel):
    kind: Literal["xy", "groups"] = "xy"
    request: dict
    style: StyleIn = StyleIn()
    label: str | None = None


class LayoutConfigIn(BaseModel):
    cols: int = Field(2, ge=1, le=6)
    panel_width: float = Field(4.5, ge=2.0, le=12.0)
    panel_height: float = Field(3.6, ge=2.0, le=12.0)
    label_style: Literal["ABC", "abc", "none"] = "ABC"
    title: str = ""
    dpi: int = Field(300, ge=72, le=1200)


class ExportLayoutIn(BaseModel):
    panels: list[LayoutPanelIn] = Field(min_length=1)
    layout: LayoutConfigIn = LayoutConfigIn()
    format: Literal["png", "svg", "pdf"] = "png"


@app.post("/api/export_layout")
def export_layout(req: ExportLayoutIn):
    rendered_panels = []
    for p in req.panels:
        if p.kind == "groups":
            res = _groups(GroupsIn(**p.request))
        else:
            res = _run(AnalyzeIn(**p.request))
        rendered_panels.append({
            "kind": p.kind,
            "result": res,
            "style": p.style.model_dump(),
            "label": p.label,
        })
    data = core.render_layout(rendered_panels, req.layout.model_dump(), req.format)
    return Response(data, media_type=MIME[req.format],
                    headers={"Content-Disposition": f'attachment; filename="figure.{req.format}"'})

