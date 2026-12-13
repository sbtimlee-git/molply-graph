"""Publication-quality export with a GraphPad-Prism-like look (matplotlib)."""
from __future__ import annotations

import io
import logging

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)

# Prism's default series styling: black circles, red squares, blue triangles…
PALETTE = ["#000000", "#E41A1C", "#1F4FE0", "#1A9850", "#984EA3", "#FF7F00", "#A65628"]
MARKERS = ["o", "s", "^", "v", "D", "P", "X"]
# Shared marker ids (same names as Plotly) -> matplotlib codes
MARKER_MAP = {"circle": "o", "square": "s", "triangle-up": "^", "triangle-down": "v",
              "diamond": "D", "cross": "P", "x": "X"}

PRISM_RC = {
    "font.family": "sans-serif",
    "font.sans-serif": ["Arial", "Helvetica", "Liberation Sans", "DejaVu Sans"],
    "font.weight": "bold",
    "font.size": 12,
    "axes.labelweight": "bold",
    "axes.titleweight": "bold",
    "axes.linewidth": 2.0,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "xtick.direction": "out",
    "ytick.direction": "out",
    "xtick.major.width": 2.0,
    "ytick.major.width": 2.0,
    "xtick.major.size": 6,
    "ytick.major.size": 6,
    "legend.frameon": False,
    "svg.fonttype": "none",  # keep text editable in Illustrator/Inkscape
    "pdf.fonttype": 42,
}


def _draw_xy(ax, result: dict, style: dict | None = None) -> None:
    """Draw an XY analysis result onto an existing matplotlib Axes."""
    style = style or {}
    band = style.get("band", "none")  # none | confidence | prediction
    ms = float(style.get("marker_size") or 7)
    lw = float(style.get("line_width") or 2)
    per_series = style.get("series") or []
    for i, s in enumerate(result["series"]):
        custom = per_series[i] if i < len(per_series) and per_series[i] else {}
        color = custom.get("color") or PALETTE[i % len(PALETTE)]
        marker = MARKER_MAP.get(custom.get("marker") or "", MARKERS[i % len(MARKERS)])
        if style.get("points") == "individual":
            ax.plot(s["points"]["x"], s["points"]["y"], marker, color=color, ms=ms * 0.8,
                    mfc=color, mec=color, ls="none", label=s["name"], zorder=3)
        else:
            x = np.array(s["x"], dtype=float)
            mean = np.array(s["mean"], dtype=float)
            err = np.array([np.nan if e is None else e for e in s["err"]], dtype=float)
            has_err = np.isfinite(err).any()
            ax.errorbar(
                x, mean, yerr=np.nan_to_num(err) if has_err else None,
                fmt=marker, color=color, ms=ms, mfc=color, mec=color,
                ecolor=color, elinewidth=lw * 0.75, capsize=4, capthick=lw * 0.75,
                label=s["name"], zorder=3,
            )
        fit = s.get("fit")
        if fit:
            cx = np.array(fit["curve_x"], dtype=float)
            ax.plot(cx, fit["curve_y"], color=color, lw=lw, zorder=2)
            if band in ("confidence", "prediction"):
                lo = np.array(fit[f"{band[:4]}_low"], dtype=float)
                hi = np.array(fit[f"{band[:4]}_high"], dtype=float)
                ax.fill_between(cx, lo, hi, color=color, alpha=0.12, lw=0, zorder=1)
                ax.plot(cx, lo, color=color, lw=lw / 2, ls="--", zorder=1)
                ax.plot(cx, hi, color=color, lw=lw / 2, ls="--", zorder=1)
        alt = s.get("fit_alt")
        if alt:
            ax.plot(alt["curve_x"], alt["curve_y"], color=color, lw=lw * 0.8, ls=(0, (5, 3)), zorder=2)

    names = [s["name"] for s in result["series"]]
    for g in result.get("global_curves") or []:
        i = names.index(g["name"]) if g["name"] in names else 0
        custom = per_series[i] if i < len(per_series) and per_series[i] else {}
        ax.plot(g["curve_x"], g["curve_y"], color=custom.get("color") or PALETTE[i % len(PALETTE)],
                lw=lw * 0.8, ls=(0, (5, 3)), zorder=2)

    shared = result.get("shared_fit")
    if shared:
        ax.plot(shared["curve_x"], shared["curve_y"], color="#777777", lw=lw, ls=(0, (5, 3)),
                zorder=2, label="Shared fit")

    if style.get("x_scale") == "log":
        ax.set_xscale("log")
    if style.get("y_scale") == "log":
        ax.set_yscale("log")
    ax.set_xlabel(style.get("x_label") or ("log[X]" if result.get("x_transform") == "log10" else "X"))
    ax.set_ylabel(style.get("y_label") or "Y")
    if style.get("title"):
        ax.set_title(style["title"])
    for key, setter in (("x_min", "set_xlim"), ("y_min", "set_ylim")):
        lim_hi = key.replace("min", "max")
        if style.get(key) is not None or style.get(lim_hi) is not None:
            getattr(ax, setter)(style.get(key), style.get(lim_hi))
    show_legend = style.get("legend")
    if show_legend is None:
        show_legend = len(result["series"]) > 1
    if show_legend:
        ax.legend(loc="best", fontsize=10)


