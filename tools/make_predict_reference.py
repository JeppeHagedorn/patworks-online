#!/usr/bin/env python3
"""Independent reference values of the checks of patworks.app.Predict.

    python3 -I tools/make_predict_reference.py

The case is AppPredictTest's (predict_patworks.json, beer spectra from
web/data/beer.json): SNV, then PLS with 4 components on the 40 calibration
beers; new rows: the 20 test beers with their references, a test beer with a
band added, and an extrapolated spectrum, both without a reference. Written
from the definitions with NumPy and SciPy, none of the port's code:

  model       NIPALS PLS1 with deflation of X, on SNV spectra (row SD with
              divisor n, as SNV.m), centred, not scaled
  T²          t' S⁻¹ t with S the calibration score covariance (n - 1); limit of
              a new row A(n² - 1)/(n(n - A)) F⁻¹(c; A, n - A) (Tracy, Young &
              Mason 1992)
  Q           squared residual of the centred spectrum off the model; limit of
              Jackson & Mudholkar (1979) from the eigenvalues of the
              calibration residuals' covariance (n - 1)
  range       strictly outside [min, max] of the calibration references
  charts      EWMA (lambda 0.2, 3 SDs, exact start-up variance) and tabular
              CUSUM (k 0.5, h 5) of the residuals around 0, in SDs (n - 1) of
              the fit residuals, and of the 5-fold venetian cross-validated
              residuals (folds refitted here, SNV being row-wise)
  accuracy    RMSEP, bias, SEP, R², SD of the references, RPD = SD / RMSEP
  reasons     as Predict.m writes them, numbers as C's %.3g

The charts are run in row order and in reverse (the test's datetime order).

Writes crates/patworks-core/tests/fixtures/predict_reference.json, read by
tools/check_monitor_page.mjs.
"""
import json
import pathlib

import numpy as np
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "crates/patworks-core/tests/fixtures"


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


class Pls:
    """PLS1 by NIPALS: one weight, score and loading at a time, X deflated."""

    def __init__(self, X, y, a):
        self.mx, self.my = X.mean(axis=0), y.mean()
        E, f = X - self.mx, y - self.my
        W, P, q = [], [], []
        for _ in range(a):
            w = E.T @ f
            w = w / np.linalg.norm(w)
            t = E @ w
            tt = t @ t
            p = E.T @ t / tt
            W.append(w), P.append(p), q.append(f @ t / tt)
            E = E - np.outer(t, p)
            f = f - t * q[-1]
        self.W, self.P, self.q = np.array(W).T, np.array(P).T, np.array(q)
        self.R = self.W @ np.linalg.inv(self.P.T @ self.W)

    def scores(self, X):
        return (X - self.mx) @ self.R

    def predict(self, X):
        return self.my + self.scores(X) @ self.q

    def residual(self, X):
        return (X - self.mx) - self.scores(X) @ self.P.T


def jackson_mudholkar(eigenvalues, confidence):
    t1, t2, t3 = (np.sum(eigenvalues ** k) for k in (1, 2, 3))
    h = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = stats.norm.ppf(confidence)
    return t1 * (z * np.sqrt(2 * t2 * h * h) / t1 + 1 + t2 * h * (h - 1) / t1 ** 2) ** (1 / h)


def chart(residuals, scale):
    """EWMA and CUSUM alarms of residuals around 0; a missing one pauses the chart."""
    z = residuals / scale
    s = v = up = down = 0.0
    ewma, cusum = [], []
    for value in z:
        if np.isnan(value):
            ewma.append(False), cusum.append(False)
            continue
        s = 0.8 * s + 0.2 * value
        v = 0.8 ** 2 * v + 0.2 ** 2
        up, down = max(0.0, up + value - 0.5), min(0.0, down + value + 0.5)
        ewma.append(bool(abs(s) > 3 * np.sqrt(v)))
        cusum.append(bool(up > 5 or down < -5))
    return ewma, cusum


