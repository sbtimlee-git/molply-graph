"""User-defined equations, e.g. ``Y = Plateau*(1 - exp(-K*X)) + Y0``.

The expression is parsed with :mod:`ast` and only a small whitelist of nodes
is accepted (numbers, the variable X, parameter names, + - * / ^ and a few
math functions), so it is safe to evaluate untrusted text from the UI.
Every other identifier becomes a fitted parameter, in order of appearance.
"""
from __future__ import annotations

import ast
import re

import numpy as np

from .models import Model

FUNCS = {
    "exp": np.exp, "ln": np.log, "log": np.log, "log10": np.log10, "log2": np.log2, "sqrt": np.sqrt,
    "abs": np.abs, "sin": np.sin, "cos": np.cos, "tan": np.tan, "arctan": np.arctan, "atan": np.arctan,
    "tanh": np.tanh, "sinh": np.sinh, "cosh": np.cosh, "erf": None,  # filled lazily (scipy)
}
CONSTS = {"pi": float(np.pi), "e": float(np.e)}
_ALLOWED = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Call, ast.Name, ast.Load, ast.Constant,
            ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow, ast.USub, ast.UAdd)
MAX_LEN = 400
MAX_PARAMS = 12


class EquationError(ValueError):
    """The equation text is not a valid model."""


def _funcs() -> dict:
    if FUNCS["erf"] is None:
        from scipy.special import erf
        FUNCS["erf"] = erf
    return FUNCS


def parse_equation(text: str) -> tuple[ast.Expression, list[str]]:
    """Validate ``[Y =] expr`` and return (tree, parameter names)."""
    src = (text or "").strip()
    if not src:
        raise EquationError("Enter an equation, e.g. Y = A*exp(-K*X) + C")
    if len(src) > MAX_LEN:
        raise EquationError(f"Equation is too long (max {MAX_LEN} characters)")
    src = re.sub(r"^\s*[Yy]\s*=", "", src).strip().replace("^", "**").replace("·", "*").replace("×", "*")
    src = src.replace("−", "-")
    try:
        tree = ast.parse(src, mode="eval")
    except SyntaxError as exc:
        raise EquationError(f"Could not parse equation: {exc.msg}") from exc

    params: list[str] = []
    has_x = False
    for node in ast.walk(tree):
        if not isinstance(node, _ALLOWED):
            label = {"Attribute": "Attribute access (a.b)"}.get(type(node).__name__, type(node).__name__)
            raise EquationError(f"{label} is not allowed in equations")
        if isinstance(node, ast.Constant) and not isinstance(node.value, (int, float)):
            raise EquationError("Only numeric constants are allowed")
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.func.id not in FUNCS or node.keywords or len(node.args) != 1:
                name = getattr(node.func, "id", "?")
                raise EquationError(f"Unknown function '{name}'. Allowed: {', '.join(sorted(FUNCS))}")
    # Parameter order = order of first appearance in the text (left to right).
    names = sorted((n for n in ast.walk(tree) if isinstance(n, ast.Name)), key=lambda n: (n.lineno, n.col_offset))
    call_names = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    for n in names:
        if id(n) in call_names:
            continue
        if n.id in ("X", "x"):
            has_x = True
        elif n.id in CONSTS:
            continue
        elif n.id.startswith("_"):
            raise EquationError(f"Invalid name '{n.id}'")
        elif n.id in FUNCS:
            raise EquationError(f"'{n.id}' is a function — write {n.id}(...)")
        elif n.id not in params:
            params.append(n.id)
    if not has_x:
        raise EquationError("The equation must contain X")
    if not params:
        raise EquationError("The equation has no parameters to fit")
    if len(params) > MAX_PARAMS:
        raise EquationError(f"Too many parameters (max {MAX_PARAMS})")
    return tree, params


def custom_model(text: str, initial: dict | None = None) -> Model:
    """Build a fit-ready :class:`Model` from equation text and initial values."""
    tree, params = parse_equation(text)
    code = compile(tree, "<equation>", "eval")
    funcs = _funcs()
    initial = initial or {}

    def func(x, *p):
        env = {"__builtins__": {}, **funcs, **CONSTS, "X": x, "x": x, **dict(zip(params, p))}
        with np.errstate(all="ignore"):
            out = eval(code, env)  # noqa: S307 - AST whitelisted above
        return np.broadcast_to(np.asarray(out, dtype=float), np.shape(x)).astype(float)

    def guess(x, y):
        out = []
        for name in params:
            v = initial.get(name)
            try:
                out.append(float(v) if v not in (None, "") else 1.0)
            except (TypeError, ValueError) as exc:
                raise EquationError(f"Initial value for {name} is not a number") from exc
        return out

    shown = "Y = " + re.sub(r"^\s*[Yy]\s*=", "", text).strip()
    return Model("custom", "User-defined equation", shown, tuple(params), func, guess,
                 note="Fitted from your initial values (blank = 1). Adjust them if the fit fails.")
