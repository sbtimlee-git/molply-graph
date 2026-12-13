"""Model comparison (Prism "Compare" tab).

* Extra sum-of-squares F test — only valid for *nested* models (the simpler
  model is a special case of the more complex one).
* Akaike's Information Criterion, small-sample corrected (AICc) — works for
  nested and non-nested models; reports the probability each model is correct.

Two questions are supported:
1. Which of two models fits a data set better?        -> :func:`compare_two`
2. Does one curve adequately fit all data sets?       -> :func:`compare_shared`
   (null: one shared curve; alternative: separate curves per data set)
"""
from __future__ import annotations

import math

from scipy import stats


def aicc(sse: float, n: int, k: int) -> float:
    """AICc for least squares with k fitted parameters (+1 for the variance)."""
    K = k + 1
    if sse <= 0 or n - K - 1 <= 0:
        return float("nan")
    return n * math.log(sse / n) + 2 * K + 2 * K * (K + 1) / (n - K - 1)


def _f_test(ss_null: float, df_null: int, ss_alt: float, df_alt: int, alpha: float) -> dict:
    """Null = simpler (more df). Returns F, DFn, DFd, P and the preferred side."""
    dfn, dfd = df_null - df_alt, df_alt
    if dfn <= 0 or dfd <= 0 or ss_alt <= 0:
        return {"f": None, "dfn": dfn, "dfd": dfd, "p": None, "prefer_alt": None}
    F = ((ss_null - ss_alt) / dfn) / (ss_alt / dfd)
    p = float(stats.f.sf(F, dfn, dfd)) if F > 0 else 1.0
    return {"f": float(F), "dfn": dfn, "dfd": dfd, "p": p, "prefer_alt": p < alpha}


def _aicc_block(name_a: str, aic_a: float, name_b: str, aic_b: float) -> dict:
    if not (math.isfinite(aic_a) and math.isfinite(aic_b)):
        return {"aicc_a": None, "aicc_b": None, "delta": None, "prob_a": None, "prob_b": None, "preferred": None}
    delta = aic_b - aic_a  # > 0 -> A is better
    prob_a = 1.0 / (1.0 + math.exp(-0.5 * delta)) if delta > -1400 else 0.0
    return {"aicc_a": aic_a, "aicc_b": aic_b, "delta": delta, "prob_a": prob_a, "prob_b": 1 - prob_a,
            "preferred": name_a if prob_a >= 0.5 else name_b}


def compare_two(name_a: str, fit_a: dict, name_b: str, fit_b: dict, alpha: float = 0.05) -> dict:
    """Compare two fits of the same data. ``fit_*`` are FitResult dicts."""
    n = fit_a["n"]
    ka, kb = len(fit_a["params"]), len(fit_b["params"])
    out = {
        "kind": "models", "a": name_a, "b": name_b, "n": n, "k_a": ka, "k_b": kb,
        "sse_a": fit_a["sse"], "sse_b": fit_b["sse"], "df_a": fit_a["dof"], "df_b": fit_b["dof"],
        **_aicc_block(name_a, aicc(fit_a["sse"], n, ka), name_b, aicc(fit_b["sse"], n, kb)),
        "f": None, "dfn": None, "dfd": None, "p": None, "f_preferred": None, "f_note": None,
    }
    if ka == kb:
        out["f_note"] = "Same number of parameters — models are not nested; use AICc."
        return out
    # Null hypothesis = simpler model.
    simple, complex_ = (("a", "b") if ka < kb else ("b", "a"))
    names = {"a": name_a, "b": name_b}
    ft = _f_test(out[f"sse_{simple}"], out[f"df_{simple}"], out[f"sse_{complex_}"], out[f"df_{complex_}"], alpha)
    out.update(f=ft["f"], dfn=ft["dfn"], dfd=ft["dfd"], p=ft["p"])
    if ft["prefer_alt"] is not None:
        out["f_preferred"] = names[complex_] if ft["prefer_alt"] else names[simple]
    out["f_note"] = f"Valid only if {names[simple]} is a special case of {names[complex_]} (nested models)."
    return out


def compare_shared(shared_fit: dict, separate_fits: list[dict], alpha: float = 0.05) -> dict:
    """Null: one curve fits all data sets. Alternative: a separate curve per data set."""
    k = len(shared_fit["params"])
    m = len(separate_fits)
    N = shared_fit["n"]
    ss_null, df_null = shared_fit["sse"], shared_fit["dof"]
    ss_alt = sum(f["sse"] for f in separate_fits)
    df_alt = sum(f["dof"] for f in separate_fits)
    ft = _f_test(ss_null, df_null, ss_alt, df_alt, alpha)
    ab = _aicc_block("One curve for all data sets", aicc(ss_null, N, k),
                     "Separate curves", aicc(ss_alt, N, k * m))
    return {
        "kind": "shared", "n": N, "k_shared": k, "k_separate": k * m, "data_sets": m,
        "sse_shared": ss_null, "df_shared": df_null, "sse_separate": ss_alt, "df_separate": df_alt,
        "f": ft["f"], "dfn": ft["dfn"], "dfd": ft["dfd"], "p": ft["p"],
        "f_preferred": None if ft["prefer_alt"] is None else
        ("Separate curves" if ft["prefer_alt"] else "One curve for all data sets"),
        **ab,
    }


def compare_param(glob: dict, separate_fits: list[dict], alpha: float = 0.05) -> dict:
    """Null: ``glob['param']`` shared by all data sets. Alternative: separate fits."""
    p = glob["param"]
    k_sep = sum(len(f["params"]) for f in separate_fits)
    ss_alt = sum(f["sse"] for f in separate_fits)
    df_alt = sum(f["dof"] for f in separate_fits)
    ft = _f_test(glob["sse"], glob["dof"], ss_alt, df_alt, alpha)
    null_name, alt_name = f"Shared {p}", f"Different {p} for each data set"
    return {
        "kind": "param", "param": p, "n": glob["n"], "data_sets": len(separate_fits),
        "k_shared": glob["k"], "k_separate": k_sep,
        "sse_shared": glob["sse"], "df_shared": glob["dof"], "sse_separate": ss_alt, "df_separate": df_alt,
        "shared_value": glob["value"], "shared_se": glob["se"],
        "shared_ci_low": glob["ci_low"], "shared_ci_high": glob["ci_high"],
        "f": ft["f"], "dfn": ft["dfn"], "dfd": ft["dfd"], "p": ft["p"],
        "f_preferred": None if ft["prefer_alt"] is None else (alt_name if ft["prefer_alt"] else null_name),
        **_aicc_block(null_name, aicc(glob["sse"], glob["n"], glob["k"]), alt_name, aicc(ss_alt, glob["n"], k_sep)),
    }