def main():
    pins = json.loads((FIXTURES / "predict_patworks.json").read_text(encoding="utf-8"))["case"]
    beer = json.loads((ROOT / "web/data/beer.json").read_text(encoding="utf-8"))
    axis = np.array(beer["axis"], float)
    X, y = np.array(beer["calibration"]["X"], float), np.array(beer["calibration"]["y"], float)
    test, known = np.array(beer["test"]["X"], float), np.array(beer["test"]["y"], float)
    band = pins["band"]
    perturbed = test[0] + band["height"] * np.exp(-((axis - band["centre"]) / band["width"]) ** 2)
    high, low = np.argmax(y), np.argmin(y)
    extrapolated = X[high] + pins["extrapolation"] * (X[high] - X[low])
    new = np.vstack([test, perturbed, extrapolated])
    reference = np.concatenate([known, [np.nan, np.nan]])

    a, n = pins["components"], len(y)
    Z, Znew = snv(X), snv(new)
    model = Pls(Z, y, a)
    predicted = model.predict(Znew)
    T, Tnew = model.scores(Z), model.scores(Znew)
    inverse = np.linalg.inv(np.cov(T, rowvar=False))
    t2 = lambda S: np.einsum("ij,jk,ik->i", S, inverse, S)
    E, Enew = model.residual(Z), model.residual(Znew)
    singular = np.linalg.svd(E, compute_uv=False)
    residual = predicted - reference
    fit_residuals = model.predict(Z) - y
    cv = np.empty(n)
    for k in range(5):
        held = np.arange(n) % 5 == k
        cv[held] = Pls(Z[~held], y[~held], a).predict(Z[held]) - y[held]

    out = {"_comment": "Written by tools/make_predict_reference.py; see its docstring.",
           "predicted": predicted.tolist(), "t2": t2(Tnew).tolist(), "q": np.sum(Enew ** 2, axis=1).tolist(),
           "calibrationT2": t2(T).tolist(), "calibrationQ": np.sum(E ** 2, axis=1).tolist(),
           "range": [float(y.min()), float(y.max())], "byConfidence": {}}
    e = residual[:-2]
    rmsep, sd = np.sqrt(np.mean(e ** 2)), known.std(ddof=1)
    out["statistics"] = {"n": len(e), "rmse": rmsep, "bias": e.mean(), "sep": e.std(ddof=1),
                         "r2": 1 - np.sum(e ** 2) / np.sum((known - known.mean()) ** 2), "referenceSD": sd, "rpd": sd / rmsep}
    outside = (predicted < y.min()) | (predicted > y.max())
    for confidence in (0.95, 0.99):
        limit_t2 = a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(confidence, a, n - a)
        limit_q = jackson_mudholkar(singular ** 2 / (n - 1), confidence)
        t2_flag, q_flag = t2(Tnew) > limit_t2, np.sum(Enew ** 2, axis=1) > limit_q
        reasons = ["; ".join(part for part, hit in [
            (f"T² {v:.3g} > {limit_t2:.3g}", h1), (f"Q {w:.3g} > {limit_q:.3g}", h2),
            (f"prediction {p:.3g} outside the calibration range {y.min():.3g} to {y.max():.3g}", h3)] if hit)
            for v, w, p, h1, h2, h3 in zip(t2(Tnew), np.sum(Enew ** 2, axis=1), predicted, t2_flag, q_flag, outside)]
        out["byConfidence"][str(confidence)] = {
            "limitT2": limit_t2, "limitQ": limit_q, "t2Flag": t2_flag.tolist(), "qFlag": q_flag.tolist(),
            "rangeFlag": outside.tolist(), "reasons": reasons}
    out["charts"] = {}
    for name, spread in (("fit", fit_residuals), ("cv", cv)):
        scale = spread.std(ddof=1)
        ewma, cusum = chart(residual, scale)
        back_ewma, back_cusum = chart(residual[::-1], scale)
        out["charts"][name] = {"scale": scale, "ewma": ewma, "cusum": cusum, "ewmaReversed": back_ewma, "cusumReversed": back_cusum}
    target = FIXTURES / "predict_reference.json"
    target.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {target} ({target.stat().st_size} bytes)")
    print("RMSEP", rmsep, "RPD", sd / rmsep, "flagged at 95 %:", sum(bool(r) for r in out["byConfidence"]["0.95"]["reasons"]), out["byConfidence"]["0.95"]["reasons"][-2:])
    print({k: (sum(v["ewma"]), sum(v["cusum"]), sum(v["ewmaReversed"]), sum(v["cusumReversed"]), v["scale"]) for k, v in out["charts"].items()})


if __name__ == "__main__":
    main()
