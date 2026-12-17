#!/usr/bin/env python3
"""Reference timings of the shared benchmark workloads in NumPy/scikit-learn.

    python3 tools/bench_python.py [--large] [--out bench/results/numpy.json]

The same problems as web/bench-core.js and crates/patworks-core/examples/
bench.rs (the synthetic-spectra generator is reproduced draw for draw). The
operations use established implementations: NumPy for SNV, ikpls 6.1.2
(Improved Kernel PLS, NumPy backend, algorithm 1, the algorithm the port
uses) for PLS, centred and not scaled as the port's runners fit it;
scikit-learn PCA with the full LAPACK solver (the same decomposition as the
port's exact route) and, as `pca6_sklearn_default`, scikit-learn's default
solver for 6 components (ARPACK or randomized). The CV includes the refit
on all rows that the port's cross-validation also does (for RMSEC). BLAS is
held to one thread, as WebAssembly in a browser runs on one: the comparison
is of implementations, not of core counts.
"""
import os

# One thread, whatever the caller's environment says (set before NumPy loads).
for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[name] = "1"

import json  # noqa: E402
import math  # noqa: E402
import pathlib  # noqa: E402
import platform  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402

import numpy as np  # noqa: E402
import sklearn  # noqa: E402
import threadpoolctl  # noqa: E402
from ikpls.numpy import PLS  # noqa: E402
from scipy.signal import savgol_filter  # noqa: E402
from sklearn.decomposition import PCA  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKLOADS = [("beer", 40, 926, False), ("600x251", 600, 251, False), ("600x1001", 600, 1001, False), ("786x2729", 786, 2729, False), ("2000x2000", 2000, 2000, True)]


def synthetic(n, p, seed=12345):
    state = seed

    def u():
        nonlocal state
        state = (1664525 * state + 1013904223) % 4294967296
        return state / 4294967296

    bands = []
    for _ in range(8):
        centre = u() * p
        width = p * (0.02 + 0.08 * u())
        bands.append((centre, width))
    X = np.empty((n, p))
    y = np.empty(n)
    j = np.arange(p, dtype=float)
    profiles = np.array([np.exp(-0.5 * ((j - c) / w) ** 2) for c, w in bands])
    for i in range(n):
        a = [u() for _ in range(8)]
        y[i] = 3 * a[0] - 2 * a[3] + 0.05 * u()
        noise = np.array([0.01 * u() for _ in range(p)])
        # The same order of additions as the JavaScript and Rust generators.
        row = noise
        for k in range(8):
            row = row + a[k] * profiles[k]
        X[i] = row
    return X, y


def beer():
    data = json.loads((ROOT / "web/data/beer.json").read_text())
    return np.array(data["calibration"]["X"], dtype=float), np.array(data["calibration"]["y"], dtype=float)


