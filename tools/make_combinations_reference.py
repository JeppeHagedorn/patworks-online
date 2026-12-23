#!/usr/bin/env python3
"""Independent NumPy reference for combinations of a learned step and a model.

    python3 -I tools/make_combinations_reference.py

Writes crates/patworks-core/tests/fixtures/combinations_reference.json, read
by tools/check_combinations.mjs. Every number is a held-out prediction (or a
class, a score, a transformed spectrum): each training fold goes through the
step and the model written from the papers in the reference scripts beside
this one (make_orthogonal, make_classifiers, make_mixture), which share no
code with the port, and the held-out rows through what the fold learned.

Data: tools/fixtures/contract_data.json (36 made-up spectra of 40 variables in
six groups of six, `external` nuisance spectra, `pure` library), three folds
of whole groups: g0 and g3, g1 and g4, g2 and g5.

  filters   OSC, OPLSFilter, DirectOrthogonalization, EPO and GLSW (nuisance
            spectra, or grouped on the fold's own rows) before k-NN
            regression, CLS and PACLS, with the pure spectra estimated from
            the references and with a fixed library (which is given in the
            space of the filtered spectra, as PATworks takes it).
"""
import json
import pathlib
import sys

import numpy as np

TOOLS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import make_classifiers_reference as classifiers  # noqa: E402
import make_mixture_reference as mixture  # noqa: E402
import make_orthogonal_reference as orthogonal  # noqa: E402

DATA = json.loads((TOOLS / "fixtures/contract_data.json").read_text())
X, Y = np.array(DATA["X"], dtype=float), np.array(DATA["y"], dtype=float)
EXTERNAL, PURE = np.array(DATA["external"], dtype=float), np.array(DATA["pure"], dtype=float)
N = len(Y)
GROUPS = np.arange(N) // 6
FOLDS = [(np.flatnonzero(GROUPS % 3 != f), np.flatnonzero(GROUPS % 3 == f)) for f in range(3)]


# Each step: (training spectra, their references, their rows) -> a function of new spectra.
FILTERS = {
    "OSC": lambda a, y, rows: orthogonal.osc(a, y[:, None], 1).transform,
    "OPLSFilter": lambda a, y, rows: orthogonal.opls(a, y[:, None], 1).transform,
    "DirectOrthogonalization": lambda a, y, rows: orthogonal.direct(a, y[:, None], 1).transform,
    "EPO": lambda a, y, rows: orthogonal.epo(a, 2, EXTERNAL, None).transform,
    "GLSW": lambda a, y, rows: orthogonal.glsw(a, 0.02, external=EXTERNAL)[0].transform,
    "GLSW(grouped)": lambda a, y, rows: orthogonal.glsw(a, 0.02, "grouped", row_groups=GROUPS[rows])[0].transform,
}


def knn_regression(a, y, b):
    return np.array(classifiers.knn_regression_case("", "", "", a, y, b, neighbors=3)["predictions"])


def cls(a, y, b):
    library = np.linalg.pinv(y[:, None]) @ a
    return mixture.ls_rows(library, b)[:, 0]


def pacls(a, y, b):
    library = np.linalg.pinv(y[:, None]) @ a
    shapes = mixture.right_vectors(a - y[:, None] @ library, 1)
    return mixture.pacls_predict(library, [shapes], b)[0][:, 0]


def cls_library(a, y, b):
    return mixture.ls_rows(PURE, b)[:, 0]


def pacls_library(a, y, b):
    """Residual shapes of the filtered training spectra, outside the span of the library."""
    shapes = mixture.right_vectors(mixture.remove_span(a, PURE), 1)
    return mixture.pacls_predict(PURE, [shapes], b)[0][:, 0]


REGRESSORS = {"knnRegression": knn_regression, "cls": cls, "pacls": pacls, "cls(library)": cls_library, "pacls(library)": pacls_library}


def out_of_fold(step, model):
    out = np.zeros(N)
    for train, test in FOLDS:
        apply = step(X[train], Y[train], train)
        out[test] = model(apply(X[train]), Y[train], apply(X[test]))
    return out.tolist()


def main():
    out = {
        "source": "tools/make_combinations_reference.py (NumPy, SciPy)",
        "filters": {f"{step} | {name}": out_of_fold(FILTERS[step], model) for step in FILTERS for name, model in REGRESSORS.items()},
    }
    path = TOOLS.parent / "crates/patworks-core/tests/fixtures/combinations_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
    print(f"{path.name}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