def render_xy(result: dict, style: dict | None = None, fmt: str = "png") -> bytes:
    """Render the output of ``run_xy_analysis`` to PNG / SVG / PDF bytes."""
    style = style or {}
    with plt.rc_context(PRISM_RC):
        fig, ax = plt.subplots(figsize=(style.get("width", 4.5), style.get("height", 3.6)))
        _draw_xy(ax, result, style)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format=fmt, dpi=style.get("dpi", 300), bbox_inches="tight")
        plt.close(fig)
    return buf.getvalue()


def _draw_shape(ax, sh: dict, color: str, lw: float, outliers: bool = True) -> None:
    """Box (q1–q3, median, whiskers) or violin (KDE outline + quartile lines)."""
    x, half = sh["x"], sh["half"]
    v = sh.get("violin")
    if v:
        ys, w = np.array(v["y"]), np.array(v["w"])
        ax.fill_betweenx(ys, x - w, x + w, facecolor=color, alpha=0.18, edgecolor=color, lw=lw, zorder=1)
        bw = half * 0.5
        ax.plot([x - bw, x + bw], [sh["median"]] * 2, color=color, lw=lw, zorder=3)
        for q in (sh["q1"], sh["q3"]):
            ax.plot([x - bw * 0.6, x + bw * 0.6], [q, q], color=color, lw=lw * 0.6, ls=(0, (3, 2)), zorder=3)
        return
    bw = half * 0.8
    ax.add_patch(plt.Rectangle((x - bw, sh["q1"]), 2 * bw, sh["q3"] - sh["q1"], facecolor="white",
                               edgecolor=color, lw=lw, zorder=1))
    ax.plot([x - bw, x + bw], [sh["median"]] * 2, color=color, lw=lw * 1.2, zorder=2)
    for a, b in ((sh["q3"], sh["hi"]), (sh["q1"], sh["lo"])):
        ax.plot([x, x], [a, b], color=color, lw=lw * 0.75, zorder=1)
        ax.plot([x - bw * 0.4, x + bw * 0.4], [b, b], color=color, lw=lw * 0.75, zorder=1)
    if outliers and sh["outliers"]:
        ax.plot([x] * len(sh["outliers"]), sh["outliers"], "o", mfc="none", mec=color, ms=5, zorder=4)


def _draw_groups(ax, result: dict, style: dict | None = None) -> None:
    """Draw a Column / Grouped bar, dot, box, or violin graph onto an existing Axes."""
    style = style or {}
    grouped = result.get("table_type") == "grouped"
    ms = float(style.get("marker_size") or 7)
    lw = float(style.get("line_width") or 2)
    per_series = style.get("series") or []
    bw = float(result.get("bar_width", 0.7))
    show_points = style.get("points") != "mean"
    for i, s in enumerate(result["series"]):
        custom = per_series[i] if i < len(per_series) and per_series[i] else {}
        color = custom.get("color") or PALETTE[i % len(PALETTE)]
        marker = MARKER_MAP.get(custom.get("marker") or "", MARKERS[i % len(MARKERS)] if grouped else "o")
        x = np.array(s["x"], dtype=float)
        mean = np.array([np.nan if v is None else v for v in s["mean"]], dtype=float)
        err = np.array([np.nan if e is None else e for e in s["err"]], dtype=float)
        ok = np.isfinite(mean)
        yerr = np.nan_to_num(err[ok]) if np.isfinite(err).any() else None
        if result.get("plot") in ("box", "violin"):
            for sh in s.get("shapes") or []:
                if sh:
                    _draw_shape(ax, sh, color, lw, outliers=not show_points)
            ax.plot([], [], "s", color=color, mfc="white", label=s["name"])
            label = None
        elif result.get("plot") == "dot":
            # Prism "scatter dot plot": mean line + error bars over the points
            ax.hlines(mean[ok], x[ok] - bw * 0.35, x[ok] + bw * 0.35, color=color, lw=lw, zorder=3)
            ax.errorbar(x[ok], mean[ok], yerr=yerr, fmt="none", ecolor=color, elinewidth=lw * 0.75,
                        capsize=5, capthick=lw * 0.75, zorder=3)
            label = s["name"]
        else:
            ax.bar(x[ok], mean[ok], width=bw, color="white" if show_points else color,
                   edgecolor=color, linewidth=lw, label=s["name"], zorder=1)
            ax.errorbar(x[ok], mean[ok], yerr=yerr, fmt="none", ecolor=color, elinewidth=lw * 0.75,
                        capsize=5, capthick=lw * 0.75, zorder=2)
            label = None
        if show_points and s["points"]["x"]:
            ax.plot(s["points"]["x"], s["points"]["y"], marker, ls="none", color=color, ms=ms * 0.75,
                    mfc=color, mec=color, zorder=4, label=label)

    ymax_data = ax.get_ylim()[1]
    for b in result.get("brackets", []):
        ax.plot([b["x1"], b["x1"], b["x2"], b["x2"]], [b["y"] - b["tick"], b["y"], b["y"], b["y"] - b["tick"]],
                color="black", lw=1.2, zorder=5)
        ax.text((b["x1"] + b["x2"]) / 2, b["y"] + b["tick"] * 0.2, b["label"], ha="center", va="bottom",
                fontsize=11 if b["label"] != "ns" else 9, zorder=5)

    ax.set_xticks(result["ticks"]["x"])
    ax.set_xticklabels(result["ticks"]["labels"], rotation=style.get("x_rotation", 0),
                       ha="right" if style.get("x_rotation") else "center")
    ax.set_xlim(-0.6, len(result["ticks"]["x"]) - 0.4)
    if style.get("y_scale") == "log":
        ax.set_yscale("log")
    else:
        bottom = 0 if all(min([v for v in s["mean"] if v is not None] or [0]) >= 0 for s in result["series"]) else None
        top = max(ymax_data, result.get("y_extent") or 0)
        ax.set_ylim(bottom if style.get("y_min") is None else style["y_min"],
                    top if style.get("y_max") is None else style["y_max"])
    ax.set_xlabel(style.get("x_label") or "")
    ax.set_ylabel(style.get("y_label") or "")
    if style.get("title"):
        ax.set_title(style["title"])
    show_legend = style.get("legend")
    if show_legend is None:
        show_legend = grouped
    if show_legend:
        ax.legend(loc="best", fontsize=10)


