#!/usr/bin/env python3
"""Independent reference for the page's comparison and its van der Voet rule.

    python3 -I tools/make_compare_reference.py

Recomputes the leaderboard from the definitions, without the port's code:
SciPy's Savitzky-Golay filter, ikpls' PLS, PCR by NumPy's SVD, refitted in
every fold; per count the pooled out-of-fold RMSE and the RMSE of the fit to
every row; at the chosen count R2CV, the mean residual, numpy.std(ddof=1) of
the references and its ratio to the RMSECV. The van der Voet rule from van
der Voet (1994) as PATworks' windows apply it: each count below the lowest
RMSECV is tested against it by the one-sided sign-flip test, the first with
p >= 0.05 taken. The sign patterns are all 2^m of the m units when at most
2000, else 1999 random ones from MATLAB's mt19937ar stream (NumPy's
RandomState), and rows of one group keep one sign.

Cases:
  beer            PATworks' five default recipes with PLS and PCR, 10 counts
  beerPairs       the same cross-validation with the rows paired into 20
                  groups: a grouped test on random patterns, one-sided
  replicates      PATworks' example spectra, two scans of each of ten
                  specimens in one fold: a grouped test on all 1024 patterns
  beerFourGroups  four groups: the smallest possible p is 1/16, so the rule
                  must choose one component

Writes crates/patworks-core/tests/fixtures/compare_reference.json, read by
tools/check_compare.mjs. Needs compare_patworks.json (extract first).
"""
import importlib.util
import json
import pathlib

import ikpls
import numpy as np
import scipy

HERE = pathlib.Path(__file__).resolve().parent
FIXTURES = HERE.parent / "crates/patworks-core/tests/fixtures"
# The independent building blocks of the workflow reference (not the port's).
spec = importlib.util.spec_from_file_location("workflow_reference", HERE / "make_workflow_reference.py")
W = importlib.util.module_from_spec(spec)
spec.loader.exec_module(W)

STEPS = {"none": [], "snv": [("snv",)], "msc": [("msc",)], "sg(15,2,1)": [("sg", 15, 2, 1)],
         "snv>sg(15,2,1)": [("snv",), ("sg", 15, 2, 1)]}


def rmse(y, p):
    return float(np.sqrt(np.mean((p - y) ** 2)))


def candidate(X, y, folds, token, model, count, groups=None):
    steps = STEPS[token]
    out = W.oof(X, y, folds, steps, model, count)
    prep = W.fit_steps(steps, X)
    fitted = W.fit_predict(model, prep(X), y, prep(X), count)
    rmsecv = [rmse(y, p) for p in out]
    rmsec = [rmse(y, p) for p in fitted]
    best = int(np.argmin(rmsecv))
    # Every p-value below the lowest RMSECV, not only those the rule reads.
    p_values, units = [], None
    for k in range(best):
        test = W.randomization(y, out[k], out[best], groups=groups, tail="left")
        p_values.append(test["pValue"])
        units = test["numUnits"]
        exact = test["exact"]
    voet = next((k for k, p in enumerate(p_values) if p >= 0.05), best)

    def at(k):
        p = out[k]
        sd = float(np.std(y, ddof=1))
        return {"components": k + 1, "rmsecv": rmsecv[k], "rmsec": rmsec[k],
                "r2cv": float(1 - np.sum((y - p) ** 2) / np.sum((y - y.mean()) ** 2)),
                "biasCv": float(np.mean(p - y)), "referenceSD": sd, "rpdcv": sd / rmsecv[k]}

    return {"token": token, "model": model, "count": count, "rmsecv": rmsecv, "rmsec": rmsec,
            "auto": at(best), "vandervoet": at(voet), "pValues": p_values,
            **({"numUnits": units, "exact": exact} if best else {})}


def main():
    upstream = json.loads((FIXTURES / "compare_patworks.json").read_text())
    X, y = W.CAL_X, W.CAL_Y
    venetian = np.arange(40) % 5
    pairs = [f"b{i // 2}" for i in range(40)]
    quarters = [f"q{i // 10}" for i in range(40)]
    ex = upstream["exampleData"]
    EX, ey = np.array(ex["X"]), np.array(ex["y"])
    rep = upstream["replicates"]
    out = {
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "ikpls": ikpls.__version__},
        "beer": [candidate(X, y, venetian, t, m, 10) for m in ("pls", "pcr") for t in upstream["recipes"]["tokens"]],
        "beerPairs": {"groups": pairs, "candidates": [candidate(X, y, venetian, t, m, 10, pairs) for m in ("pls", "pcr") for t in ("none", "snv")]},
        "beerFourGroups": {"groups": quarters, "candidates": [candidate(X, y, venetian, "snv", "pls", 10, quarters)]},
        "replicates": {"candidates": [candidate(EX, ey, np.array(rep["foldIds"]), "none", m, 3, rep["ids"]) for m in ("pls", "pcr")]},
    }
    target = FIXTURES / "compare_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['beer'])} beer, {len(out['beerPairs']['candidates'])} paired candidates")


if __name__ == "__main__":
    main()
