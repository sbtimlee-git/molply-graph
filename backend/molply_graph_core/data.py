"""Reading spreadsheets and replicate preprocessing."""
from __future__ import annotations

import io
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    import pandas as pd


def read_table(content: bytes, filename: str) -> "pd.DataFrame":
    """Load CSV / TSV / XLSX bytes into a DataFrame (first row = header)."""
    import pandas as pd

    ext = Path(filename).suffix.lower()
    buf = io.BytesIO(content)
    if ext in (".xlsx", ".xlsm", ".xls"):
        df = pd.read_excel(buf)
    elif ext in (".tsv", ".txt"):
        df = pd.read_csv(buf, sep="\t")
    else:
        df = pd.read_csv(buf, sep=None, engine="python")  # sniff , ; \t
    df = df.dropna(how="all").dropna(axis=1, how="all")
    df.columns = [str(c).strip() for c in df.columns]
    return df


def to_grid(df: "pd.DataFrame") -> dict:
    """DataFrame -> {"columns": [...], "rows": [[float | None]]} (non-numeric -> None)."""
    import pandas as pd

    num = df.apply(pd.to_numeric, errors="coerce")
    rows = [[None if pd.isna(v) else float(v) for v in r] for r in num.itertuples(index=False)]
    return {"columns": list(df.columns), "rows": rows}


def transform_x(x, mode: str = "none") -> np.ndarray:
    x = np.asarray(x, dtype=float)
    if mode == "none":
        return x
    if mode == "log10":
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.where(x > 0, np.log10(x), np.nan)
    raise ValueError(f"Unknown x transform '{mode}'")


def summarize_replicates(Y) -> dict[str, np.ndarray]:
    """Row-wise mean / SD / SEM / n of a (rows x replicates) array with NaNs."""
    Y = np.atleast_2d(np.asarray(Y, dtype=float))
    n = np.sum(np.isfinite(Y), axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = np.where(n > 0, np.nansum(Y, axis=1) / np.maximum(n, 1), np.nan)
        dev = np.where(np.isfinite(Y), (Y - mean[:, None]) ** 2, 0.0)
        sd = np.where(n > 1, np.sqrt(dev.sum(axis=1) / np.maximum(n - 1, 1)), np.nan)
        sem = sd / np.sqrt(n)
    return {"mean": mean, "sd": sd, "sem": sem, "n": n}


def flatten_points(x, Y) -> tuple[np.ndarray, np.ndarray]:
    """All individual replicate points (Prism fits every replicate by default)."""
    x = np.asarray(x, dtype=float)
    Y = np.atleast_2d(np.asarray(Y, dtype=float))
    xs = np.repeat(x, Y.shape[1])
    ys = Y.ravel()
    ok = np.isfinite(xs) & np.isfinite(ys)
    return xs[ok], ys[ok]