def render_groups(result: dict, style: dict | None = None, fmt: str = "png") -> bytes:
    """Bar / dot / box / violin plot for Column & Grouped tables with significance brackets."""
    style = style or {}
    with plt.rc_context(PRISM_RC):
        fig, ax = plt.subplots(figsize=(style.get("width", 4.5), style.get("height", 3.6)))
        _draw_groups(ax, result, style)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format=fmt, dpi=style.get("dpi", 300), bbox_inches="tight")
        plt.close(fig)
    return buf.getvalue()


def _panel_letter(index: int, style: str) -> str:
    if style == "none":
        return ""
    base = ord("a") if style == "abc" else ord("A")
    if index < 26:
        return chr(base + index)
    return chr(base + index // 26 - 1) + chr(base + index % 26)


def render_layout(panels: list[dict], layout: dict | None = None, fmt: str = "png") -> bytes:
    """Compose multiple XY / Group panels into a single publication-ready Figure."""
    if not panels:
        raise ValueError("Layout requires at least one panel")
    layout = layout or {}
    n = len(panels)
    cols = max(1, min(int(layout.get("cols") or 2), n))
    rows = (n + cols - 1) // cols
    pw = float(layout.get("panel_width") or 4.5)
    ph = float(layout.get("panel_height") or 3.6)
    label_style = str(layout.get("label_style") or "ABC")
    fig_title = str(layout.get("title") or "").strip()
    dpi = int(layout.get("dpi") or 300)

    with plt.rc_context(PRISM_RC):
        fig, axes = plt.subplots(rows, cols, figsize=(cols * pw, rows * ph), squeeze=False)
        for idx, panel in enumerate(panels):
            ax = axes[idx // cols][idx % cols]
            kind = panel.get("kind", "xy")
            if kind == "groups":
                _draw_groups(ax, panel["result"], panel.get("style"))
            else:
                _draw_xy(ax, panel["result"], panel.get("style"))
            lbl = panel.get("label")
            if lbl is None:
                lbl = _panel_letter(idx, label_style)
            if lbl:
                ax.text(-0.15, 1.07, str(lbl), transform=ax.transAxes,
                        fontsize=16, fontweight="bold", va="bottom", ha="right")
        for idx in range(n, rows * cols):
            axes[idx // cols][idx % cols].set_visible(False)
        if fig_title:
            fig.suptitle(fig_title, fontsize=15, fontweight="bold", y=0.995)
            fig.tight_layout(rect=(0, 0, 1, 0.955), w_pad=2.4, h_pad=2.4)
        else:
            fig.tight_layout(w_pad=2.4, h_pad=2.4)
        buf = io.BytesIO()
        fig.savefig(buf, format=fmt, dpi=dpi, bbox_inches="tight")
        plt.close(fig)
    return buf.getvalue()

