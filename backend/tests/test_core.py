import numpy as np
import pytest
from fastapi.testclient import TestClient

import molply_graph_core as core
from api.main import app
from molply_graph_core.models import four_pl

rng = np.random.default_rng(0)


def test_linear_exact():
    x = np.arange(10.0)
    r = core.fit_model("linear", x, 2 * x + 1)
    assert r.params[0].value == pytest.approx(2)
    assert r.params[1].value == pytest.approx(1)
    assert r.r_squared == pytest.approx(1)


def test_4pl_recovers_ec50():
    x = np.repeat(np.linspace(-9, -4, 11), 3)
    y = four_pl(x, 5, 100, -6.5, 1.2) + rng.normal(0, 3, x.size)
    r = core.fit_model("4pl", x, y)
    p = {q.name: q for q in r.params}
    assert p["LogEC50"].value == pytest.approx(-6.5, abs=0.1)
    assert p["LogEC50"].ci_low < -6.5 < p["LogEC50"].ci_high
    assert r.derived["EC50"] == pytest.approx(10**p["LogEC50"].value)
    assert all(lo <= y <= hi for lo, y, hi in zip(r.conf_low, r.curve_y, r.conf_high))


def test_4pl_inhibition_curve():
    x = np.linspace(-9, -4, 12)
    r = core.fit_model("4pl", x, four_pl(x, 0, 100, -7, -1))
    assert {q.name: q.value for q in r.params}["HillSlope"] == pytest.approx(-1, abs=1e-3)


@pytest.mark.parametrize("mid,fn,true", [
    ("michaelis_menten", lambda x: 50 * x / (2 + x), 50),
    ("one_phase_decay", lambda x: 90 * np.exp(-0.5 * x) + 10, 100),
    ("exp_growth", lambda x: 3 * np.exp(0.3 * x), 3),
])
def test_other_models(mid, fn, true):
    x = np.linspace(0.1, 10, 15)
    r = core.fit_model(mid, x, fn(x))
    assert r.params[0].value == pytest.approx(true, rel=1e-3)


def test_too_few_points():
    with pytest.raises(core.FitError):
        core.fit_model("4pl", [1, 2, 3], [1, 2, 3])


def test_replicate_summary():
    s = core.summarize_replicates([[1, 2, 3], [4, np.nan, 6]])
    assert s["mean"].tolist() == [2, 5]
    assert s["n"].tolist() == [3, 2]
    assert s["sd"][0] == pytest.approx(1)


def test_api_roundtrip():
    c = TestClient(app)
    csv = b"Dose,A_1,A_2\n0.001,5,6\n0.01,20,22\n0.1,50,48\n1,80,83\n10,95,97\n"
    grid = c.post("/api/upload", files={"file": ("d.csv", csv)}).json()
    assert grid["columns"] == ["Dose", "A_1", "A_2"]
    body = {"x": [r[0] for r in grid["rows"]],
            "series": [{"name": "A", "Y": [r[1:] for r in grid["rows"]]}],
            "model": "4pl", "x_transform": "log10"}
    res = c.post("/api/analyze", json=body).json()
    assert res["series"][0]["fit"]["r_squared"] > 0.98
    for fmt in ("png", "svg", "pdf"):
        r = c.post("/api/export", json={**body, "format": fmt, "style": {"band": "confidence"}})
        assert r.status_code == 200 and len(r.content) > 1000


def test_bridge_matches_api():
    import base64
    import json

    from molply_graph_core import bridge

    body = {"x": [1, 2, 3, 4, 5], "series": [{"name": "A", "Y": [[2.1], [3.9], [6.2], [7.8], [10.1]]}],
            "model": "linear"}
    res = json.loads(bridge.analyze_json(json.dumps(body)))
    assert res["series"][0]["fit"]["params"][0]["value"] == pytest.approx(2, abs=0.1)
    png = base64.b64decode(bridge.export_b64(json.dumps({**body, "format": "png", "style": {"dpi": 72}})))
    assert png[:4] == b"\x89PNG"
    grid = json.loads(bridge.upload_json(b"X,Y\n1,2\n3,4\n", "a.csv"))
    assert grid["rows"] == [[1.0, 2.0], [3.0, 4.0]]
    with pytest.raises(ValueError):
        bridge.analyze_json(json.dumps({**body, "model": "nope"}))


