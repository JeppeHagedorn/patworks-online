#!/usr/bin/env python3
"""Copy the design and design-space cases of PATworks' tests into one JSON fixture.

    python3 -I tools/extract_doe_fixtures.py /path/to/patworks

The tests assert properties, not stored plans. This script transcribes their
factor schemas, options and expected values and pins each case to MATLAB
lines that must occur verbatim in the test (their numbers are recorded), so
an upstream change stops the script instead of leaving a stale fixture. The
assertions themselves are in crates/patworks-core/tests/doe_reference.rs, one
test function per MATLAB test of the same name.

Sources in the PATworks repository (tests/):
  DOEDesignTest.m          design, all 14 tests
  DOEBudgetBoundaryTest.m  design, both tests
  MonteCarloSuiteTest.m    designSpaceMC, two tests (plot assertions left out)
  AxisAndBugFixesTest.m    designSpaceMC with a mixture, and the R factor

Test data drawn with MATLAB's randn (mrg32k3a or mt19937ar) are drawn here
with NumPy's RandomState(seed).standard_normal: same model and noise, other
numbers. The bivariate t probability the first Monte Carlo test computes by
quadrature is computed here by the same integral with SciPy; its limits are
defined from the fit, as there.

Writes crates/patworks-core/tests/fixtures/doe_patworks.json.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np
from scipy.integrate import quad
from scipy.special import betainc, gammaln
from scipy.stats import norm


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if re.search(rf"function (.+=\s*)?{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        end = next((k for k in range(start + 1, len(self.lines)) if re.match(r"\s*function ", self.lines[k])), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def numeric(name, low, high):
    return {"name": name, "type": "continuous", "bounds": [low, high]}


def mixture(name, low, high):
    return {"name": name, "type": "mixture", "bounds": [low, high], "group": "mixture"}


def unit(names):
    return [numeric(n, -1, 1) for n in names]


def design_cases(root):
    s = Source(root, "DOEDesignTest.m")
    b = Source(root, "DOEBudgetBoundaryTest.m")
    schema = Source(root, "+doetest/processSchema.m")
    schema.pin("processSchema", '["Temperature","pH"]', "Bounds=[20 80;4 8]")
    process = [numeric("Temperature", 20, 80), numeric("pH", 4, 8)]
    forced = [[35, 5]]
    cases = []

    def case(source, factors, options, *more, error=None, constraint=None):
        c = {"source": source, "factors": factors, "options": options}
        if more:
            c["also"] = list(more)
        if error:
            c["error"] = error
        if constraint:
            c["constraint"] = constraint
        cases.append(c)

    case(s.pin("fullFactorialContainsEveryKnownCorner", 'Family="full-factorial",Randomize=false', "[-1 -1;-1 1;1 -1;1 1],AbsTol=1e-14"),
         process, {"family": "full-factorial", "randomize": False})
    case(s.pin("levelsCategoricalFactorsAndReplicatesAreExplicit", 'Types=["continuous","categorical"],Bounds=[1 3;NaN NaN]',
               'Levels={[1 2 3],["A","B"]}', "Replicates=2,Randomize=false", "height(plan.PhysicalRuns),12",
               "numel(unique(plan.ReplicateGroup)),6", "[ones(6,1);2*ones(6,1)]"),
         [dict(numeric("Dose", 1, 3), levels=[1, 2, 3]), {"name": "Catalyst", "type": "categorical", "levels": ["A", "B"]}],
         {"family": "full-factorial", "replicates": 2, "randomize": False})
    case(s.pin("centersForcedRowsAndBudgetHaveNoSilentOverrun", "forced=table(35,5", "ForcedRuns=forced,CenterPoints=2,NumRuns=7,Randomize=false",
               'Family="full-factorial",CenterPoints=2,NumRuns=5', "'patworks:doe:RunBudget'"),
         process, {"family": "full-factorial", "forcedRuns": forced, "centerPoints": 2, "numRuns": 7, "randomize": False},
         {"family": "full-factorial", "centerPoints": 2, "numRuns": 5}, error="patworks:doe:RunBudget")
    case(s.pin("latinHypercubeHasOneValuePerStratum", 'Family="latin-hypercube",NumRuns=9,Seed=15', "repmat((0:8).',1,2)"),
         process, {"family": "latin-hypercube", "numRuns": 9, "seed": 15})
    case(s.pin("localSeedDoesNotConsumeTheCallerStream", 'Family="latin-hypercube",NumRuns=10,Seed=99'),
         process, {"family": "latin-hypercube", "numRuns": 10, "seed": 99})
    case(s.pin("runIDsDoNotDependOnRandomizedOrder", 'Family="full-factorial",Seed=10', 'Family="full-factorial",Seed=20'),
         process, {"family": "full-factorial", "seed": 10}, {"family": "full-factorial", "seed": 20})
    case(s.pin("blocksAndWholePlotsRemainContiguous", 'Blocks=[1;1;1;1;2;2;2;2],HardToChange="Temperature",Seed=8',
               "sum(diff(sheet.Temperature(1:4))~=0),1", "sum(diff(sheet.Temperature(5:8))~=0),1"),
         process, {"family": "full-factorial", "replicates": 2, "blocks": [1, 1, 1, 1, 2, 2, 2, 2], "hardToChange": ["Temperature"], "seed": 8})
    case(s.pin("constrainedMixtureLatticeStaysOnSimplex", "Bounds=[.2 .8;0 .8;0 .8]", "MixtureDegree=5,Randomize=false", "AbsTol=1e-12"),
         [mixture("A", 0.2, 0.8), mixture("B", 0, 0.8), mixture("C", 0, 0.8)], {"family": "mixture", "mixtureDegree": 5, "randomize": False})
    case(s.pin("constraintsCannotBeSilentlyIgnored", "ConstraintFcn=@(runs) runs.Temperature<0", "'patworks:doe:NoFeasibleRuns'"),
         process, {"family": "full-factorial"}, error="patworks:doe:NoFeasibleRuns", constraint="Temperature<0")
    case(s.pin("rankDeficientDOptimalCandidateSetFailsClearly", "candidates=table([20;20;20],[4;6;8]", 'Family="d-optimal",NumRuns=3',
               'Candidates=candidates,Model="linear"', "'patworks:doe:RankDeficient'"),
         process, {"family": "d-optimal", "numRuns": 3, "candidates": [[20, 4], [20, 6], [20, 8]], "model": "linear"},
         error="patworks:doe:RankDeficient")
    case(s.pin("fractionalFactorialUsesAnExplicitGenerator", 'Generators="a b ab",Randomize=false', "verifySize(coded,[4 3])",
               "coded(:,3),coded(:,1).*coded(:,2),AbsTol=1e-14"),
         unit("ABC"), {"family": "fractional-factorial", "generators": "a b ab", "randomize": False})
    case(s.pin("centralCompositeUsesBoundedFaceCenteredAxialPoints", 'Family="central-composite",CenterPoints=2,Randomize=false',
               "height(plan.PhysicalRuns),10", "abs(coded),1+1e-14", "sum(all(coded==0,2)),2"),
         process, {"family": "central-composite", "centerPoints": 2, "randomize": False})
    case(s.pin("boxBehnkenUsesTheInstalledStatisticsEngine", "CenterPoints=1,Randomize=false", "height(plan.PhysicalRuns),13",
               "sum(all(plan.CodedRuns{:,:}==0,2)),1"),
         unit("ABC"), {"family": "box-behnken", "centerPoints": 1, "randomize": False})
    case(s.pin("dOptimalRetainsForcedRowsAndFitsTheRunBudget", "candidates=table([20;20;50;50;80;80],[4;8;4;8;4;8]", "forced=table(35,5",
               'Family="d-optimal",NumRuns=5,Candidates=candidates', 'ForcedRuns=forced,Model="linear",Seed=9',
               "plan.Diagnostics.Rank,3", "verifyFalse(plan.Provenance.GlobalOptimumCertified)"),
         process, {"family": "d-optimal", "numRuns": 5, "candidates": [[20, 4], [20, 8], [50, 4], [50, 8], [80, 4], [80, 8]],
                   "forcedRuns": forced, "model": "linear", "seed": 9})
    six = unit([f"Factor{k}" for k in range(1, 7)])
    case(b.pin("sixFactorBoxBehnkenFitsItsActualFortyEightRunBudget", "CenterPoints=0,MaxCandidates=50,Randomize=false",
               "height(plan.PhysicalRuns),48"),
         six, {"family": "box-behnken", "maxCandidates": 50, "randomize": False})
    case(b.pin("aCapBelowTheActualBoxBehnkenSizeStillRejects", "CenterPoints=0,MaxCandidates=47", "'patworks:doe:CandidateBudget'"),
         six, {"family": "box-behnken", "maxCandidates": 47}, error="patworks:doe:CandidateBudget")
    return cases


def joint_case(root):
    s = Source(root, "MonteCarloSuiteTest.m")
    source = s.pin("designSpaceJointProbabilityUsesResidualCovariance", "RandStream('mrg32k3a', 'Seed', 3)", "Bounds=[0 10]",
                   "table(linspace(0, 10, 30).'", "noise = 0.2*[z(:,1), 0.9*z(:,1) + sqrt(1 - 0.81)*z(:,2)];",
                   "[1 + 0.5*runs.Temperature, 2 - 0.3*runs.Temperature]", "point = 3;", "nu = 30 - 2 - 2 + 1;",
                   "scale = sqrt((1 + details.Leverage)*diag(S).'/nu);", "usl = yhat + 1.1*scale;", "NumSimulations=40000, Seed=11",
                   "joint, AbsTol=0.008", "marginal, AbsTol=0.008", "joint - prod(marginal), 0.05")
    T = np.linspace(0, 10, 30)
    z = np.random.RandomState(3).standard_normal((30, 2), )
    y = np.column_stack([1 + 0.5 * T, 2 - 0.3 * T]) + 0.2 * np.column_stack([z[:, 0], 0.9 * z[:, 0] + math.sqrt(1 - 0.81) * z[:, 1]])
    X = np.column_stack([np.ones(30), T / 5 - 1])
    beta = np.linalg.lstsq(X, y, rcond=None)[0]
    S = (y - X @ beta).T @ (y - X @ beta)
    x = np.array([1, 0.0])  # point 3 of 5 on [0, 10]
    h, yhat, nu = x @ np.linalg.inv(X.T @ X) @ x, x @ beta, 27
    scale = np.sqrt((1 + h) * np.diag(S) / nu)
    usl = yhat + 1.1 * scale
    rho = S[0, 1] / math.sqrt(S[0, 0] * S[1, 1])
    a = (usl - yhat) / scale
    normal = lambda x1, x2: quad(lambda u: norm.pdf(u) * norm.cdf((x2 - rho * u) / math.sqrt(1 - rho**2)), -np.inf, x1)[0]
    density = lambda w: math.exp((nu / 2 - 1) * math.log(w) - w / 2 - (nu / 2) * math.log(2) - gammaln(nu / 2))
    joint = quad(lambda w: normal(a[0] * math.sqrt(w / nu), a[1] * math.sqrt(w / nu)) * density(w), 0, 200, epsrel=1e-8, limit=200)[0]
    marginal = 1 - 0.5 * betainc(nu / 2, 0.5, nu / (nu + a**2))
    assert joint - marginal.prod() > 0.05
    return {"source": source, "factors": [numeric("Temperature", 0, 10)], "runs": [[v] for v in T.tolist()], "y": y.tolist(), "model": "linear",
            "specs": [["-Infinity", v] for v in usl.tolist()], "options": {"gridSize": 5, "numSimulations": 40000, "seed": 11},
            "point": 2, "joint": joint, "marginal": marginal.tolist(), "absTol": 0.008}


def multi_case(root):
    s = Source(root, "MonteCarloSuiteTest.m")
    source = s.pin("designSpaceMCAndPlotCaptureJointMultiCQACompliance", "testSupport.seed(3102)", "Bounds=[50 90; 100 300]",
                   "meshgrid(linspace(50, 90, 5), linspace(100, 300, 5))",
                   "y1 = 98 - 0.015*(runs.Temperature - 70).^2 - 0.0004*(runs.Speed - 200).^2 + 0.25*randn(stream, 25, 1);",
                   "y2 = 0.8 + 0.03*(runs.Temperature - 50) + 0.08*randn(stream, 25, 1);", "[95 102; 0.5 1.7]",
                   "GridSize=25, NumSimulations=2000, MinProbability=0.90", "DesignSpaceFraction, 0.05", "DesignSpaceFraction, 0.95")
    rs = np.random.RandomState(3102)
    runs = np.array([[a, b] for a in np.linspace(50, 90, 5) for b in np.linspace(100, 300, 5)])
    T, Sp = runs.T
    y1 = 98 - 0.015 * (T - 70) ** 2 - 0.0004 * (Sp - 200) ** 2 + 0.25 * rs.standard_normal(25)
    y2 = 0.8 + 0.03 * (T - 50) + 0.08 * rs.standard_normal(25)
    return {"source": source, "factors": [numeric("Temperature", 50, 90), numeric("Speed", 100, 300)], "runs": runs.tolist(),
            "y": np.column_stack([y1, y2]).tolist(), "model": "quadratic", "specs": [[95, 102], [0.5, 1.7]],
            "options": {"gridSize": 25, "numSimulations": 2000, "minProbability": 0.9, "responseNames": ["Assay", "Impurity"], "seed": 77}}


def mixture_case(root):
    s = Source(root, "AxisAndBugFixesTest.m")
    source = s.pin("designSpaceClosesUnvariedMixtureFactors", '[1 4], PlotFactors=["A", "T"]', "GridSize=11, NumSimulations=200, Seed=3",
                   "a >= 0.4 - 1e-9", "(1 - a(feasible))/2, AbsTol=1e-12", "height(runs), 18")
    data = s.pin("mixtureModel", "Bounds=[0 1; 0 0.3; 0 0.3; 20 80]",
                 "blends = [1 0 0; 0.7 0.3 0; 0.7 0 0.3; 0.4 0.3 0.3; 0.7 0.15 0.15; 0.85 0.15 0];", "levels = [20; 50; 80];",
                 "noise = 0.01*sin(1:height(runs)).';", "y = 2*runs.A + 3*runs.B + runs.C + 0.01*runs.T + noise;")
    factor = s.pin("responseSurfaceKeepsItsExactRFactor", "inv(X.'*X), RelTol=1e-9, AbsTol=1e-12")
    blends = [[1, 0, 0], [0.7, 0.3, 0], [0.7, 0, 0.3], [0.4, 0.3, 0.3], [0.7, 0.15, 0.15], [0.85, 0.15, 0]]
    runs = [blend + [level] for level in (20, 50, 80) for blend in blends]
    y = [[2 * a + 3 * b + c + 0.01 * t + 0.01 * math.sin(k + 1)] for k, (a, b, c, t) in enumerate(runs)]
    return {"source": source, "data": data, "rFactor": factor,
            "factors": [mixture("A", 0, 1), mixture("B", 0, 0.3), mixture("C", 0, 0.3), numeric("T", 20, 80)],
            "runs": runs, "y": y, "model": "linear", "specs": [[1, 4]],
            "options": {"gridSize": 11, "numSimulations": 200, "seed": 3, "plotFactors": ["A", "T"]}}


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; data drawn with randn there are redrawn with NumPy's RandomState.",
        "design": {c["source"]["test"]: c for c in design_cases(root)},
        "designSpace": {c["source"]["test"]: c for c in (joint_case(root), multi_case(root), mixture_case(root))},
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/doe_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['design'])} design and {len(out['designSpace'])} design-space cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()
