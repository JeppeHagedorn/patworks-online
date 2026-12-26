#!/usr/bin/env python3
"""An independent reference (NumPy) for PLS with several responses.

    python3 -I tools/make_responses_reference.py

Writes crates/patworks-core/tests/fixtures/responses_reference.json, read by
tools/check_responses.mjs. Written from the definitions, sharing no route with
the engine: the spectra are deflated by every score (Wold's PLS2; the engine
deflates X'Y only), the weight of a component is the first left singular
vector of E'F, the coefficients are W (P'W)^-1 Q'.

The data are drawn with a fixed seed: 26 calibration and 9 test rows of four
bands on 34 channels, with an offset and noise; three responses whose sizes
differ by five decades, the third with a part that the spectra do not have.
For the centred and the scaled model, and for SNV before the model:

- the coefficients and the predictions of the test rows with 1 to 6 components;
- Hotelling's T² (squared scores over their calibration variance) and Q
  (squared residual spectrum, in the units of the spectra as PATworks'
  X - inverseTransform(scores)) of the test rows with 6;
- R² of the test rows, the mean over the responses, plain and weighted.

And for test rows with gaps, with 1 to 6 components of the centred and the
scaled model: PMP (Nelson et al. 1996), the scores by least squares on the
observed loadings, and TSR (Arteaga & Ferrer 2002) from its normal equations
with the covariance S of the calibration spectra,
t = R'S(:,O)R* (R*'S(O,O)R*)^-1 R*'x*.

And for calibration rows that lack a reference (PATworks' MissingY="omit",
after a standard scaler): the scaler has the means and the standard deviations
of all rows, the model learns from those with every reference. The two orders
give other predictions, and the generator says by how much.
"""
import json
import pathlib

import numpy as np

OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/responses_reference.json"
COMPONENTS = 6
NAMES = ["Glucose", "Lactate", "Cells"]
UNITS = ["g/L", "mM", "1/mL"]


def draw(rng, rows, channels):
    axis = np.linspace(0, 1, channels)
    bands = np.array([np.exp(-(((axis - centre) / width) ** 2)) for centre, width in ((0.2, 0.08), (0.45, 0.12), (0.62, 0.05), (0.85, 0.1))])
    C = rng.uniform(0.2, 2.0, (rows, len(bands)))
    X = C @ bands + rng.normal(0.4, 0.05, (rows, 1)) + rng.normal(0, 0.02, (rows, channels))
    Y = np.column_stack([
        5 * C[:, 0] + C[:, 1] + rng.normal(0, 0.1, rows),
        0.03 * C[:, 1] - 0.01 * C[:, 2] + rng.normal(0, 5e-4, rows),
        1e3 * C[:, 3] + 400 * rng.normal(0, 1, rows),
    ])
    return X, Y


def snv(X):
    return (X - X.mean(1, keepdims=True)) / X.std(1, keepdims=True)


class PLS2:
    def __init__(self, X, Y, scale):
        self.xm, self.ym = X.mean(0), Y.mean(0)
        self.xs = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
        ys = Y.std(0, ddof=1) if scale else np.ones(Y.shape[1])
        Z = (X - self.xm) / self.xs
        E, F = Z.copy(), (Y - self.ym) / ys
        W, P, Q = [], [], []
        for _ in range(COMPONENTS):
            w = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
            t = E @ w
            p, q = E.T @ t / (t @ t), F.T @ t / (t @ t)
            E -= np.outer(t, p)
            W.append(w), P.append(p), Q.append(q)
        W, self.P, self.Q = np.array(W).T, np.array(P).T, np.array(Q).T * ys[:, None]
        # Coefficients and rotations of each number of components by itself.
        self.R = [W[:, :a] @ np.linalg.inv(self.P[:, :a].T @ W[:, :a]) for a in range(1, COMPONENTS + 1)]
        self.B = [(R @ self.Q[:, : R.shape[1]].T) / self.xs[:, None] for R in self.R]
        self.S = np.cov(Z, rowvar=False)
        self.variances = (Z @ self.R[-1]).var(0, ddof=1)

    def path(self, X):
        return [(X - self.xm) @ B + self.ym for B in self.B]

    def statistics(self, X):
        Z = (X - self.xm) / self.xs
        T = Z @ self.R[-1]
        return (T**2 / self.variances).sum(1), (((Z - T @ self.P.T) * self.xs) ** 2).sum(1)

    def gapped(self, row, method):
        """The predictions of a row with NaN, for each number of components."""
        z = (row - self.xm) / self.xs
        seen = ~np.isnan(z)
        out = []
        for a in range(1, COMPONENTS + 1):
            if method == "pmp":
                t = np.linalg.lstsq(self.P[seen, :a], z[seen], rcond=None)[0]
            else:
                R = self.R[a - 1]
                key = R[seen]
                t = R.T @ self.S[:, seen] @ key @ np.linalg.solve(key.T @ self.S[np.ix_(seen, seen)] @ key, key.T @ z[seen])
            out.append(self.Q[:, :a] @ t + self.ym)
        return out