def test_summary_mean_sd_n():
    x = [1, 2, 3, 4, 5]
    req = core.XYAnalysisRequest(
        x=x, series=[core.SeriesInput("S", mean=[2, 4, 6, 8, 10], sd=[1, 1, 2, 2, None], n=[4, 4, 4, 4, 4])],
        model="linear", error="sem")
    s = core.run_xy_analysis(req)["series"][0]
    assert s["err"][:4] == pytest.approx([0.5, 0.5, 1, 1])
    assert s["err"][4] is None
    assert s["fit"]["n"] == 5  # fits the 5 means
    assert s["fit"]["params"][0]["value"] == pytest.approx(2)


def test_summary_mean_sem_n_api():
    c = TestClient(app)
    body = {"x": [1, 2, 3], "series": [{"name": "S", "mean": [1, 2, 3], "sem": [1, 1, 1], "n": [4, 9, 16]}],
            "error": "sd"}
    s = c.post("/api/analyze", json=body).json()["series"][0]
    assert s["err"] == pytest.approx([2, 3, 4])
    bad = c.post("/api/analyze", json={"x": [1], "series": [{"name": "S"}]})
    assert bad.status_code == 422


def test_styled_export_and_residuals():
    c = TestClient(app)
    x = [1e-9, 1e-8, 1e-7, 1e-6, 1e-5]
    body = {"x": x, "series": [{"name": "A", "Y": [[5], [20], [50], [80], [95]]}], "model": "4pl",
            "x_transform": "log10"}
    res = c.post("/api/analyze", json=body).json()["series"][0]["fit"]
    assert len(res["resid_x"]) == 5 and len(res["resid_y"]) == 5
    # raw X on a log axis: curve sampled geometrically
    mm = {"x": [0.1, 1, 10, 100], "series": [{"name": "E", "Y": [[9], [50], [91], [99]]}],
          "model": "michaelis_menten", "x_scale": "log"}
    cx = c.post("/api/analyze", json=mm).json()["series"][0]["fit"]["curve_x"]
    assert cx[1] / cx[0] == pytest.approx(cx[2] / cx[1])
    style = {"x_scale": "log", "y_scale": "log", "points": "individual", "marker_size": 10, "line_width": 3,
             "legend": True, "series": [{"color": "#00aa00", "marker": "diamond"}], "x_min": 0.05}
    r = c.post("/api/export", json={**mm, "format": "svg", "style": style})
    assert r.status_code == 200 and b"#00aa00" in r.content


def test_4pl_raw_matches_log_form():
    d = np.repeat(np.logspace(-9, -4, 11), 3)
    y = four_pl(np.log10(d), 5, 100, -6.5, 1.2) + rng.normal(0, 3, d.size)
    raw = core.fit_model("4pl_raw", d, y, log_x_grid=True)
    log = core.fit_model("4pl", np.log10(d), y)
    assert raw.derived["LogEC50"] == pytest.approx({p.name: p.value for p in log.params}["LogEC50"], abs=1e-3)
    assert raw.r_squared == pytest.approx(log.r_squared, abs=1e-6)


# ------------------------------------------------------------ v0.3 statistics
from molply_graph_core.groups import analyze_groups  # noqa: E402
from scipy import stats as sps  # noqa: E402

GROUPS = [[1, 2, 3, 2.5, 2.2], [3, 4, 5, 4.4], [6, 7, 6.5, 8, 7.1, 6.8]]


def _col(test, posthoc="tukey", summary=False):
    gs = []
    for i, v in enumerate(GROUPS):
        v = np.array(v, float)
        gs.append({"name": f"G{i}", "mean": v.mean(), "sd": v.std(ddof=1), "n": len(v)} if summary
                  else {"name": f"G{i}", "values": v.tolist()})
    return analyze_groups({"table_type": "column", "groups": gs, "test": test, "posthoc": posthoc})


