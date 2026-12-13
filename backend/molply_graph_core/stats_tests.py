"""Hypothesis tests for Column and Grouped tables (Prism-style output).

Everything that only needs group summaries (mean, SD, n) works for both raw
replicates and "Mean, SD/SEM, N" tables. Tests that need the raw values
(paired t, Mann–Whitney, Kruskal–Wallis, Dunnett) say so when they are missing.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from itertools import combinations

import numpy as np
from scipy import stats


class StatsError(ValueError):
    """The requested test cannot be run on this data."""


@dataclass
class Cell:
    """One group (column table) or one row × data set cell (grouped table)."""

    name: str
    n: float
    mean: float
    sd: float
    values: np.ndarray | None = None  # finite raw values
    full: np.ndarray | None = None  # raw values aligned by row (NaN = empty), for pairing

    @property
    def sem(self) -> float:
        return self.sd / math.sqrt(self.n) if self.n > 0 and np.isfinite(self.sd) else float("nan")

    @property
    def raw(self) -> bool:
        return self.values is not None


def _f(v) -> float:
    try:
        return float(v) if v is not None else float("nan")
    except (TypeError, ValueError):
        return float("nan")


def make_cell(name: str, spec: dict) -> Cell:
    """``spec`` = {"values": [...]} or {"mean", "sd" | "sem", "n"}."""
    if spec.get("values") is not None:
        full = np.array([_f(v) for v in spec["values"]], dtype=float)
        v = full[np.isfinite(full)]
        n = len(v)
        return Cell(name, float(n), float(v.mean()) if n else float("nan"),
                    float(v.std(ddof=1)) if n > 1 else float("nan"), v, full)
    n, mean, sd = _f(spec.get("n")), _f(spec.get("mean")), _f(spec.get("sd"))
    if not np.isfinite(sd) and spec.get("sem") is not None:
        sd = _f(spec.get("sem")) * math.sqrt(n) if np.isfinite(n) else float("nan")
    if not np.isfinite(mean):
        n = 0.0
    return Cell(name, n if np.isfinite(n) else float("nan"), mean, sd)


# ------------------------------------------------------------ formatting
def stars(p: float) -> str:
    if p is None or not np.isfinite(p):
        return ""
    for cut, s in ((1e-4, "****"), (1e-3, "***"), (1e-2, "**"), (0.05, "*")):
        if p < cut:
            return s
    return "ns"


def fmt_p(p: float) -> str:
    if p is None or not np.isfinite(p):
        return "—"
    return "<0.0001" if p < 1e-4 else f"{p:.4f}"


def g4(v: float) -> str:
    return "—" if v is None or not np.isfinite(v) else f"{v:.4g}"


def _comparison(i, j, a: Cell, b: Cell, diff, lo, hi, p, row=None) -> dict:
    return {"i": i, "j": j, "a": a.name, "b": b.name, "row": row, "diff": float(diff),
            "ci_low": float(lo), "ci_high": float(hi), "p": float(p), "p_text": fmt_p(p),
            "stars": stars(p), "significant": bool(np.isfinite(p) and p < 0.05)}


def _need(cells: list[Cell], *, k: int | None = None, min_k: int = 2, raw: bool = False, min_n: int = 2):
    if k is not None and len(cells) != k:
        raise StatsError(f"This test compares exactly {k} groups (found {len(cells)} with data).")
    if len(cells) < min_k:
        raise StatsError(f"This test needs at least {min_k} groups with data.")
    if raw and not all(c.raw for c in cells):
        raise StatsError("This test needs the individual values (enter replicates, not Mean/SD/N).")
    for c in cells:
        if not (c.n >= min_n):
            raise StatsError(f"'{c.name}' needs at least {min_n} values.")
        if not raw and not np.isfinite(c.sd):
            raise StatsError(f"'{c.name}' has no SD — enter SD/SEM and N.")


# ------------------------------------------------------------ two groups
def t_test(cells: list[Cell], kind: str) -> dict:
    """kind: unpaired | welch | paired."""
    a, b = cells if len(cells) == 2 else (None, None)
    _need(cells, k=2, raw=kind == "paired")
    if kind == "paired":
        if a.full is None or b.full is None or len(a.full) != len(b.full):
            raise StatsError("Paired t test needs values in matching rows.")
        ok = np.isfinite(a.full) & np.isfinite(b.full)
        if ok.sum() < 2:
            raise StatsError("Paired t test needs at least 2 complete pairs.")
        d = b.full[ok] - a.full[ok]
        n = len(d)
        diff, se, df = float(d.mean()), float(d.std(ddof=1) / math.sqrt(n)), n - 1
        res = stats.ttest_rel(b.full[ok], a.full[ok])
        t, p = float(res.statistic), float(res.pvalue)
        name, extra = "Paired t test", [("Number of pairs", str(n))]
    else:
        welch = kind == "welch"
        res = stats.ttest_ind_from_stats(b.mean, b.sd, b.n, a.mean, a.sd, a.n, equal_var=not welch)
        t, p = float(res.statistic), float(res.pvalue)
        diff = b.mean - a.mean
        va, vb = a.sd**2 / a.n, b.sd**2 / b.n
        if welch:
            se = math.sqrt(va + vb)
            df = (va + vb) ** 2 / (va**2 / (a.n - 1) + vb**2 / (b.n - 1))
            name = "Unpaired t test with Welch's correction"
        else:
            df = a.n + b.n - 2
            sp2 = ((a.n - 1) * a.sd**2 + (b.n - 1) * b.sd**2) / df
            se = math.sqrt(sp2 * (1 / a.n + 1 / b.n))
            name = "Unpaired t test"
        extra = []
    tc = float(stats.t.ppf(0.975, df))
    lo, hi = diff - tc * se, diff + tc * se
    rows = [
        ("Test", name),
        ("P value", fmt_p(p)),
        ("P value summary", stars(p)),
        ("Significantly different (P < 0.05)?", "Yes" if p < 0.05 else "No"),
        ("t, df", f"t = {abs(t):.4g}, df = {df:.4g}"),
        (f"Difference ({b.name} − {a.name})", f"{g4(diff)} ± {g4(se)}"),
        ("95% CI of difference", f"{g4(lo)} to {g4(hi)}"),
        ("R squared (eta squared)", g4(t**2 / (t**2 + df))),
        *extra,
    ]
    return {"name": name, "rows": rows, "comparisons": [_comparison(0, 1, a, b, diff, lo, hi, p)]}


def mann_whitney(cells: list[Cell]) -> dict:
    _need(cells, k=2, raw=True, min_n=1)
    a, b = cells
    res = stats.mannwhitneyu(a.values, b.values, alternative="two-sided")
    p = float(res.pvalue)
    md = float(np.median(b.values) - np.median(a.values))
    rows = [
        ("Test", "Mann-Whitney test"),
        ("P value", fmt_p(p)),
        ("P value summary", stars(p)),
        ("Significantly different (P < 0.05)?", "Yes" if p < 0.05 else "No"),
        ("Mann-Whitney U", g4(float(min(res.statistic, a.n * b.n - res.statistic)))),
        (f"Difference of medians ({b.name} − {a.name})", g4(md)),
    ]
    return {"name": "Mann-Whitney test", "rows": rows,
            "comparisons": [_comparison(0, 1, a, b, md, float("nan"), float("nan"), p)]}


# ------------------------------------------------------------ one-way
def _anova_parts(cells: list[Cell]):
    N = sum(c.n for c in cells)
    gm = sum(c.n * c.mean for c in cells) / N
    ssb = sum(c.n * (c.mean - gm) ** 2 for c in cells)
    ssw = sum((c.n - 1) * c.sd**2 for c in cells if c.n > 1)
    dfb, dfw = len(cells) - 1, N - len(cells)
    return ssb, ssw, dfb, dfw


def posthoc_pairs(cells: list[Cell], mse: float, df: float, method: str, row=None,
                  family: int | None = None, idx: list[int] | None = None) -> list[dict]:
    """Multiple comparisons from summary statistics and a pooled MSE.

    method: tukey (all pairs, Tukey–Kramer) | sidak (all pairs) | sidak_control (each vs first).
    """
    idx = idx or list(range(len(cells)))
    k = len(cells)
    if method == "sidak_control":
        pairs = [(0, j) for j in range(1, k)]
    else:
        pairs = list(combinations(range(k), 2))
    m = family or len(pairs)
    out = []
    for i, j in pairs:
        a, b = cells[i], cells[j]
        diff = b.mean - a.mean
        if method == "tukey":
            se = math.sqrt(mse / 2 * (1 / a.n + 1 / b.n))
            q = abs(diff) / se if se > 0 else float("inf")
            p = float(stats.studentized_range.sf(q, k, df))
            qc = float(stats.studentized_range.ppf(0.95, k, df))
            lo, hi = diff - qc * se, diff + qc * se
        else:
            se = math.sqrt(mse * (1 / a.n + 1 / b.n))
            t = abs(diff) / se if se > 0 else float("inf")
            p_raw = float(2 * stats.t.sf(t, df))
            p = float(1 - (1 - p_raw) ** m)
            tc = float(stats.t.ppf(1 - (1 - 0.95 ** (1 / m)) / 2, df))
            lo, hi = diff - tc * se, diff + tc * se
        out.append(_comparison(idx[i], idx[j], a, b, diff, lo, hi, min(p, 1.0), row))
    return out


def dunnett(cells: list[Cell]) -> list[dict]:
    _need(cells, min_k=2, raw=True)
    ctrl, others = cells[0], cells[1:]
    res = stats.dunnett(*[c.values for c in others], control=ctrl.values)
    ci = res.confidence_interval(0.95)
    return [_comparison(0, j + 1, ctrl, c, c.mean - ctrl.mean, float(ci.low[j]), float(ci.high[j]),
                        float(res.pvalue[j])) for j, c in enumerate(others)]


POSTHOC_NAMES = {"tukey": "Tukey's multiple comparisons", "dunnett": "Dunnett's multiple comparisons (vs first column)",
                 "sidak": "Šídák's multiple comparisons", "none": ""}


def anova_oneway(cells: list[Cell], posthoc: str) -> dict:
    _need(cells, min_k=2)
    ssb, ssw, dfb, dfw = _anova_parts(cells)
    if dfw <= 0:
        raise StatsError("Not enough values for ANOVA (need more values than groups).")
    msb, msw = ssb / dfb, ssw / dfw
    F = msb / msw if msw > 0 else float("inf")
    p = float(stats.f.sf(F, dfb, dfw))
    rows = [
        ("Test", "Ordinary one-way ANOVA"),
        ("F", g4(F)),
        ("DFn, DFd", f"{dfb:g}, {dfw:g}"),
        ("P value", fmt_p(p)),
        ("P value summary", stars(p)),
        ("Significant diff. among means (P < 0.05)?", "Yes" if p < 0.05 else "No"),
        ("R squared", g4(ssb / (ssb + ssw) if ssb + ssw > 0 else float("nan"))),
        ("Residual (within) MS", g4(msw)),
    ]
    if posthoc == "dunnett":
        comps = dunnett(cells)
    elif posthoc in ("tukey", "sidak"):
        comps = posthoc_pairs(cells, msw, dfw, posthoc)
    else:
        comps = []
    name = "One-way ANOVA" + (f" + {POSTHOC_NAMES[posthoc]}" if comps else "")
    return {"name": name, "rows": rows, "comparisons": comps, "posthoc": POSTHOC_NAMES.get(posthoc, "")}


def dunn(cells: list[Cell]) -> list[dict]:
    """Dunn's multiple comparisons after Kruskal–Wallis (all pairs).

    z = (R̄i − R̄j) / sqrt((N(N+1)/12 − Σ(t³−t)/(12(N−1))) · (1/ni + 1/nj)),
    two-sided P adjusted for the number of comparisons (Bonferroni, as in Prism).
    ``diff`` is the mean-rank difference (j − i); no CI is reported.
    """
    allv = np.concatenate([c.values for c in cells])
    ranks = stats.rankdata(allv)
    N = len(allv)
    _, counts = np.unique(allv, return_counts=True)
    tie = float(np.sum(counts**3 - counts)) / (12 * (N - 1)) if N > 1 else 0.0
    var0 = N * (N + 1) / 12 - tie
    mean_rank, start = [], 0
    for c in cells:
        mean_rank.append(float(ranks[start:start + len(c.values)].mean()))
        start += len(c.values)
    pairs = list(combinations(range(len(cells)), 2))
    out = []
    for i, j in pairs:
        a, b = cells[i], cells[j]
        se = math.sqrt(var0 * (1 / len(a.values) + 1 / len(b.values)))
        z = (mean_rank[j] - mean_rank[i]) / se if se > 0 else float("inf")
        p = min(1.0, float(2 * stats.norm.sf(abs(z))) * len(pairs))
        out.append(_comparison(i, j, a, b, mean_rank[j] - mean_rank[i], float("nan"), float("nan"), p))
    return out


def kruskal(cells: list[Cell], posthoc: str = "dunn") -> dict:
    _need(cells, min_k=2, raw=True, min_n=1)
    res = stats.kruskal(*[c.values for c in cells])
    p = float(res.pvalue)
    rows = [
        ("Test", "Kruskal-Wallis test"),
        ("Kruskal-Wallis statistic", g4(float(res.statistic))),
        ("P value", fmt_p(p)),
        ("P value summary", stars(p)),
        ("Do the medians vary significantly (P < 0.05)?", "Yes" if p < 0.05 else "No"),
    ]
    if posthoc == "none" or len(cells) < 3:
        return {"name": "Kruskal-Wallis test", "rows": rows, "comparisons": []}
    return {"name": "Kruskal-Wallis test + Dunn's multiple comparisons", "rows": rows,
            "comparisons": dunn(cells), "posthoc": "Dunn's multiple comparisons (mean rank diff.)"}


# ------------------------------------------------------------ two-way
def anova_twoway(grid: list[list[Cell]], row_labels: list[str], posthoc: str) -> dict:
    """Two-way ANOVA (Type III SS) from cell summaries — works for unbalanced data.

    ``grid[r][c]`` = cell for row factor level r and column (data set) c.
    Because the full model is saturated on cells, each term's SS equals the
    n-weighted lack of fit of the cell means when that term is dropped.
    """
    R, C = len(grid), len(grid[0]) if grid else 0
    if R < 2 or C < 2:
        raise StatsError("Two-way ANOVA needs at least 2 rows and 2 data sets with data.")
    cells = [c for row in grid for c in row]
    for r, row in enumerate(grid):
        for c in row:
            if not (c.n >= 1) or not np.isfinite(c.mean):
                raise StatsError(f"Every cell needs data (empty: row '{row_labels[r]}', data set '{c.name}').")
    N = sum(c.n for c in cells)
    df_err = N - R * C
    if df_err <= 0:
        raise StatsError("Two-way ANOVA needs replicates (more than one value in some cells).")
    ss_within = sum((c.n - 1) * c.sd**2 for c in cells if c.n > 1 and np.isfinite(c.sd))
    if not all(c.raw for c in cells) and any(c.n > 1 and not np.isfinite(c.sd) for c in cells):
        raise StatsError("Enter SD/SEM for every cell.")

    def eff(level, levels):  # effect (sum-to-zero) coding
        v = np.zeros(levels - 1)
        if level < levels - 1:
            v[level] = 1
        else:
            v[:] = -1
        return v

    y = np.array([c.mean for c in cells])
    w = np.sqrt(np.array([c.n for c in cells]))
    A = np.array([eff(r, R) for r in range(R) for _ in range(C)])
    B = np.array([eff(c, C) for _ in range(R) for c in range(C)])
    AB = np.einsum("ni,nj->nij", A, B).reshape(len(cells), -1)
    one = np.ones((len(cells), 1))

    def sse(*blocks):
        X = np.hstack([one, *blocks]) * w[:, None]
        beta, *_ = np.linalg.lstsq(X, y * w, rcond=None)
        return float(np.sum((y * w - X @ beta) ** 2))

    terms = {"Interaction": (sse(A, B), (R - 1) * (C - 1)),
             "Row factor": (sse(B, AB), R - 1),
             "Column factor": (sse(A, AB), C - 1)}
    mse = ss_within / df_err
    gm = sum(c.n * c.mean for c in cells) / N
    ss_total = ss_within + sum(c.n * (c.mean - gm) ** 2 for c in cells)
    rows = [("Test", "Two-way ANOVA (Type III sums of squares)")]
    for name, (ss, df) in terms.items():
        F = (ss / df) / mse if mse > 0 else float("inf")
        p = float(stats.f.sf(F, df, df_err))
        pct = 100 * ss / ss_total if ss_total > 0 else float("nan")
        ptxt = "P < 0.0001" if p < 1e-4 else f"P = {fmt_p(p)}"
        rows.append((name, f"F ({df:g}, {df_err:g}) = {g4(F)}, {ptxt} {stars(p)} · {pct:.2f}% of variation"))
    rows.append(("Residual MS (DF)", f"{g4(mse)} ({df_err:g})"))

    comps: list[dict] = []
    if posthoc in ("tukey", "sidak"):
        pairs_per_row = C * (C - 1) // 2
        for r, row in enumerate(grid):
            comps += posthoc_pairs(row, mse, df_err, posthoc, row=r,
                                   family=pairs_per_row * R if posthoc == "sidak" else None)
    name = "Two-way ANOVA" + (f" + {POSTHOC_NAMES[posthoc]} within each row" if comps else "")
    return {"name": name, "rows": rows, "comparisons": comps, "posthoc": POSTHOC_NAMES.get(posthoc, "")}
