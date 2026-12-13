"""molply_graph_core — UI-agnostic analysis engine (shared by web and desktop)."""
from .analysis import SeriesInput, XYAnalysisRequest, run_xy_analysis
from .data import read_table, summarize_replicates, to_grid, transform_x
from .fitting import FitError, FitResult, fit_model
from .models import MODELS, get_model, list_models
from .groups import analyze_groups
from .plotting import render_groups, render_layout, render_xy

__all__ = [
    "MODELS", "FitError", "analyze_groups", "render_groups", "render_layout", "FitResult", "SeriesInput", "XYAnalysisRequest",
    "fit_model", "get_model", "list_models", "read_table", "render_xy",
    "run_xy_analysis", "summarize_replicates", "to_grid", "transform_x",
]