def test_oneway_and_tukey_match_scipy():
    r = _col("anova1", "tukey")
    F = float(r["test"]["rows"][1][1])
    assert F == pytest.approx(sps.f_oneway(*GROUPS).statistic, rel=1e-3)
    ref = sps.tukey_hsd(*GROUPS)
    for c in r["test"]["comparisons"]:
        assert c["p"] == pytest.approx(ref.pvalue[c["i"], c["j"]], abs=2e-3)
    # same answer from Mean/SD/N
    rs = _col("anova1", "tukey", summary=True)
    assert [c["p"] for c in rs["test"]["comparisons"]] == pytest.approx([c["p"] for c in r["test"]["comparisons"]])


def test_two_group_tests_match_scipy():
    a, b = GROUPS[0], GROUPS[1]
    body = {"table_type": "column", "groups": [{"name": "A", "values": a}, {"name": "B", "values": b}]}
    for test, ref in (("t_unpaired", sps.ttest_ind(a, b).pvalue), ("t_welch", sps.ttest_ind(a, b, equal_var=False).pvalue),
                      ("mann_whitney", sps.mannwhitneyu(a, b).pvalue)):
        r = analyze_groups({**body, "test": test})
        assert r["test"]["comparisons"][0]["p"] == pytest.approx(ref, rel=1e-6)
    paired = analyze_groups({"table_type": "column", "test": "t_paired", "groups": [
        {"name": "Before", "values": [1, 2, 3, None]}, {"name": "After", "values": [2, 2.5, 4.5, 9]}]})
    assert paired["test"]["comparisons"][0]["p"] == pytest.approx(sps.ttest_rel([1, 2, 3], [2, 2.5, 4.5]).pvalue)


def test_raw_only_tests_explain_summary_limitation():
    r = _col("anova1", "dunnett", summary=True)
    assert "individual values" in r["test"]["error"]


def test_two_way_matches_statsmodels_unbalanced():
    import pandas as pd
    import statsmodels.api as sm
    import statsmodels.formula.api as smf

    data = {("D1", "WT"): [1, 2, 1.5], ("D1", "KO"): [1.2, 2.1], ("D2", "WT"): [2, 3, 2.5, 2.8],
            ("D2", "KO"): [4, 5, 4.5], ("D3", "WT"): [3, 4, 3.2], ("D3", "KO"): [7, 8, 7.4, 7.9]}
    df = pd.DataFrame([(r, c, v) for (r, c), vs in data.items() for v in vs], columns=["row", "col", "y"])
    m = smf.ols("y ~ C(row, Sum) * C(col, Sum)", data=df).fit()
    ref = sm.stats.anova_lm(m, typ=3)
    body = {"table_type": "grouped", "rows": ["D1", "D2", "D3"], "test": "anova2", "posthoc": "none",
            "datasets": [{"name": c, "cells": [{"values": data[(r, c)]} for r in ("D1", "D2", "D3")]}
                         for c in ("WT", "KO")]}
    rows = dict(analyze_groups(body)["test"]["rows"])
    for name, key in (("Interaction", "C(row, Sum):C(col, Sum)"), ("Row factor", "C(row, Sum)"),
                      ("Column factor", "C(col, Sum)")):
        F = float(rows[name].split("= ")[1].split(",")[0])
        assert F == pytest.approx(ref.loc[key, "F"], rel=1e-4)


def test_brackets_do_not_overlap():
    r = analyze_groups({"table_type": "column", "test": "anova1", "posthoc": "tukey", "show_ns": True,
                        "groups": [{"name": f"G{i}", "values": v} for i, v in enumerate(GROUPS)]})
    br = r["brackets"]
    assert len(br) == 3
    for a in br:
        for b in br:
            if a is not b and a["x1"] <= b["x2"] and b["x1"] <= a["x2"]:
                assert abs(a["y"] - b["y"]) > 1e-9
    assert r["y_extent"] > max(b["y"] for b in br)