def timed(fn):
    """The rule of web/bench-core.js: warm-up; a call over 5 s is timed once
    more alone; faster calls are batched (doubling) until a batch takes 10 ms,
    then batches are timed until at least 5 and 1 s, at most 50. Per call, ms."""
    t0 = time.perf_counter()
    fn()
    first = (time.perf_counter() - t0) * 1e3
    if first > 5000:
        t1 = time.perf_counter()
        fn()
        once = (time.perf_counter() - t1) * 1e3
        return {"median": once, "min": once, "max": once, "runs": 1, "batch": 1}
    batch = 1
    if first < 10:
        while True:
            t = time.perf_counter()
            for _ in range(batch):
                fn()
            if (time.perf_counter() - t) * 1e3 >= 10 or batch >= 1 << 20:
                break
            batch *= 2
    samples, total = [], 0.0
    while (len(samples) < 5 or total < 1000) and len(samples) < 50:
        t = time.perf_counter()
        for _ in range(batch):
            fn()
        elapsed = (time.perf_counter() - t) * 1e3
        samples.append(elapsed / batch)
        total += elapsed
    samples.sort()
    return {"median": samples[len(samples) // 2], "min": samples[0], "max": samples[-1], "runs": len(samples), "batch": batch}


def checksum(X, y):
    """As web/bench-core.js: n, p, sum X, sum y, and X weighted by row and by
    column number (so a permuted or transposed matrix is told apart)."""
    n, p = X.shape
    return [n, p, float(X.sum()), float(y.sum()),
            float((X.sum(axis=1) * np.arange(1, n + 1)).sum()), float((X.sum(axis=0) * np.arange(1, p + 1)).sum())]


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, ddof=0, keepdims=True)


def cv5(X, y):
    folds = np.arange(len(y)) % 5
    out = np.empty((10, len(y)))
    for f in range(5):
        hold = folds == f
        model = PLS(algorithm=1, scale_X=False, scale_Y=False)
        model.fit(X[~hold], y[~hold], 10)
        out[:, hold] = model.predict(X[hold]).reshape(10, -1)
    # As the port: the model refitted on all rows, predicting them (RMSEC).
    full = PLS(algorithm=1, scale_X=False, scale_Y=False)
    full.fit(X, y, 10)
    return out, full.predict(X)


def msc_fit(X):
    """MSC fitted on X (mean reference), as a function of new rows."""
    design = np.column_stack([X.mean(axis=0), np.ones(X.shape[1])])

    def apply(A):
        coef = np.linalg.lstsq(design, A.T, rcond=None)[0]
        return (A - coef[1][:, None]) / coef[0][:, None]
    return apply


def cv5_msc(X, y):
    folds = np.arange(len(y)) % 5
    out = np.empty((10, len(y)))
    for f in range(5):
        hold = folds == f
        prepare = msc_fit(X[~hold])
        model = PLS(algorithm=1, scale_X=False, scale_Y=False)
        model.fit(prepare(X[~hold]), y[~hold], 10)
        out[:, hold] = model.predict(prepare(X[hold])).reshape(10, -1)
    prepare = msc_fit(X)
    full = PLS(algorithm=1, scale_X=False, scale_Y=False)
    full.fit(prepare(X), y, 10)
    return out, full.predict(prepare(X))


def outliers_pls8(X, y):
    """T², Q (Jackson-Mudholkar, Box, percentile) and DModX of an 8-LV PLS1,
    with the residual covariance eigenvalues from numpy.linalg.eigvalsh."""
    from scipy import stats
    model = PLS(algorithm=1, scale_X=False, scale_Y=False)
    model.fit(X, y, 8)
    n, k = X.shape
    mean = X.mean(axis=0)
    t = (X - mean) @ model.R
    t2 = (t ** 2 / t.var(axis=0, ddof=1)).sum(axis=1)
    residual = X - (t @ model.P.T + mean)
    q = (residual ** 2).sum(axis=1)
    centred = residual - residual.mean(axis=0)
    small = centred @ centred.T if n <= k else centred.T @ centred
    eig = np.linalg.eigvalsh(small / (n - 1))
    t1, t2s, t3 = (np.sum(eig ** j) for j in (1, 2, 3))
    h0 = 1 - 2 * t1 * t3 / (3 * t2s ** 2)
    z = stats.norm.ppf(0.95)
    jm = t1 * (1 + z * h0 * np.sqrt(2 * t2s) / t1 + t2s * h0 * (h0 - 1) / t1 ** 2) ** (1 / h0)
    box = t2s / t1 * stats.chi2.ppf(0.95, t1 ** 2 / t2s)
    pct = np.percentile(q, 95)
    dmodx = np.sqrt((q / (k - 8)) / (q.sum() / ((n - 9) * (k - 8))))
    limits = (stats.f.ppf(0.95, 8, n - 8), stats.f.ppf(0.95, k - 8, (n - 9) * (k - 8)))
    return t2, q, dmodx, jm, box, pct, limits


def main():
    large = "--large" in sys.argv
    out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    results = []
    print(f"{'workload':<12}" + "".join(f"{k:>14}" for k in ("snv", "pls10_fit", "pls10_predict", "cv5_pls10", "pca6", "sg15_d1", "msc", "cv5_msc_pls10", "outliers_pls8")) + "   (median ms)")
    for name, n, p, is_large in WORKLOADS:
        if is_large and not large:
            continue
        X, y = beer() if name == "beer" else synthetic(n, p)
        fitted = PLS(algorithm=1, scale_X=False, scale_Y=False)
        fitted.fit(X, y, 10)
        timings = {
            "snv": timed(lambda: snv(X)),
            "pls10_fit": timed(lambda: PLS(algorithm=1, scale_X=False, scale_Y=False).fit(X, y, 10)),
            "pls10_predict": timed(lambda: fitted.predict(X, n_components=10)),
            "cv5_pls10": timed(lambda: cv5(X, y)),
            "pca6": None if n * n * p > 3e9 else timed(lambda: PCA(n_components=6, svd_solver="full").fit(X)),
            "pca6_sklearn_default": None if n * n * p > 3e9 else timed(lambda: PCA(n_components=6).fit(X)),
            "sg15_d1": timed(lambda: savgol_filter(X, 15, 2, deriv=1, mode="nearest", axis=1)),
            "msc": timed(lambda: msc_fit(X)(X)),
            "cv5_msc_pls10": timed(lambda: cv5_msc(X, y)),
            "outliers_pls8": timed(lambda: outliers_pls8(X, y)),
        }
        cell = lambda t: f"{'skipped':>14}" if t is None else f"{t['median']:>14.2f}" if t["median"] < 10 else f"{t['median']:>14.0f}"  # noqa: E731
        print(f"{name:<12}" + "".join(cell(timings[k]) for k in ("snv", "pls10_fit", "pls10_predict", "cv5_pls10", "pca6", "sg15_d1", "msc", "cv5_msc_pls10", "outliers_pls8")))
        results.append({"workload": name, "n": n, "p": p, "timings": timings, "checksum": checksum(X, y)})
    if out:
        cpu = next((line.split(":", 1)[1].strip() for line in pathlib.Path("/proc/cpuinfo").read_text().splitlines() if line.startswith("model name")), platform.processor())
        path = pathlib.Path(out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({
            "runner": "numpy",
            "date": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(timespec="seconds"),
            "environment": {"python": platform.python_version(), "numpy": np.__version__, "sklearn": sklearn.__version__, "ikpls": "6.1.2", "cpu": cpu, "threads": max((pool["num_threads"] for pool in threadpoolctl.threadpool_info()), default=1), "platform": f"{platform.system()} {platform.machine()}"},
            "results": results,
        }, indent=1) + "\n")
        print(f"wrote {out}")


if __name__ == "__main__":
    main()
