#!/usr/bin/env python3
"""Independent reference for the model of the fermentation in the README and the Library.

    python3 -I tools/make_example_studies_reference.py

Reads the files of chemotools that the page has (web/data/), and does with NumPy
and SciPy what chemotools' tutorial does with them: 950 to 1500 cm-1, a line
through both ends of each spectrum taken off, a first derivative by
Savitzky-Golay (15 points, order 2, the ends repeated), and PLS with 6
components, by the definition (NIPALS for one response). Nothing here shares
code with the port.

  mixtures   the error of every third synthetic spectrum, predicted from the others
  run        with a model of all 21: the prediction of every 100th spectrum of
             the fermentation, without its last three, in which every value is 1
  apart      the error at the HPLC samples, with a spectrum every 1.25 and every
             1.5 minutes: that of the nearest one, or the last

Writes tools/fixtures/example_studies_reference.json, read by
tools/check_example_studies.mjs.
"""
import gzip
import json
import pathlib

import numpy as np
from scipy.signal import savgol_filter

ROOT = pathlib.Path(__file__).resolve().parents[1]
DATA = ROOT / "web" / "data"


def spectra(name):
    with (gzip.open if name.endswith(".gz") else open)(DATA / name, "rt") as file:
        table = np.loadtxt(file, delimiter=",")
    return table[0], table[1:]


def prepared(axis, X):
    X = X[:, (axis >= 950) & (axis <= 1500)]
    X = X - (X[:, :1] + (X[:, -1:] - X[:, :1]) * np.linspace(0, 1, X.shape[1]))
    return savgol_filter(X, 15, 2, deriv=1, mode="nearest")


def pls(X, y, components):
    """The predictions of a PLS model of X and y, as a function of new rows."""
    centre, mean = X.mean(axis=0), y.mean()
    E, f = X - centre, y - mean
    W, P, q = [], [], []
    for _ in range(components):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        p, c = E.T @ t / (t @ t), f @ t / (t @ t)
        E, f = E - np.outer(t, p), f - c * t
        W.append(w), P.append(p), q.append(c)
    W, P = np.array(W).T, np.array(P).T
    b = W @ np.linalg.solve(P.T @ W, np.array(q))
    return lambda new: (new - centre) @ b + mean


def rms(errors):
    return float(np.sqrt(np.mean(np.square(errors))))


axis, X = spectra("train_spectra.csv")
X, y = prepared(axis, X), np.loadtxt(DATA / "train_hplc.csv", skiprows=1)
judged = np.arange(len(y)) % 3 == 2
axis, run = spectra("on-demand/fermentation_spectra.csv.gz")
values = pls(X, y, 6)(prepared(axis, run[:-3]))
time, glucose = np.loadtxt(DATA / "on-demand" / "fermentation_hplc.csv", delimiter=",", skiprows=1)[:, :2].T


def apart(minutes):
    nearest = np.floor(time * 60 / minutes + 0.5).astype(int)
    return rms(values[np.minimum(nearest, len(values) - 1)] - glucose)


out = {
    "generator": "tools/make_example_studies_reference.py",
    "mixtures": rms(pls(X[~judged], y[~judged], 6)(X[judged]) - y[judged]),
    "run": values[::100].tolist(),
    "apart": {str(minutes): apart(minutes) for minutes in (1.25, 1.5)},
}
path = ROOT / "tools" / "fixtures" / "example_studies_reference.json"
path.write_text(json.dumps(out, indent=1) + "\n")
print(f"mixtures {out['mixtures']:.4f}, apart {out['apart']}: {path.relative_to(ROOT)}")