def test_groups_api_and_export():
    c = TestClient(app)
    col = {"table_type": "column", "test": "anova1", "posthoc": "tukey", "plot": "dot",
           "groups": [{"name": f"G{i}", "values": v} for i, v in enumerate(GROUPS)]}
    assert len(c.post("/api/analyze_groups", json=col).json()["brackets"]) == 3
    grp = {"table_type": "grouped", "rows": ["D1", "D2"], "test": "anova2", "posthoc": "sidak",
           "datasets": [{"name": "WT", "cells": [{"mean": 1, "sd": 0.5, "n": 3}, {"mean": 2, "sd": 0.5, "n": 3}]},
                        {"name": "KO", "cells": [{"mean": 1.1, "sd": 0.5, "n": 3}, {"mean": 5, "sd": 0.6, "n": 3}]}]}
    res = c.post("/api/analyze_groups", json=grp).json()
    assert res["test"]["comparisons"][1]["significant"]
    for body in (col, grp):
        for fmt in ("png", "svg"):
            r = c.post("/api/export_groups", json={**body, "format": fmt, "style": {"x_rotation": 30}})
            assert r.status_code == 200 and len(r.content) > 1000
    assert c.post("/api/analyze_groups", json={**col, "test": "bogus"}).status_code == 400


# ---------------------------------------------------------------- v0.4: custom equations & model comparison
from molply_graph_core.compare import aicc, compare_two  # noqa: E402
from molply_graph_core.custom import EquationError, custom_model, parse_equation  # noqa: E402


def test_custom_equation_matches_builtin():
    x = np.linspace(0, 10, 25)
    y = 3 * np.exp(-0.4 * x) + 1 + rng.normal(0, 0.05, x.size)
    builtin = core.fit_model("one_phase_decay", x, y)
    m = custom_model("Y = (Y0 - Plateau)*exp(-K*X) + Plateau", {"Y0": 4, "Plateau": 1, "K": 0.5})
    assert m.params == ("Y0", "Plateau", "K")
    mine = core.fit_model(m, x, y)
    for a, b in zip(builtin.params, mine.params):
        assert a.value == pytest.approx(b.value, rel=1e-4)
        assert a.se == pytest.approx(b.se, rel=1e-3)
    assert mine.sse == pytest.approx(builtin.sse, rel=1e-6)
    # caret power, unicode minus, default initial values
    lin = core.fit_model(custom_model("Y = A + B*X^2 − C*X"), x, 1 + 0.5 * x**2 - 2 * x)
    assert [p.value for p in lin.params] == pytest.approx([1, 0.5, 2], abs=1e-6)


@pytest.mark.parametrize("bad", [
    "__import__('os').system('ls')", "X.__class__", "open(X)", "(lambda: X)()", "A*Y", "[X][0]*A",
    "A if X else B", "exp(X, A)", "sum(X)*A", "A", "Y = ", "X*_secret",
])
def test_custom_equation_rejects_unsafe(bad):
    with pytest.raises(EquationError):
        parse_equation(bad)


def test_compare_two_matches_statsmodels_nested_f():
    sm = pytest.importorskip("statsmodels.api")
    from statsmodels.stats.anova import anova_lm
    x = np.repeat(np.linspace(0, 5, 12), 2)
    y = 1 + 2 * x + 0.3 * x**2 + rng.normal(0, 0.8, x.size)
    lin, quad = core.fit_model("linear", x, y).to_dict(), core.fit_model("poly2", x, y).to_dict()
    c = compare_two("Linear", lin, "Quadratic", quad)
    m1 = sm.OLS(y, sm.add_constant(x)).fit()
    m2 = sm.OLS(y, sm.add_constant(np.column_stack([x, x**2]))).fit()
    t = anova_lm(m1, m2)
    assert c["f"] == pytest.approx(t["F"][1], rel=1e-6)
    assert c["p"] == pytest.approx(t["Pr(>F)"][1], rel=1e-6)
    assert c["f_preferred"] == "Quadratic"
    # AICc by formula (K = params + 1)
    n = x.size
    for k, sse, key in ((2, lin["sse"], "aicc_a"), (3, quad["sse"], "aicc_b")):
        K = k + 1
        assert c[key] == pytest.approx(n * np.log(sse / n) + 2 * K + 2 * K * (K + 1) / (n - K - 1))
    assert c["prob_a"] + c["prob_b"] == pytest.approx(1)
    assert c["preferred"] == "Quadratic"
    assert aicc(1.0, 3, 2) != aicc(1.0, 3, 2)  # NaN when n too small


