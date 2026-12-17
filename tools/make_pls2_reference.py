#!/usr/bin/env python3
"""Independent Python reference for multi-response PLS (patworks_core::Pls2).

    pip install numpy scikit-learn ikpls==6.1.2
    python3 -I tools/make_pls2_reference.py

Writes crates/patworks-core/tests/fixtures/pls2_python_reference.json, which
crates/patworks-core/tests/pls2_python_reference.rs compares against.

Nothing here shares code with the Rust port:
  ikpls    IKPLS 6.1.2 NumPy implementation, algorithms 1 and 2 (the upstream
           PATworks' fitIKPLS.m was adapted from), with ddof=1 when scaling
           (PATworks autoscales with the sample standard deviation)
  sklearn  scikit-learn PLSRegression (NIPALS, deflating X and Y), the same
           model as IKPLS for several responses. Its power iterations stop
           when the SQUARED change of the weights is below tol, so tol=1e-30
           (a change of 1e-15) makes them converge to double precision; the
           default 1e-6 leaves ~1e-9 relative differences

Datasets:
  beer       the public beer NIR study in web/data/beer.json (40 x 926
             calibration, 20 test spectra); responses Y = [y, ln y,
             (y - 10)^2 / 10] built from the original extract y, so q = 3 and
             the responses are related but not collinear. X is read by the
             Rust test from web/data/beer.json; Y is stored here.
  tall       synthetic 64 x 16, q = 3, 6 latent factors plus noise
  responses  synthetic 40 x 4, q = 6 (q >= p: the SS' eigenproblem route)
  wide       synthetic 24 x 60, q = 2
Beer is fitted by ikpls 1 and 2 and sklearn, centred and autoscaled; the
synthetic sets by ikpls 1 and 2 centred, ikpls 1 autoscaled and sklearn
centred.

For the tall and responses sets, ikpls 1 and 2 predictions are also stored
with X and Y (and the test X) multiplied by 1e40 ("unitScaled").

Stored per fit: predictions for every component count on the test rows,
the original-unit coefficients (q x p) with all components (beer: every 8th
wavelength), the training X scores and the Y loadings (their signs are
arbitrary; the test aligns them).
"""
import json
import pathlib

import ikpls
import numpy as np
import sklearn
from ikpls.numpy import PLS
from sklearn.cross_decomposition import PLSRegression

ROOT = pathlib.Path(__file__).resolve().parents[1]
# Beer coefficients are stored for every 8th of the 926 wavelengths to keep
# the fixture small; predictions exercise the whole coefficient vector.
BEER_COEF_STRIDE = 8
# X and Y in other units: the tall set (q < p, the S'S route) and the
# responses set (q > p, the SS' route) multiplied by 1e40, centred, fitted by
# ikpls 1 and 2. Their Gram eigenproblems have entries beyond 1e154, whose
# squares overflow unless the solver scales (LAPACK does). 1e-40 is checked
# in Rust against the unscaled fit only: ikpls's stopping test is absolute
# (|w| <= eps), so it stops at once on data that small.
UNIT_SCALED = ("tall", "responses")
UNIT_FACTOR = 1e40


def synthetic(seed, n, n_test, p, q, factors, noise):
    rng = np.random.default_rng(seed)
    loadings = rng.normal(size=(factors, p))
    mixing = rng.normal(size=(factors, q))
    latent = rng.normal(size=(n + n_test, factors)) * np.linspace(3.0, 0.5, factors)
    X = latent @ loadings + noise * rng.normal(size=(n + n_test, p)) + rng.normal(size=p) * 5.0
    Y = latent @ mixing + noise * rng.normal(size=(n + n_test, q)) + rng.normal(size=q) * 2.0
    Y[:, -1] += 0.3 * latent[:, 0] ** 2  # one response not linear in X
    return X[:n], Y[:n], X[n:], Y[n:]


def ikpls_fit(X, Y, Xtest, count, algorithm, scale):
    model = PLS(algorithm=algorithm, center_X=True, center_Y=True, scale_X=scale, scale_Y=scale,
                ddof=1, dtype=np.float64)
    model.fit(X, Y, count)
    assert model.max_stable_components == count
    coef = model.B[-1]
    if scale:
        coef = coef / model.X_std.reshape(-1, 1) * model.Y_std.reshape(1, -1)
    T = model.T if algorithm == 1 else model.transform(X)
    return {
        "predictions": model.predict(Xtest),            # A x n_test x q
        "coef": coef.T,                                 # q x p
        "scores": T,                                    # n x A
        "yLoadings": model.Q,                           # q x A
    }