def mean_r2(Y, P, weights):
    w = weights / weights.sum()
    return float(np.mean(1 - (w @ (Y - P) ** 2) / (w @ (Y - w @ Y) ** 2)))


def scaler(X):
    """StandardScaler: the mean and the population standard deviation of its rows."""
    m, s = X.mean(0), X.std(0)
    return lambda Z: (Z - m) / s


def omitted(X, Y, XT, missing):
    """The path of XT by the model of the rows with every reference, after a scaler that saw all rows, and of only those."""
    known = np.ones(len(X), bool)
    known[[row for row, _ in missing]] = False
    paths = []
    for seen in (X, X[known]):
        scale = scaler(seen)
        paths.append(np.array(PLS2(scale(X[known]), Y[known], False).path(scale(XT))))
    return paths[0], float(np.abs(paths[0] / paths[1] - 1).max())


def main():
    rng = np.random.default_rng(20261226)
    X, Y = draw(rng, 26, 34)
    XT, YT = draw(rng, 9, 34)
    weights = rng.integers(0, 4, 9).astype(float)
    gaps = [[0, 3], [0, 4], [0, 5], [2, 20], [2, 33], [5, 0], [5, 11], [5, 12], [5, 27]]
    holes = XT.copy()
    for row, channel in gaps:
        holes[row, channel] = np.nan
    cases = []
    for name, scale, before in (("centred", False, None), ("scaled", True, None), ("snv", False, snv)):
        Z, ZT = (X, XT) if before is None else (before(X), before(XT))
        model = PLS2(Z, Y, scale)
        path = model.path(ZT)
        t2, q = model.statistics(ZT)
        case = {
            "name": name,
            "scale": scale,
            "coefficients": [B.T.ravel().tolist() for B in model.B],  # responses x channels
            "path": [P.ravel().tolist() for P in path],  # rows x responses
            "t2": t2.tolist(),
            "q": q.tolist(),
            "score": mean_r2(YT, path[-1], np.ones(9)),
            "weightedScore": mean_r2(YT, path[-1], weights),
        }
        if before is None:
            rows = sorted({row for row, _ in gaps})
            case["gapped"] = {
                method: [np.array([model.gapped(holes[row], method)[a] for row in rows]).ravel().tolist() for a in range(COMPONENTS)]
                for method in ("pmp", "tsr")
            }
        cases.append(case)
    missing = [[3, 1], [17, 0], [17, 2]]
    path, other = omitted(X, Y, XT, missing)
    assert other > 1e-3, "the check could not tell the two orders apart"
    out = {
        "description": "Spectra and three responses drawn with a fixed seed, and what textbook PLS2 gives for them (see the generator's docstring).",
        "generator": "tools/make_responses_reference.py",
        "tolerance": 1e-12,
        "components": COMPONENTS,
        "responseNames": NAMES,
        "responseUnits": UNITS,
        "channels": X.shape[1],
        "X": X.ravel().tolist(),
        "Y": Y.ravel().tolist(),
        "XTest": XT.ravel().tolist(),
        "YTest": YT.ravel().tolist(),
        "sampleWeights": weights.tolist(),
        "gaps": gaps,
        "cases": cases,
        "missingReferences": missing,
        "omitted": [P.ravel().tolist() for P in path],
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name}: {len(cases)} models of {len(NAMES)} responses, {len(gaps)} gaps; a scaler of the complete rows alone would give predictions other by {other:.1e}")


if __name__ == "__main__":
    main()