def _xy_body(series, **kw):
    return {"x": list(np.linspace(0, 8, 9)), "series": series, "model": "linear", **kw}


def test_compare_models_and_shared_api():
    c = TestClient(app)
    x = np.linspace(0, 8, 9)
    ya = [[float(v + e), float(v - e)] for v, e in zip(2 * x + 1, rng.normal(0, 0.3, 9))]
    yb = [[float(v + e), float(v - e)] for v, e in zip(3 * x + 4, rng.normal(0, 0.3, 9))]
    r = c.post("/api/analyze", json=_xy_body([{"name": "A", "Y": ya}], model="custom",
               custom_equation="Y = M*X + B", compare="models", compare_model="poly2"))
    assert r.status_code == 200, r.text
    s = r.json()["series"][0]
    assert s["fit"]["equation"] == "Y = M*X + B" and s["fit_alt"]["model_id"] == "poly2"
    assert s["comparison"]["k_a"] == 2 and s["comparison"]["k_b"] == 3
    assert s["comparison"]["f_preferred"] == "User-defined equation"  # true model is linear

    r = c.post("/api/analyze", json=_xy_body([{"name": "A", "Y": ya}, {"name": "B", "Y": yb}], compare="shared"))
    body = r.json()
    cmp_ = body["comparison"]
    assert cmp_["kind"] == "shared" and cmp_["p"] < 1e-6 and cmp_["f_preferred"] == "Separate curves"
    # hand check of the F ratio
    sep = [s["fit"] for s in body["series"]]
    ss_alt, df_alt = sum(f["sse"] for f in sep), sum(f["dof"] for f in sep)
    sh = body["shared_fit"]
    F = ((sh["sse"] - ss_alt) / (sh["dof"] - df_alt)) / (ss_alt / df_alt)
    assert cmp_["f"] == pytest.approx(F)
    r = c.post("/api/analyze", json=_xy_body([{"name": "A", "Y": ya}, {"name": "A2", "Y": ya}], compare="shared"))
    assert r.json()["comparison"]["f_preferred"] == "One curve for all data sets"

    # export with comparison curves, and invalid equation -> 400
    r = c.post("/api/export", json={**_xy_body([{"name": "A", "Y": ya}, {"name": "B", "Y": yb}], compare="shared"),
                                    "format": "png"})
    assert r.status_code == 200 and r.content[:4] == b"\x89PNG"
    r = c.post("/api/analyze", json=_xy_body([{"name": "A", "Y": ya}], model="custom", custom_equation="os.system(X)"))
    assert r.status_code == 400 and "not allowed" in r.json()["detail"]


# ---------------------------------------------------------------- v0.5: Dunn, box/violin, shared-parameter fit
def _col_body(groups, **kw):
    return {"table_type": "column", "groups": [{"name": n, "values": list(map(float, v))} for n, v in groups], **kw}