def sklearn_fit(X, Y, Xtest, count, scale):
    model = PLSRegression(n_components=count, scale=scale, max_iter=100000, tol=1e-30)
    model.fit(X, Y)
    x_mean, y_mean = X.mean(axis=0), Y.mean(axis=0)
    x_std = X.std(axis=0, ddof=1) if scale else np.ones(X.shape[1])
    y_std = Y.std(axis=0, ddof=1) if scale else np.ones(Y.shape[1])
    Xs = (Xtest - x_mean) / x_std
    R, Q = model.x_rotations_, model.y_loadings_
    # Truncating the NIPALS sequence is the fit with fewer components.
    predictions = np.stack([(Xs @ R[:, :a] @ Q[:, :a].T) * y_std + y_mean
                            for a in range(1, count + 1)])
    assert np.allclose(predictions[-1], model.predict(Xtest), rtol=0, atol=1e-10)
    return {
        "predictions": predictions,
        "coef": model.coef_,                            # q x p, original units
        "scores": model.x_scores_,
        "yLoadings": Q,
    }


def fits(X, Y, Xtest, count, specs, coef_stride=1):
    """Every fit of SPECS; coefficients kept for every COEF_STRIDE-th
    variable only (the predictions use all of them)."""
    out = []
    for library, algorithm, scale in specs:
        if library == "ikpls":
            result = ikpls_fit(X, Y, Xtest, count, algorithm, scale)
        else:
            result = sklearn_fit(X, Y, Xtest, count, scale)
        entry = {"library": library, "algorithm": algorithm, "scale": scale}
        result["coef"] = np.asarray(result["coef"])[:, ::coef_stride]
        entry.update({k: np.asarray(v, dtype=float).tolist() for k, v in result.items()})
        out.append(entry)
    return out


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"], dtype=float)
    Xtest = np.array(beer["test"]["X"], dtype=float)

    def responses(v):
        return np.column_stack([v, np.log(v), (v - 10.0) ** 2 / 10.0])

    Y = responses(y)
    every = [("ikpls", 1, False), ("ikpls", 2, False), ("ikpls", 1, True), ("ikpls", 2, True),
             ("sklearn", 0, False), ("sklearn", 0, True)]
    datasets = [{
        "name": "beer",
        "numComponents": 10,
        "xSum": float(X.sum()),
        "coefStride": BEER_COEF_STRIDE,
        "Y": Y.tolist(),
        "fits": fits(X, Y, Xtest, 10, every, BEER_COEF_STRIDE),
    }]
    synthetic_fits = [("ikpls", 1, False), ("ikpls", 2, False), ("ikpls", 1, True),
                      ("sklearn", 0, False)]
    for name, (seed, n, n_test, p, q, factors, noise, count) in {
        "tall": (11, 64, 10, 16, 3, 6, 0.05, 6),
        "responses": (12, 40, 8, 4, 6, 3, 0.1, 4),
        "wide": (13, 24, 6, 60, 2, 5, 0.02, 6),
    }.items():
        Xs, Ys, Xt, _ = synthetic(seed, n, n_test, p, q, factors, noise)
        datasets.append({
            "name": name,
            "numComponents": count,
            "X": Xs.tolist(),
            "Y": Ys.tolist(),
            "Xtest": Xt.tolist(),
            "coefStride": 1,
            "fits": fits(Xs, Ys, Xt, count, synthetic_fits),
        })
        if name in UNIT_SCALED:
            datasets[-1]["unitScaled"] = [
                {"factor": UNIT_FACTOR, "algorithm": algorithm,
                 "predictions": ikpls_fit(Xs * UNIT_FACTOR, Ys * UNIT_FACTOR, Xt * UNIT_FACTOR,
                                          count, algorithm, False)["predictions"].tolist()}
                for algorithm in (1, 2)]
    out = {
        "generator": "tools/make_pls2_reference.py",
        "versions": {"numpy": np.__version__, "scikit-learn": sklearn.__version__,
                     "ikpls": getattr(ikpls, "__version__", "6.1.2")},
        "datasets": datasets,
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/pls2_python_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