def test_dunn_matches_scikit_posthocs():
    sp = pytest.importorskip("scikit_posthocs")
    import pandas as pd
    data = [("A", [2.1, 3.4, 1.9, 5.0, 3.3, 2.2]), ("B", [6.1, 5.5, 7.2, 6.6, 5.0, 8.1]),
            ("C", [3.0, 3.3, 4.1, 2.9, 5.0, 3.6]), ("D", [9.0, 7.5, 8.8, 6.6, 7.7, 8.0])]  # ties across groups
    r = core.analyze_groups(_col_body(data, test="kruskal", posthoc="dunn"))
    df = pd.DataFrame([(n, v) for n, vs in data for v in vs], columns=["g", "v"])
    ref = sp.posthoc_dunn(df, val_col="v", group_col="g", p_adjust="bonferroni")
    comps = r["test"]["comparisons"]
    assert len(comps) == 6 and "Dunn" in r["test"]["name"]
    for c in comps:
        assert c["p"] == pytest.approx(float(ref.loc[c["a"], c["b"]]), rel=1e-6)
        assert c["ci_low"] is None
    none = core.analyze_groups(_col_body(data, test="kruskal", posthoc="none"))
    assert none["test"]["comparisons"] == []


def test_box_and_violin_geometry():
    vals = list(range(1, 11)) + [40]
    r = core.analyze_groups(_col_body([("A", range(1, 11)), ("B", vals)], plot="box"))
    a = r["series"][0]["shapes"][0]
    assert (a["q1"], a["median"], a["q3"], a["lo"], a["hi"]) == (2.75, 5.5, 8.25, 1, 10)  # Prism quartiles
    b = core.analyze_groups(_col_body([("B", vals)], plot="box", whiskers="tukey"))["series"][0]["shapes"][0]
    assert b["outliers"] == [40] and b["hi"] == 10
    v = core.analyze_groups(_col_body([("A", range(1, 11))], plot="violin"))["series"][0]["shapes"][0]
    assert len(v["violin"]["y"]) == 60 and max(v["violin"]["w"]) == pytest.approx(v["half"])
    s = core.analyze_groups({"table_type": "column", "plot": "violin",
                             "groups": [{"name": "A", "mean": 5, "sd": 1, "n": 4}]})
    assert s["plot"] == "bar" and "raw values" in s["plot_error"]
    g = core.analyze_groups({"table_type": "grouped", "rows": ["r1", "r2"], "plot": "box", "datasets": [
        {"name": "WT", "cells": [{"values": [1, 2, 3, 4]}, {"values": [2, 3, 4, 5]}]},
        {"name": "KO", "cells": [{"values": [5, 6, 7, 9]}, {"values": [2, 2, 3, 3]}]}]})
    assert len(g["series"][1]["shapes"]) == 2 and g["series"][1]["shapes"][0]["median"] == 6.5
    c = TestClient(app)
    for plot in ("box", "violin"):
        r = c.post("/api/export_groups", json={**_col_body([("A", range(1, 11)), ("B", vals)], plot=plot),
                                               "format": "svg"})
        assert r.status_code == 200 and b"<svg" in r.content[:400]


def test_shared_slope_matches_statsmodels_parallel_lines():
    sm = pytest.importorskip("statsmodels.formula.api")
    import pandas as pd
    from statsmodels.stats.anova import anova_lm
    x = np.linspace(0, 10, 11)
    ya = 1.0 + 2.0 * x + rng.normal(0, 1, x.size)
    yb = 4.0 + 2.6 * x + rng.normal(0, 1, x.size)
    body = {"x": x.tolist(), "model": "linear", "compare": "param", "compare_param": "Slope",
            "series": [{"name": "A", "Y": [[v] for v in ya]}, {"name": "B", "Y": [[v] for v in yb]}]}
    r = TestClient(app).post("/api/analyze", json=body).json()
    cmp_ = r["comparison"]
    df = pd.DataFrame({"x": np.r_[x, x], "y": np.r_[ya, yb], "g": ["A"] * 11 + ["B"] * 11})
    t = anova_lm(sm.ols("y ~ x + C(g)", df).fit(), sm.ols("y ~ x * C(g)", df).fit())
    assert cmp_["kind"] == "param" and (cmp_["dfn"], cmp_["dfd"]) == (1, 18)
    assert cmp_["f"] == pytest.approx(t["F"][1], rel=1e-5)
    assert cmp_["p"] == pytest.approx(t["Pr(>F)"][1], rel=1e-5)
    common = sm.ols("y ~ x + C(g)", df).fit()
    assert cmp_["shared_value"] == pytest.approx(common.params["x"], rel=1e-5)
    assert cmp_["shared_se"] == pytest.approx(common.bse["x"], rel=1e-4)
    assert [g["name"] for g in r["global_curves"]] == ["A", "B"]


def test_shared_logec50_4pl():
    x = np.repeat(np.linspace(-9, -4, 11), 3)
    same = [four_pl(x, 0, top, -6.5, 1.0) + rng.normal(0, 2, x.size) for top in (100, 70)]
    shifted = [four_pl(x, 0, 100, ec, 1.0) + rng.normal(0, 2, x.size) for ec in (-7.0, -6.0)]

    def run(ys):
        xs = np.linspace(-9, -4, 11)
        return core.run_xy_analysis(core.XYAnalysisRequest(
            x=xs.tolist(), model="4pl", compare="param", compare_param="LogEC50",
            series=[core.SeriesInput(name=f"S{i}", Y=y.reshape(11, 3).tolist()) for i, y in enumerate(ys)]))
    a, b = run(same), run(shifted)
    assert a["comparison"]["p"] > 0.01 and a["comparison"]["shared_value"] == pytest.approx(-6.5, abs=0.1)
    assert b["comparison"]["p"] < 1e-6 and b["comparison"]["f_preferred"].startswith("Different")
    bad = core.run_xy_analysis(core.XYAnalysisRequest(
        x=np.linspace(-9, -4, 11).tolist(), model="4pl", compare="param", compare_param="Nope",
        series=[core.SeriesInput(name=f"S{i}", Y=y.reshape(11, 3).tolist()) for i, y in enumerate(same)]))
    assert "not a parameter" in bad["comparison_error"]
    png = core.render_xy(b, {"x_label": "x"}, "png")
    assert png[:4] == b"\x89PNG"


def test_receptor_binding_models():
    # One-site specific binding
    x = np.array([0.5, 1, 2, 4, 8, 16, 32, 64], dtype=float)
    y = 120.0 * x / (5.0 + x)
    r = core.fit_model("binding_one_site", x, y)
    p = {q.name: q.value for q in r.params}
    assert p["Bmax"] == pytest.approx(120.0, rel=1e-4)
    assert p["Kd"] == pytest.approx(5.0, rel=1e-4)

    # Total + nonspecific binding
    x2 = np.array([0, 0.5, 1, 2, 4, 8, 16, 32, 64, 100], dtype=float)
    y2 = 150.0 * x2 / (4.0 + x2) + 0.8 * x2 + 12.0
    r2 = core.fit_model("binding_total_ns", x2, y2)
    p2 = {q.name: q.value for q in r2.params}
    assert p2["Bmax"] == pytest.approx(150.0, rel=1e-3)
    assert p2["Kd"] == pytest.approx(4.0, rel=1e-3)
    assert p2["NS"] == pytest.approx(0.8, rel=1e-3)
    assert p2["Background"] == pytest.approx(12.0, rel=1e-3)

    # Competitive binding — one site & two sites
    lx = np.linspace(-10, -3, 15)
    y_c1 = 5.0 + 95.0 / (1.0 + 10.0 ** (lx - (-6.5)))
    rc1 = core.fit_model("binding_comp_1", lx, y_c1)
    pc1 = {q.name: q.value for q in rc1.params}
    assert pc1["LogIC50"] == pytest.approx(-6.5, abs=1e-4)
    assert rc1.derived["IC50"] == pytest.approx(10.0 ** -6.5, rel=1e-4)

    y_c2 = 10.0 + 90.0 * (0.4 / (1.0 + 10.0 ** (lx - (-8.0))) + 0.6 / (1.0 + 10.0 ** (lx - (-5.0))))
    rc2 = core.fit_model("binding_comp_2", lx, y_c2)
    pc2 = {q.name: q.value for q in rc2.params}
    ics = sorted([pc2["LogIC50_Hi"], pc2["LogIC50_Lo"]])
    assert ics[0] == pytest.approx(-8.0, abs=1e-2)
    assert ics[1] == pytest.approx(-5.0, abs=1e-2)


def test_enzyme_inhibition_and_biphasic_models():
    # Substrate inhibition
    s = np.array([0.2, 0.5, 1, 2, 5, 10, 20, 40, 80, 150], dtype=float)
    v = 80.0 * s / (3.0 + s * (1.0 + s / 25.0))
    rs = core.fit_model("substrate_inhibition", s, v)
    ps = {q.name: q.value for q in rs.params}
    assert ps["Vmax"] == pytest.approx(80.0, rel=1e-3)
    assert ps["Km"] == pytest.approx(3.0, rel=1e-3)
    assert ps["Ki"] == pytest.approx(25.0, rel=1e-3)

    # Allosteric sigmoidal
    s2 = np.array([0.1, 0.5, 1, 2, 4, 6, 8, 12, 20, 40], dtype=float)
    v2 = 100.0 * (s2 ** 2.5) / (5.0 ** 2.5 + s2 ** 2.5)
    ra = core.fit_model("allosteric_sigmoidal", s2, v2)
    pa = {q.name: q.value for q in ra.params}
    assert pa["Vmax"] == pytest.approx(100.0, rel=1e-3)
    assert pa["Khalf"] == pytest.approx(5.0, rel=1e-3)
    assert pa["h"] == pytest.approx(2.5, rel=1e-3)

    # log[Inhibitor] vs response (IC50, variable slope)
    lx = np.linspace(-9, -4, 12)
    yi = 5.0 + 95.0 / (1.0 + 10.0 ** ((lx - (-6.8)) * 1.4))
    ri = core.fit_model("inhibitor_ic50", lx, yi)
    pi = {q.name: q.value for q in ri.params}
    assert pi["LogIC50"] == pytest.approx(-6.8, abs=1e-4)
    assert pi["HillSlope"] == pytest.approx(1.4, rel=1e-3)
    assert ri.derived["IC50"] == pytest.approx(10.0 ** -6.8, rel=1e-4)

    # Biphasic dose-response
    lx2 = np.linspace(-10, -3, 18)
    yb = 0.0 + 100.0 * (0.45 / (1.0 + 10.0 ** ((-8.0 - lx2) * 1.2)) + 0.55 / (1.0 + 10.0 ** ((-5.0 - lx2) * 1.0)))
    rb = core.fit_model("biphasic", lx2, yb)
    assert rb.r_squared > 0.9999


def test_multi_graph_layout_export():
    import base64, json
    from fastapi.testclient import TestClient
    from api.main import app
    from molply_graph_core.bridge import export_layout_b64

    xy_req = {
        "x": [0.5, 1, 2, 4, 8, 16, 32],
        "series": [{"name": "Ligand", "Y": [[10], [18], [32], [50], [70], [88], [98]]}],
        "model": "binding_one_site",
    }
    grp_req = {
        "table_type": "column",
        "groups": [
            {"name": "Ctrl", "values": [10, 12, 11, 13]},
            {"name": "Drug", "values": [24, 26, 25, 28]},
        ],
        "test": "t_unpaired",
        "plot": "box",
    }
    payload = {
        "panels": [
            {"kind": "xy", "request": xy_req, "style": {"title": "Binding", "x_label": "[L] (nM)", "y_label": "Bound"}},
            {"kind": "groups", "request": grp_req, "style": {"title": "Effect", "y_label": "Activity"}},
        ],
        "layout": {"cols": 2, "label_style": "ABC", "title": "Figure 1", "dpi": 150},
        "format": "png",
    }
    # Pyodide bridge
    b64 = export_layout_b64(json.dumps(payload))
    raw = base64.b64decode(b64)
    assert raw[:4] == b"\x89PNG"

    # FastAPI endpoint (SVG)
    client = TestClient(app)
    resp = client.post("/api/export_layout", json={**payload, "format": "svg"})
    assert resp.status_code == 200
    assert b"<svg" in resp.content
    assert b"Figure 1" in resp.content

