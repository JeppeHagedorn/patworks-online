//! `design` and `designSpaceMC` against tables written by hand, PATworks'
//! own tests (`doe_patworks.json`, tools/extract_doe_fixtures.py) and an
//! independent NumPy/SciPy reference (`doe_reference.json`,
//! tools/make_doe_reference.py).
//!
//! | What | Against | Tolerance |
//! |---|---|---|
//! | factorial, mixture, centre runs | tables below | 1e-14 coded |
//! | fractional factorial, faced composite | rows MathWorks prints | exact |
//! | Box-Behnken, 3 to 17 factors | a second reading of the 1960 paper; rank | exact |
//! | Latin hypercube, run orders | NumPy's uniforms | 1e-14; exact orders |
//! | D-optimal | exhaustive search, Hadamard's bound, another search | 1e-8 in log determinant, computed here from the plan's runs |
//! | design space, same draws | NumPy's normals in the documented order | equal counts |
//! | design space, method | exact t and multivariate t | 4.5 standard errors at fixed seeds |

mod common;

use common::{flat, load, matrix, max_abs_diff};
use patworks_core::design::{
    box_behnken, central_composite, confounding, design, fractional_factorial, Constraint,
    DesignOptions, Family, Plan, Planner, RunType, Schema, SchemaFactor,
};
use patworks_core::design_space::{
    design_space, DesignSpace, DesignSpaceOptions, DesignSpaceRun, FactorRef, Setting, SurfaceModel,
};
use patworks_core::doe::{model_matrix, FactorKind, Model, ResponseSurface};
use patworks_core::{Error, Mat};
use serde_json::Value;

// ------------------------------------------------------------ helpers

/// Number; the fixtures write infinities as text.
fn num(v: &Value) -> f64 {
    match v.as_str() {
        Some("Infinity") => f64::INFINITY,
        Some("-Infinity") => f64::NEG_INFINITY,
        _ => v.as_f64().unwrap_or(f64::NAN),
    }
}

fn schema(factors: &Value) -> Schema {
    let factors = factors.as_array().unwrap().iter().map(|f| {
        let levels = f["levels"].as_array().cloned().unwrap_or_default();
        let kind = match f["type"].as_str().unwrap() {
            "continuous" => FactorKind::Continuous,
            "mixture" => FactorKind::Mixture(f["group"].as_str().unwrap().into()),
            _ => {
                FactorKind::Categorical(levels.iter().map(|l| l.as_str().unwrap().into()).collect())
            }
        };
        SchemaFactor {
            name: f["name"].as_str().unwrap().into(),
            bounds: match flat(&f["bounds"])[..] {
                [low, high] => [low, high],
                _ => [f64::NAN; 2],
            },
            levels: if matches!(kind, FactorKind::Categorical(_)) {
                Vec::new()
            } else {
                levels.iter().map(num).collect()
            },
            kind,
        }
    });
    Schema::new(factors.collect()).unwrap()
}

/// Physical rows with labels as text to level numbers.
fn runs(schema: &Schema, rows: &Value) -> Mat {
    let rows = rows.as_array().unwrap();
    let mut data = Vec::new();
    for row in rows {
        for (v, f) in row.as_array().unwrap().iter().zip(&schema.factors) {
            data.push(match &f.kind {
                FactorKind::Categorical(levels) => {
                    let label = v.as_str().unwrap();
                    (levels.iter().position(|l| l == label).unwrap() + 1) as f64
                }
                _ => num(v),
            });
        }
    }
    Mat::new(rows.len(), schema.len(), data).unwrap()
}

fn size(v: &Value, default: usize) -> usize {
    v.as_u64().map_or(default, |v| v as usize)
}

fn options(schema: &Schema, o: &Value) -> DesignOptions {
    let d = DesignOptions::default();
    let table = |v: &Value| (!v.is_null()).then(|| runs(schema, v));
    DesignOptions {
        family: Family::parse(o["family"].as_str().unwrap()).unwrap(),
        num_runs: o["numRuns"].as_f64(),
        replicates: size(&o["replicates"], d.replicates),
        center_points: size(&o["centerPoints"], d.center_points),
        forced_runs: table(&o["forcedRuns"]),
        candidates: table(&o["candidates"]),
        model: o["model"]
            .as_str()
            .map_or(d.model, |m| Model::parse(m).unwrap()),
        generators: o["generators"].as_str().unwrap_or("").into(),
        mixture_degree: size(&o["mixtureDegree"], d.mixture_degree),
        max_candidates: size(&o["maxCandidates"], d.max_candidates),
        randomize: o["randomize"].as_bool().unwrap_or(d.randomize),
        blocks: o["blocks"]
            .as_array()
            .map(|b| b.iter().map(|v| v.as_u64().unwrap()).collect()),
        hard_to_change: o["hardToChange"].as_array().map_or(Vec::new(), |h| {
            h.iter().map(|v| v.as_str().unwrap().into()).collect()
        }),
        seed: size(&o["seed"], d.seed as usize) as u32,
        ..d
    }
}

fn numeric(name: &str, bounds: [f64; 2]) -> SchemaFactor {
    SchemaFactor {
        name: name.into(),
        kind: FactorKind::Continuous,
        bounds,
        levels: Vec::new(),
    }
}

fn part(name: &str, bounds: [f64; 2]) -> SchemaFactor {
    SchemaFactor {
        kind: FactorKind::Mixture("mixture".into()),
        ..numeric(name, bounds)
    }
}

fn labels(name: &str, levels: &[&str]) -> SchemaFactor {
    SchemaFactor {
        kind: FactorKind::Categorical(levels.iter().map(|l| l.to_string()).collect()),
        ..numeric(name, [f64::NAN; 2])
    }
}

fn unit(p: usize) -> Schema {
    Schema::new(
        (1..=p)
            .map(|k| numeric(&format!("x{k}"), [-1.0, 1.0]))
            .collect(),
    )
    .unwrap()
}

fn family(family: Family) -> DesignOptions {
    DesignOptions {
        family,
        randomize: false,
        ..DesignOptions::default()
    }
}

fn id<T>(result: Result<T, Error>) -> &'static str {
    match result {
        Ok(_) => "no error",
        Err(e) => e.id,
    }
}

fn is_permutation(order: &[usize], n: usize) -> bool {
    let mut seen = vec![false; n];
    order.len() == n
        && order
            .iter()
            .all(|&i| !std::mem::replace(&mut seen[i], true))
}

/// Changes between neighbours.
fn changes(values: &[f64]) -> usize {
    values.windows(2).filter(|w| w[0] != w[1]).count()
}

/// `log det(X'X)` by Gaussian elimination of the normal matrix: not the
/// engine's QR.
fn log_det(x: &Mat) -> f64 {
    let q = x.cols;
    let mut m = vec![vec![0.0; q]; q];
    for i in 0..x.rows {
        for a in 0..q {
            for b in 0..q {
                m[a][b] += x.get(i, a) * x.get(i, b);
            }
        }
    }
    let mut sum = 0.0;
    for k in 0..q {
        let pivot = m[k].clone();
        if pivot[k] < 1e-10 {
            return f64::NEG_INFINITY;
        }
        sum += pivot[k].ln();
        for row in m.iter_mut().skip(k + 1) {
            let f = row[k] / pivot[k];
            for (v, p) in row.iter_mut().zip(&pivot) {
                *v -= f * p;
            }
        }
    }
    sum
}

// ------------------------------------------------------------ by hand

#[test]
fn full_factorial_by_hand() {
    // Two numeric factors: the first fastest.
    let process = || {
        Schema::new(vec![
            numeric("Temperature", [20.0, 80.0]),
            numeric("pH", [4.0, 8.0]),
        ])
        .unwrap()
    };
    let plan = design(
        process(),
        DesignOptions {
            center_points: 1,
            ..family(Family::FullFactorial)
        },
        None,
    )
    .unwrap();
    #[rustfmt::skip]
    let hand = [20.0, 4.0,  80.0, 4.0,  20.0, 8.0,  80.0, 8.0,  50.0, 6.0];
    assert_eq!(plan.physical.data, hand);
    #[rustfmt::skip]
    let coded = [-1.0, -1.0,  1.0, -1.0,  -1.0, 1.0,  1.0, 1.0,  0.0, 0.0];
    assert_eq!(plan.coded.data, coded);
    assert_eq!(plan.run_types[3], RunType::Design);
    assert_eq!(plan.run_types[4], RunType::Center);
    // Sorted settings: (-1,-1) (-1,1) (0,0) (1,-1) (1,1).
    assert_eq!(plan.replicate_group, [0, 3, 1, 4, 2]);

    // Declared levels in their order, crossed with labels, twice.
    let mut dose = numeric("Dose", [1.0, 3.0]);
    dose.levels = vec![3.0, 1.0, 2.0];
    let s = Schema::new(vec![dose, labels("Catalyst", &["A", "B"])]).unwrap();
    let plan = design(
        s,
        DesignOptions {
            replicates: 2,
            ..family(Family::FullFactorial)
        },
        None,
    )
    .unwrap();
    #[rustfmt::skip]
    let once = [3.0, 1.0,  1.0, 1.0,  2.0, 1.0,  3.0, 2.0,  1.0, 2.0,  2.0, 2.0];
    assert_eq!(plan.physical.data, once.repeat(2));
    assert_eq!(plan.replicate_index, [[1; 6], [2; 6]].concat());
    assert_eq!(plan.replicate_group, [4, 0, 2, 5, 1, 3].repeat(2));
}

#[test]
fn mixture_lattices_by_hand() {
    let s = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| vec![part("A", a), part("B", b), part("C", c)];
    let full = [0.0, 1.0];
    let run = |factors, degree, centers| {
        design(
            Schema::new(factors).unwrap(),
            DesignOptions {
                mixture_degree: degree,
                center_points: centers,
                ..family(Family::Mixture)
            },
            None,
        )
        .unwrap()
        .physical
    };
    let thirds = |rows: &[[f64; 3]], of: f64| -> Vec<f64> {
        rows.iter().flatten().map(|v| v / of).collect()
    };
    // {3, 3}: the first part ascending and slowest.
    #[rustfmt::skip]
    let lattice = [
        [0.0, 0.0, 3.0], [0.0, 1.0, 2.0], [0.0, 2.0, 1.0], [0.0, 3.0, 0.0], [1.0, 0.0, 2.0],
        [1.0, 1.0, 1.0], [1.0, 2.0, 0.0], [2.0, 0.0, 1.0], [2.0, 1.0, 0.0], [3.0, 0.0, 0.0],
    ];
    assert_eq!(run(s(full, full, full), 3, 0).data, thirds(&lattice, 3.0));
    // {3, 5} inside A 0.2-0.8, B and C 0-0.8, as DOEDesignTest: 14 of 21.
    #[rustfmt::skip]
    let bounded = [
        [1.0, 0.0, 4.0], [1.0, 1.0, 3.0], [1.0, 2.0, 2.0], [1.0, 3.0, 1.0], [1.0, 4.0, 0.0],
        [2.0, 0.0, 3.0], [2.0, 1.0, 2.0], [2.0, 2.0, 1.0], [2.0, 3.0, 0.0],
        [3.0, 0.0, 2.0], [3.0, 1.0, 1.0], [3.0, 2.0, 0.0],
        [4.0, 0.0, 1.0], [4.0, 1.0, 0.0],
    ];
    let cut = |centers| run(s([0.2, 0.8], [0.0, 0.8], [0.0, 0.8]), 5, centers);
    assert_eq!(cut(0).data, thirds(&bounded, 5.0));
    // Centre: lower bounds plus the remaining 0.8 in proportion to the
    // ranges 0.6, 0.8, 0.8: 0.2 + 0.48/2.2, 0.64/2.2, 0.64/2.2.
    let center = [0.2 + 0.48 / 2.2, 0.64 / 2.2, 0.64 / 2.2];
    assert!(max_abs_diff(cut(1).row(14), &center) < 1e-15);
    // Crossed with a process factor: two levels, not the three of the
    // D-optimal candidates; the lattice fastest as its members come first.
    let mut factors = s(full, full, full);
    factors.push(numeric("T", [20.0, 80.0]));
    let crossed = run(factors, 1, 0);
    #[rustfmt::skip]
    let hand = [
        0.0, 0.0, 1.0, 20.0,  0.0, 1.0, 0.0, 20.0,  1.0, 0.0, 0.0, 20.0,
        0.0, 0.0, 1.0, 80.0,  0.0, 1.0, 0.0, 80.0,  1.0, 0.0, 0.0, 80.0,
    ];
    assert_eq!(crossed.data, hand);
    // A lattice value may miss a bound by 1e-12, as 3/10 does the bound
    // 0.1 + 0.2: eight of eleven settings, seven when it misses by more.
    let ends = |low: f64, high: f64| {
        let factors = vec![part("A", [low, 1.0]), part("B", [0.0, high])];
        run(factors, 10, 0).rows
    };
    assert!(0.1 + 0.2 > 3.0 / 10.0);
    assert_eq!(ends(0.1 + 0.2, 0.7), 8);
    assert_eq!(ends(0.3, 0.7 - 5e-13), 8);
    assert_eq!(ends(0.3 + 2e-12, 1.0), 7);
    assert_eq!(ends(0.0, 0.7 - 2e-12), 7);
}

#[test]
fn published_rows_of_the_toolbox_families() {
    let r = &load("doe_reference.json")["published"];
    for case in r["fracfact"].as_array().unwrap() {
        let printed = matrix(&case["rows"]);
        let x = fractional_factorial(case["generators"].as_str().unwrap(), printed.cols, 50000)
            .unwrap();
        assert_eq!(x.rows, size(&case["of"], 0));
        assert_eq!(x.data[..printed.data.len()], printed.data);
    }
    let printed = matrix(&r["ccdesign3faced"]);
    assert_eq!(central_composite(3, 50000).unwrap(), printed);
}

#[test]
fn fractional_factorials_and_their_aliases() {
    let r = load("doe_reference.json");
    for case in r["confounding"].as_array().unwrap() {
        let generators = case["generators"].as_str().unwrap();
        let rows = matrix(&case["rows"]);
        assert_eq!(
            fractional_factorial(generators, rows.cols, 50000).unwrap(),
            rows
        );
        let names: Vec<String> = (0..rows.cols).map(|k| format!("F{k}")).collect();
        let c = confounding(generators, &names).unwrap();
        let groups: Vec<Vec<usize>> = serde_json::from_value(case["groups"].clone()).unwrap();
        assert_eq!(c.groups, groups, "{generators}");
    }
    let names: Vec<String> = ["A", "B", "C", "D"].map(String::from).to_vec();
    let c = confounding("a b c abc", &names).unwrap();
    assert_eq!(c.terms[4], "A*B");
    assert_eq!(c.words[4], "ab");
    assert_eq!(c.text(4), "A*B + C*D");
    for bad in ["", "a b -ab", "a b aa", "a b a1", "a b"] {
        assert_eq!(
            id(fractional_factorial(bad, 3, 50000)),
            "patworks:doe:Generators",
            "{bad}"
        );
    }
}

#[test]
fn box_behnken_plans_are_the_papers() {
    let r = load("doe_reference.json");
    let cases = r["boxBehnken"].as_array().unwrap();
    assert_eq!(cases.len(), 15);
    for case in cases {
        let k = size(&case["factors"], 0);
        let expected: Vec<f64> = case["rows"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|r| r.as_str().unwrap().chars())
            .map(|c| match c {
                '-' => -1.0,
                '+' => 1.0,
                _ => 0.0,
            })
            .collect();
        assert_eq!(box_behnken(k, 50000).unwrap().data, expected, "{k} factors");
        if k > 7 {
            continue;
        }
        // The full quadratic needs a centre run.
        for (centers, short) in [(0, 1), (1, 0)] {
            let plan = design(
                unit(k),
                DesignOptions {
                    center_points: centers,
                    model: Model::Quadratic,
                    ..family(Family::BoxBehnken)
                },
                None,
            )
            .unwrap();
            assert_eq!(plan.diagnostics.num_terms, size(&case["quadraticTerms"], 0));
            assert_eq!(plan.diagnostics.rank + short, plan.diagnostics.num_terms);
        }
    }
}

// ------------------------------------------------------------ PATworks' tests

fn upstream(test: &str) -> (Schema, DesignOptions, Value) {
    let case = load("doe_patworks.json")["design"][test].clone();
    let s = schema(&case["factors"]);
    let o = options(&s, &case["options"]);
    (s, o, case)
}

fn upstream_plan(test: &str) -> Plan {
    let (s, o, _) = upstream(test);
    design(s, o, None).unwrap()
}

#[test]
fn full_factorial_contains_every_known_corner() {
    let plan = upstream_plan("fullFactorialContainsEveryKnownCorner");
    for corner in [[-1.0, -1.0], [-1.0, 1.0], [1.0, -1.0], [1.0, 1.0]] {
        assert_eq!((0..4).filter(|&i| plan.coded.row(i) == corner).count(), 1);
    }
    assert_eq!(plan.run_order, [0, 1, 2, 3]);
}

#[test]
fn levels_categorical_factors_and_replicates_are_explicit() {
    let plan = upstream_plan("levelsCategoricalFactorsAndReplicatesAreExplicit");
    assert_eq!(plan.physical.rows, 12);
    assert_eq!(plan.replicate_group.iter().max(), Some(&5));
    assert_eq!(plan.replicate_index.iter().filter(|&&i| i == 1).count(), 6);
    assert_eq!(plan.replicate_index.iter().filter(|&&i| i == 2).count(), 6);
}

#[test]
fn centers_forced_rows_and_budget_have_no_silent_overrun() {
    let (s, o, case) = upstream("centersForcedRowsAndBudgetHaveNoSilentOverrun");
    let plan = design(s.clone(), o, None).unwrap();
    assert_eq!(plan.physical.rows, 7);
    assert_eq!(plan.physical.row(0), [35.0, 5.0]);
    let centers = plan.run_types.iter().filter(|t| **t == RunType::Center);
    assert_eq!(centers.count(), 2);
    let o = options(&s, &case["also"][0]);
    assert_eq!(id(design(s, o, None)), case["error"].as_str().unwrap());
}

#[test]
fn latin_hypercube_has_one_value_per_stratum() {
    let plan = upstream_plan("latinHypercubeHasOneValuePerStratum");
    for k in 0..2 {
        let strata: Vec<usize> = plan
            .coded
            .column(k)
            .iter()
            .map(|v| ((v + 1.0) / 2.0 * 9.0).floor() as usize)
            .collect();
        assert!(is_permutation(&strata, 9));
    }
    assert!(plan
        .physical
        .column(0)
        .iter()
        .all(|t| (20.0..=80.0).contains(t)));
}

#[test]
fn a_seed_repeats_its_plan() {
    // localSeedDoesNotConsumeTheCallerStream: there is no global stream here.
    let test = "localSeedDoesNotConsumeTheCallerStream";
    assert_eq!(upstream_plan(test), upstream_plan(test));
}

#[test]
fn runs_do_not_depend_on_randomized_order() {
    let (s, o, case) = upstream("runIDsDoNotDependOnRandomizedOrder");
    let first = design(s.clone(), o, None).unwrap();
    let o = options(&s, &case["also"][0]);
    let second = design(s, o, None).unwrap();
    assert_eq!(first.physical, second.physical);
    assert!(is_permutation(&first.run_order, 4) && is_permutation(&second.run_order, 4));
}

#[test]
fn blocks_and_whole_plots_remain_contiguous() {
    let plan = upstream_plan("blocksAndWholePlotsRemainContiguous");
    let sheet: Vec<f64> = plan
        .run_order
        .iter()
        .map(|&i| plan.physical.get(i, 0))
        .collect();
    let blocks: Vec<usize> = plan.run_order.iter().map(|&i| plan.blocks[i]).collect();
    assert_eq!(blocks, [0, 0, 0, 0, 1, 1, 1, 1]);
    assert_eq!((changes(&sheet[..4]), changes(&sheet[4..])), (1, 1));
    assert!(is_permutation(&plan.run_order, 8));
}

#[test]
fn constrained_mixture_lattice_stays_on_simplex() {
    let plan = upstream_plan("constrainedMixtureLatticeStaysOnSimplex");
    for i in 0..plan.physical.rows {
        let row = plan.physical.row(i);
        assert!((row.iter().sum::<f64>() - 1.0).abs() <= 1e-12);
        assert!(row[0] >= 0.2 - 1e-12 && row.iter().all(|v| *v <= 0.8 + 1e-12));
    }
}

#[test]
fn constraints_cannot_be_silently_ignored() {
    let (s, o, case) = upstream("constraintsCannotBeSilentlyIgnored");
    let mut cold = |m: &Mat| Ok(m.column(0).iter().map(|t| *t < 0.0).collect());
    let error = id(design(s, o, Some(&mut cold)));
    assert_eq!(error, case["error"].as_str().unwrap());
}

#[test]
fn rank_deficient_d_optimal_candidate_set_fails_clearly() {
    let (s, o, case) = upstream("rankDeficientDOptimalCandidateSetFailsClearly");
    assert_eq!(id(design(s, o, None)), case["error"].as_str().unwrap());
}

#[test]
fn fractional_factorial_uses_an_explicit_generator() {
    let plan = upstream_plan("fractionalFactorialUsesAnExplicitGenerator");
    assert_eq!((plan.coded.rows, plan.coded.cols), (4, 3));
    for i in 0..4 {
        let r = plan.coded.row(i);
        assert!((r[2] - r[0] * r[1]).abs() <= 1e-14);
    }
}

#[test]
fn central_composite_uses_bounded_face_centered_axial_points() {
    let plan = upstream_plan("centralCompositeUsesBoundedFaceCenteredAxialPoints");
    assert_eq!(plan.physical.rows, 10);
    assert!(plan.coded.data.iter().all(|v| v.abs() <= 1.0 + 1e-14));
    assert_eq!(
        (0..10).filter(|&i| plan.coded.row(i) == [0.0, 0.0]).count(),
        2
    );
}

#[test]
fn box_behnken_has_thirteen_runs_for_three_factors() {
    let plan = upstream_plan("boxBehnkenUsesTheInstalledStatisticsEngine");
    assert_eq!(plan.physical.rows, 13);
    assert_eq!(
        (0..13).filter(|&i| plan.coded.row(i) == [0.0; 3]).count(),
        1
    );
}

#[test]
fn d_optimal_retains_forced_rows_and_fits_the_run_budget() {
    let plan = upstream_plan("dOptimalRetainsForcedRowsAndFitsTheRunBudget");
    assert_eq!(plan.physical.rows, 5);
    assert_eq!(plan.physical.row(0), [35.0, 5.0]);
    assert_eq!(plan.diagnostics.rank, 3);
}

#[test]
fn box_behnken_budget_boundary() {
    let plan = upstream_plan("sixFactorBoxBehnkenFitsItsActualFortyEightRunBudget");
    assert_eq!(plan.physical.rows, 48);
    let (s, o, case) = upstream("aCapBelowTheActualBoxBehnkenSizeStillRejects");
    assert_eq!(id(design(s, o, None)), case["error"].as_str().unwrap());
}

// ------------------------------------------------------------ random draws

#[test]
fn latin_hypercubes_and_run_orders_follow_the_uniform_stream() {
    let r = load("doe_reference.json");
    for case in r["random"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let p = size(&case["factors"], 0);
        let mut s = unit(p);
        if case["levels"] == 3 {
            for f in &mut s.factors {
                f.levels = vec![-1.0, 0.0, 1.0];
            }
        }
        let mut o = options(&s, case);
        if case["forced"] == 1 {
            o.forced_runs = Some(Mat::new(1, p, vec![0.5; p]).unwrap());
        }
        o.blocks = case["blocks"]
            .as_str()
            .map(|b| b.bytes().map(u64::from).collect());
        for k in case["hard"].as_array().unwrap_or(&Vec::new()) {
            o.hard_to_change.push(format!("x{}", size(k, 0) + 1));
        }
        let plan = design(s, o, None).unwrap();
        assert!(
            max_abs_diff(&plan.coded.data, &flat(&case["coded"])) <= 1e-14,
            "{name}"
        );
        let order: Vec<usize> = serde_json::from_value(case["runOrder"].clone()).unwrap();
        assert_eq!(plan.run_order, order, "{name}");
    }
}

#[test]
fn run_orders_are_uniform() {
    // 4! orders of a 2 x 2 factorial over 4,800 seeds: chi-square with 23
    // degrees of freedom, 99.9 % point 49.7.
    let mut counts = std::collections::HashMap::new();
    for seed in 1..=4800 {
        let o = DesignOptions {
            seed,
            randomize: true,
            ..family(Family::FullFactorial)
        };
        let order = design(unit(2), o, None).unwrap().run_order;
        *counts.entry(order).or_insert(0.0) += 1.0;
    }
    assert_eq!(counts.len(), 24);
    let chi: f64 = counts
        .values()
        .map(|c: &f64| (c - 200.0).powi(2) / 200.0)
        .sum();
    println!("chi-square of the run orders: {chi:.1} (23 degrees of freedom)");
    assert!(chi < 49.7, "{chi}");
}

// ------------------------------------------------------------ D-optimal

/// The case's plan; checks everything that must hold for any plan.
fn d_optimal_plan(case: &Value, starts: usize, seed: u32) -> (Plan, f64) {
    let name = case["name"].as_str().unwrap();
    let s = schema(&case["factors"]);
    let n = size(&case["numRuns"], 0);
    let forced = case["forced"].as_array().unwrap().len();
    let distinct = case["avoidDuplicates"].as_bool().unwrap();
    let replicates = size(&case["replicates"], 1);
    let o = DesignOptions {
        family: Family::DOptimal,
        num_runs: Some(n as f64),
        forced_runs: (forced > 0).then(|| runs(&s, &case["forced"])),
        candidates: (!case["candidates"].is_null()).then(|| runs(&s, &case["candidates"])),
        model: Model::parse(case["model"].as_str().unwrap()).unwrap(),
        replicates,
        avoid_duplicates: distinct,
        num_starts: starts,
        seed,
        ..DesignOptions::default()
    };
    let mut sum = |m: &Mat| {
        Ok((0..m.rows)
            .map(|i| m.row(i).iter().sum::<f64>() <= 1.0)
            .collect())
    };
    let constraint: Option<&mut Constraint> = if case["constraint"].is_null() {
        None
    } else {
        Some(&mut sum)
    };
    let plan = design(s, o, constraint).unwrap();
    assert_eq!(plan.physical.rows, n, "{name}");
    assert_eq!(plan.model.matrix.cols, size(&case["terms"], 0), "{name}");
    assert_eq!(plan.selected_candidates.len(), (n - forced) / replicates);
    if distinct {
        // One of the settings for each replicate, none equal to a forced one.
        let groups = plan.replicate_group.iter().max().unwrap() + 1;
        assert_eq!(groups, forced + (n - forced) / replicates, "{name}");
    }
    if !case["constraint"].is_null() {
        assert!((0..n).all(|i| plan.physical.row(i).iter().sum::<f64>() <= 1.0));
    }
    let value = log_det(&plan.model.matrix);
    assert!((value - plan.diagnostics.log_det_information).abs() < 1e-9);
    (plan, value)
}

#[test]
fn d_optimal_plans_reach_the_best_known_determinant() {
    let r = load("doe_reference.json");
    for case in r["dOptimal"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let best = case["logDet"].as_f64().unwrap();
        // About 1 start in 90 and 1 in 30 finds the best plan of these two.
        let starts = match name {
            "3^3 quadratic n=14" | "3^4 quadratic n=18" => 1000,
            _ => 100,
        };
        let (plan, value) = d_optimal_plan(case, starts, 2300);
        let hits = plan.selection.as_ref().unwrap().starts_at_best();
        println!("{name}: {value:.9} against {best:.9}, {hits} of {starts} starts");
        assert_eq!(plan.selection.as_ref().unwrap().unfinished_starts, 0);
        if case["method"] == "search" {
            assert!(value > best - 1e-8, "{name}: {value} below {best}");
        } else {
            assert!(
                (value - best).abs() < 1e-8,
                "{name}: {value} against {best}"
            );
        }
    }
}

#[test]
fn ten_starts_keep_most_of_the_d_efficiency() {
    // PATworks' default. Not a claim of optimality: a smoke test.
    let r = load("doe_reference.json");
    for case in r["dOptimal"].as_array().unwrap() {
        let q = case["terms"].as_f64().unwrap();
        for seed in [2300, 1, 2] {
            let (_, value) = d_optimal_plan(case, 10, seed);
            let efficiency = ((value - case["logDet"].as_f64().unwrap()) / q).exp();
            assert!(efficiency >= 0.98, "{}: {efficiency}", case["name"]);
        }
    }
}

#[test]
fn d_optimal_steps_do_not_change_the_plan() {
    let o = || DesignOptions {
        family: Family::DOptimal,
        num_runs: Some(18.0),
        model: Model::Quadratic,
        ..DesignOptions::default()
    };
    let whole = design(unit(3), o(), None).unwrap();
    let mut planner = Planner::new(unit(3), o(), None).unwrap();
    let mut steps = 0;
    let mut last = 0.0;
    while !planner.step(1.0).unwrap() {
        assert!(planner.progress() >= last);
        last = planner.progress();
        steps += 1;
    }
    assert!(steps > 100 && planner.progress() == 1.0);
    assert_eq!(planner.finish().unwrap(), whole);
}

#[test]
fn d_optimal_special_cases() {
    let o = |n: f64| DesignOptions {
        family: Family::DOptimal,
        num_runs: Some(n),
        ..DesignOptions::default()
    };
    let corners = Mat::new(4, 2, vec![-1., -1., 1., -1., -1., 1., 1., 1.]).unwrap();
    // Only fixed runs.
    let fixed = DesignOptions {
        forced_runs: Some(corners.clone()),
        ..o(4.0)
    };
    let plan = design(unit(2), fixed.clone(), None).unwrap();
    assert_eq!(plan.engine, "native:fixed-runs");
    assert!(plan.selection.is_none() && plan.selected_candidates.is_empty());
    // The forced corners are not chosen again: 5 of the 9 grid points left.
    let more = DesignOptions {
        num_runs: Some(6.0),
        ..fixed.clone()
    };
    let plan = design(unit(2), more, None).unwrap();
    assert_eq!(
        (plan.candidate_count, plan.rejected_candidate_count),
        (5, 0)
    );
    // Budgets.
    let budget = "patworks:doe:RunBudget";
    assert_eq!(id(design(unit(2), o(2.0), None)), budget); // fewer than terms
    assert_eq!(id(design(unit(2), o(10.0), None)), budget); // nine candidates
    let odd = DesignOptions {
        replicates: 2,
        ..o(7.0)
    };
    assert_eq!(id(design(unit(2), odd, None)), budget);
    let none = DesignOptions {
        num_runs: None,
        ..o(1.0)
    };
    assert_eq!(id(design(unit(2), none, None)), budget);
    // Two settings twice: four runs, three terms, but rank two.
    let two = DesignOptions {
        replicates: 2,
        ..o(4.0)
    };
    assert_eq!(id(design(unit(2), two, None)), "patworks:doe:RankDeficient");
    // Fixed runs alone that cannot estimate the model, though the
    // candidates could.
    let same = DesignOptions {
        forced_runs: Some(corners.select_rows(&[0, 0, 1, 1])),
        ..o(4.0)
    };
    assert_eq!(
        id(design(unit(2), same, None)),
        "patworks:doe:RankDeficient"
    );
    // Explicit terms: intercept, x1, x1 x2; and none given is the default.
    for (terms, count) in [
        (vec![vec![0., 0.], vec![1., 0.], vec![1., 1.]], 3),
        (vec![], 3),
    ] {
        let explicit = DesignOptions {
            terms: Some(terms),
            ..o(4.0)
        };
        let plan = design(unit(2), explicit, None).unwrap();
        assert_eq!(plan.model.terms.len(), count);
        // Four distinct corners are best for both models.
        assert!((log_det(&plan.model.matrix) - 3.0 * 4f64.ln()).abs() < 1e-12);
    }
    // Duplicate candidates count once; indices refer to the list as given.
    let mut list = corners.select_rows(&[0, 0, 1, 2, 3]);
    list.data[4] = 1.0;
    let given = DesignOptions {
        candidates: Some(list),
        ..o(4.0)
    };
    let plan = design(unit(2), given, None).unwrap();
    assert_eq!(plan.selected_candidates, [0, 2, 3, 4]);
    // Ten three-level factors: 59,049 candidates.
    assert_eq!(
        id(design(unit(10), o(20.0), None)),
        "patworks:doe:CandidateBudget"
    );
}

#[test]
fn the_searchs_log_determinant_counts_the_fixed_runs() {
    let forced = Mat::new(2, 2, vec![-1.0, -1.0, 0.5, 1.0]).unwrap();
    for (forced, centers, replicates, n) in [
        (None, 0, 1, 6.0),
        (Some(forced.clone()), 0, 1, 8.0),
        (None, 2, 1, 8.0),
        (Some(forced), 2, 3, 22.0),
    ] {
        let fixed = forced.as_ref().map_or(0, |m| m.rows) + centers;
        let o = DesignOptions {
            family: Family::DOptimal,
            num_runs: Some(n),
            model: Model::Quadratic,
            forced_runs: forced,
            center_points: centers,
            replicates,
            ..DesignOptions::default()
        };
        let plan = design(unit(2), o, None).unwrap();
        // K replicates of the plan beside the fixed runs: K (X'X + F'F / K).
        let of_search = plan.selection.as_ref().unwrap().log_det + 6.0 * (replicates as f64).ln();
        let all = log_det(&plan.model.matrix);
        assert!((of_search - all).abs() < 1e-10, "{of_search} against {all}");
        // Leaving the fixed runs out is another number, so this can fail.
        let chosen: Vec<usize> = (0..plan.physical.rows)
            .filter(|&i| plan.run_types[i] == RunType::Design)
            .collect();
        let without = log_det(&plan.model.matrix.select_rows(&chosen));
        assert_eq!(fixed > 0, all - without > 0.1, "{all} against {without}");
    }
}

#[test]
fn a_step_without_work_still_ends_the_search() {
    // As a missing argument from JavaScript (NaN) or 0 would ask.
    let o = || DesignOptions {
        family: Family::DOptimal,
        num_runs: Some(6.0),
        model: Model::Quadratic,
        ..DesignOptions::default()
    };
    let whole = design(unit(2), o(), None).unwrap();
    for work in [0.0, -1.0, f64::NAN] {
        let mut planner = Planner::new(unit(2), o(), None).unwrap();
        let ended = (0..10_000).any(|_| planner.step(work).unwrap());
        assert!(ended, "work {work}: progress {}", planner.progress());
        assert_eq!(planner.finish().unwrap(), whole);
    }
}

#[test]
fn selected_candidates_count_in_the_list_as_given() {
    // Rows 0 and 2 break the constraint, row 4 repeats row 1; the four
    // corners left are the best four runs of a linear model.
    #[rustfmt::skip]
    let list = [
        0.5, 0.5,  -1.0, -1.0,  1.0, 0.5,  1.0, -1.0,  -1.0, -1.0,  -1.0, 1.0,  1.0, 1.0,
    ];
    let plan = |forced: Option<Mat>| {
        let o = DesignOptions {
            family: Family::DOptimal,
            num_runs: Some(4.0),
            candidates: Some(Mat::new(7, 2, list.to_vec()).unwrap()),
            forced_runs: forced,
            ..DesignOptions::default()
        };
        let mut corners = |m: &Mat| Ok(m.column(1).iter().map(|v| *v != 0.5).collect());
        design(unit(2), o, Some(&mut corners)).unwrap()
    };
    let free = plan(None);
    assert_eq!(free.selected_candidates, [1, 3, 5, 6]);
    assert_eq!(
        (free.candidate_count, free.rejected_candidate_count),
        (4, 2)
    );
    // Row 3 is forced, so it is no longer a candidate.
    let forced = plan(Some(Mat::new(1, 2, vec![1.0, -1.0]).unwrap()));
    assert_eq!(forced.selected_candidates, [1, 5, 6]);
    assert_eq!(forced.candidate_count, 3);
}

/// One continuous factor, quadratic, D-optimal, in standard order.
fn middle_plan(
    bounds: [f64; 2],
    levels: &[f64],
    centers: usize,
    forced: Option<f64>,
    runs: f64,
) -> Result<Plan, Error> {
    let o = DesignOptions {
        num_runs: Some(runs),
        center_points: centers,
        forced_runs: forced.map(|v| Mat::new(1, 1, vec![v]).unwrap()),
        model: Model::Quadratic,
        ..family(Family::DOptimal)
    };
    let factor = SchemaFactor {
        levels: levels.to_vec(),
        ..numeric("x", bounds)
    };
    design(Schema::new(vec![factor]).unwrap(), o, None)
}

#[test]
fn centre_and_forced_runs_can_miss_the_middle_level_by_rounding() {
    // Documented in design.rs: PATworks' arithmetic, not a wish.
    let budget = "patworks:doe:RunBudget"; // two candidates left for three runs
    let bounds = [3.6, 29.9];
    let p = middle_plan(bounds, &[], 1, None, 4.0).unwrap();
    assert_eq!(p.physical.data, [3.6, 16.750000000000004, 29.9, 16.75]);
    assert_eq!((p.candidate_count, p.replicate_group[3]), (3, 1));
    assert_eq!(p.replicate_group[1], 2);
    assert_eq!(id(middle_plan(bounds, &[], 0, Some(16.75), 4.0)), budget);
    // The other way round: here the forced run misses it.
    let bounds = [4.67, 7.89];
    assert_eq!(id(middle_plan(bounds, &[], 1, None, 4.0)), budget);
    let p = middle_plan(bounds, &[], 0, Some(6.28), 4.0).unwrap();
    assert_eq!(p.physical.data, [6.28, 4.67, 6.279999999999999, 7.89]);
    assert_eq!(
        (p.candidate_count, &p.replicate_group[..]),
        (3, &[2, 0, 1, 3][..])
    );
    // The same number as declared level and as forced run is one setting.
    let levels = [4.67, 6.28, 7.89];
    assert_eq!(id(middle_plan(bounds, &levels, 0, Some(6.28), 4.0)), budget);
    let p = middle_plan(bounds, &levels, 0, Some(6.28), 3.0).unwrap();
    assert_eq!(p.physical.data, [6.28, 4.67, 7.89]);
    assert_eq!(
        (p.candidate_count, &p.replicate_group[..]),
        (2, &[1, 0, 2][..])
    );
    // Declared levels with a centre run are not.
    let p = middle_plan(bounds, &levels, 1, None, 4.0).unwrap();
    assert_eq!(p.candidate_count, 3);
}

#[test]
fn only_the_middle_typed_twice_is_always_one_setting() {
    // The rates in design.rs, over 1,000 bounds with two decimals.
    let mut missed = [0; 4];
    for i in 0..1000u32 {
        let (low, width) = (i * 37 % 5000, 1 + i * 61 % 4999);
        let at = |hundredths: u32| f64::from(hundredths) / 100.0;
        let bounds = [at(low), at(low + width)];
        // As typed: the decimal number nearest to the middle.
        let middle = f64::from(2 * low + width) / 200.0;
        let levels = [bounds[0], middle, bounds[1]];
        for (count, (levels, centers, forced)) in missed.iter_mut().zip([
            (&levels[..], 0, Some(middle)),
            (&[], 1, None),
            (&[], 0, Some(middle)),
            (&levels, 1, None),
        ]) {
            let plan = middle_plan(bounds, levels, centers, forced, 3.0).unwrap();
            *count += usize::from(plan.candidate_count != 2);
        }
    }
    println!("not the middle level: {missed:?} of 1000");
    let [typed_twice, center, forced, levels_and_center] = missed;
    assert_eq!(typed_twice, 0);
    assert!((1..=30).contains(&center));
    assert!((150..=350).contains(&forced) && (150..=350).contains(&levels_and_center));
}

// ------------------------------------------------------------ rules by hand

#[test]
fn defaults_are_those_of_the_m_files() {
    // The arguments blocks of design.m and designSpaceMC.m, commit b882c28.
    assert_eq!(
        DesignOptions::default(),
        DesignOptions {
            family: Family::FullFactorial,
            num_runs: None,
            replicates: 1,
            center_points: 0,
            forced_runs: None,
            candidates: None,
            model: Model::Linear,
            terms: None,
            generators: String::new(),
            mixture_degree: 3,
            num_starts: 10,
            avoid_duplicates: true,
            max_candidates: 50000,
            randomize: true,
            blocks: None,
            hard_to_change: Vec::new(),
            seed: 2300,
        }
    );
    assert_eq!(
        DesignSpaceOptions::default(),
        DesignSpaceOptions {
            plot_factors: None,
            fixed_values: Vec::new(),
            grid_size: 41,
            num_simulations: 5000,
            predictive: true,
            min_probability: 0.90,
            response_names: None,
            seed: 2300,
        }
    );
}

#[test]
fn blocks_run_in_order_of_first_appearance() {
    let plan = |labels: Option<Vec<u64>>, seed| {
        let o = DesignOptions {
            blocks: labels,
            randomize: true,
            seed,
            ..family(Family::FullFactorial)
        };
        design(unit(2), o, None).unwrap()
    };
    for seed in 1..=20 {
        let p = plan(Some(vec![9, 2, 5, 9]), seed);
        assert_eq!(p.blocks, [0, 1, 2, 0]);
        assert!(is_permutation(&p.run_order, 4));
        assert_eq!(p.run_order[2..], [1, 2]);
    }
    // No labels at all is one block, as `isempty(blocks)` in design.m.
    assert_eq!(plan(Some(Vec::new()), 3), plan(None, 3));
}

#[test]
fn encode_accepts_rounding_and_no_more() {
    let accepts = |s: &Schema, row: &[f64]| {
        let row = Mat::new(1, row.len(), row.to_vec()).unwrap();
        match s.encode(&row) {
            Ok(_) => "",
            Err(e) => e.id,
        }
    };
    let outside = "patworks:doe:FactorBounds";
    // 8 min(max(eps(low), eps(high)), eps(high - low)), as (units accepted,
    // unit in the last place) of each bound: eps(60) = 2^-47 below eps(80) =
    // 2^-46, so 2^-44; eps(70) = 2^-46 below eps(130) = 2^-45, so 2^-43;
    // 8 eps(1) = 2^-49, less than one unit of 1000 or 1001 (2^-43).
    let ulp = |power| 2f64.powi(power);
    for (bounds, (low_units, below), (high_units, above)) in [
        ([20.0, 80.0], (16.0, ulp(-48)), (4.0, ulp(-46))),
        ([-60.0, 70.0], (16.0, ulp(-47)), (8.0, ulp(-46))),
        ([1000.0, 1001.0], (0.0, ulp(-43)), (0.0, ulp(-43))),
    ] {
        let s = Schema::new(vec![numeric("x", bounds)]).unwrap();
        for (v, expected) in [
            (bounds[0] - low_units * below, ""),
            (bounds[0] - (low_units + 1.0) * below, outside),
            (bounds[1] + high_units * above, ""),
            (bounds[1] + (high_units + 1.0) * above, outside),
        ] {
            assert_eq!(accepts(&s, &[v]), expected, "{bounds:?}: {v:e}");
        }
    }
    // Mixture parts: 1e-12 beyond a bound, 1e-10 beside a sum of one.
    let s = Schema::new(vec![part("A", [0.2, 0.7]), part("B", [0.0, 0.8])]).unwrap();
    let sum = "patworks:doe:MixtureSum";
    for (row, expected) in [
        ([0.7 + 0.9e-12, 0.3], ""),
        ([0.7 + 1.1e-12, 0.3], outside),
        ([0.2 - 0.9e-12, 0.8], ""),
        ([0.2 - 1.1e-12, 0.8], outside),
        ([0.5 + 0.9e-10, 0.5], ""),
        ([0.5 + 1.1e-10, 0.5], sum),
        ([0.5 - 0.9e-10, 0.5], ""),
        ([0.5 - 1.1e-10, 0.5], sum),
    ] {
        assert_eq!(accepts(&s, &row), expected, "{row:?}");
    }
}

// ------------------------------------------------------------ refusals

#[test]
fn refusals_keep_patworks_identifiers() {
    let refused = |s: Schema, o: DesignOptions| id(design(s, o, None));
    let with_label =
        || Schema::new(vec![numeric("x", [-1.0, 1.0]), labels("c", &["P", "Q"])]).unwrap();
    let blend = || Schema::new(vec![part("A", [0.0, 1.0]), part("B", [0.0, 1.0])]).unwrap();
    let base = family(Family::FullFactorial);
    let unsupported = "patworks:doe:UnsupportedFamily";
    assert_eq!(refused(blend(), base.clone()), unsupported);
    assert_eq!(refused(unit(2), family(Family::Mixture)), unsupported);
    for f in [
        Family::FractionalFactorial,
        Family::CentralComposite,
        Family::BoxBehnken,
        Family::LatinHypercube,
    ] {
        assert_eq!(refused(with_label(), family(f)), unsupported);
    }
    assert_eq!(refused(unit(2), family(Family::BoxBehnken)), unsupported);
    assert_eq!(
        refused(unit(1), family(Family::CentralComposite)),
        unsupported
    );
    let edit = |f: &dyn Fn(&mut DesignOptions)| {
        let mut o = base.clone();
        f(&mut o);
        o
    };
    let budget = "patworks:doe:RunBudget";
    for n in [0.0, 2.5, f64::NAN] {
        assert_eq!(refused(unit(2), edit(&|o| o.num_runs = Some(n))), budget);
    }
    assert_eq!(refused(unit(2), family(Family::LatinHypercube)), budget);
    assert_eq!(
        refused(with_label(), edit(&|o| o.center_points = 1)),
        "patworks:doe:CenterPoints"
    );
    assert_eq!(
        refused(unit(2), edit(&|o| o.candidates = Some(Mat::zeros(1, 2)))),
        "patworks:doe:Candidates"
    );
    assert_eq!(
        refused(unit(2), edit(&|o| o.blocks = Some(vec![1; 3]))),
        "patworks:doe:Blocks"
    );
    for hard in [vec!["y"], vec!["x1", "x1"]] {
        let hard: Vec<String> = hard.into_iter().map(String::from).collect();
        assert_eq!(
            refused(unit(2), edit(&|o| o.hard_to_change = hard.clone())),
            "patworks:doe:HardToChange"
        );
    }
    let outside = Mat::new(1, 2, vec![0.0, 1.5]).unwrap();
    assert_eq!(
        refused(unit(2), edit(&|o| o.forced_runs = Some(outside.clone()))),
        "patworks:doe:FactorBounds"
    );
    let uneven = Mat::new(1, 2, vec![0.5, 0.6]).unwrap();
    let mixture = DesignOptions {
        forced_runs: Some(uneven),
        ..family(Family::Mixture)
    };
    assert_eq!(refused(blend(), mixture), "patworks:doe:MixtureSum");
    // No lattice point of degree 1 inside 0.4-0.6.
    let narrow = Schema::new(vec![part("A", [0.4, 0.6]), part("B", [0.4, 0.6])]).unwrap();
    let coarse = DesignOptions {
        mixture_degree: 1,
        ..family(Family::Mixture)
    };
    assert_eq!(refused(narrow, coarse), "patworks:doe:NoFeasibleRuns");
    assert_eq!(
        refused(unit(17), base.clone()),
        "patworks:doe:CandidateBudget"
    );
    // This port's limit, before anything is expanded.
    let large = edit(&|o| o.max_candidates = usize::MAX);
    assert_eq!(refused(unit(40), large), "patworks:doe:TooLarge");
    let large = edit(&|o| o.replicates = 1 << 40);
    assert_eq!(refused(unit(2), large), "patworks:doe:TooLarge");

    // Constraints: a centre run outside, a wrong length, their own errors.
    let center = edit(&|o| o.center_points = 1);
    let mut corner = |m: &Mat| Ok(m.column(0).iter().map(|v| *v != 0.0).collect());
    assert_eq!(
        id(design(unit(2), center, Some(&mut corner))),
        "patworks:doe:InfeasibleForcedRun"
    );
    let mut short = |_: &Mat| Ok(vec![true]);
    assert_eq!(
        id(design(unit(2), base.clone(), Some(&mut short))),
        "patworks:doe:Constraint"
    );
    let mut fails = |_: &Mat| Err(Error::new("my:own", "stop"));
    assert_eq!(
        id(design(unit(2), base.clone(), Some(&mut fails))),
        "my:own"
    );
    // A constraint removes a corner: counted, and the budget notices.
    let mut three = |m: &Mat| Ok((0..m.rows).map(|i| m.row(i) != [1.0, 1.0]).collect());
    let plan = design(unit(2), base.clone(), Some(&mut three)).unwrap();
    assert_eq!(
        (plan.candidate_count, plan.rejected_candidate_count),
        (4, 1)
    );
    let four = edit(&|o| o.num_runs = Some(4.0));
    assert_eq!(id(design(unit(2), four, Some(&mut three))), budget);
}

// ------------------------------------------------------------ design space

fn surface(m: &Value) -> SurfaceModel {
    let schema = schema(&m["factors"]);
    let model = Model::parse(m["model"].as_str().unwrap()).unwrap();
    let coded = schema.encode(&runs(&schema, &m["runs"])).unwrap();
    let x = model_matrix(&coded, &schema.model_factors(), model, None).unwrap();
    SurfaceModel {
        surface: ResponseSurface::fit(&x.matrix, &matrix(&m["y"])).unwrap(),
        schema,
        model,
        terms: None,
    }
}

fn space_options(o: &Value) -> DesignSpaceOptions {
    let d = DesignSpaceOptions::default();
    DesignSpaceOptions {
        plot_factors: o["plotFactors"].as_array().map(|list| {
            list.iter()
                .map(|v| FactorRef::Name(v.as_str().unwrap().into()))
                .collect()
        }),
        fixed_values: o["fixedValues"].as_object().map_or(Vec::new(), |f| {
            f.iter()
                .map(|(k, v)| {
                    let setting = match v.as_str() {
                        Some(label) => Setting::Label(label.into()),
                        None => Setting::Number(num(v)),
                    };
                    (k.clone(), setting)
                })
                .collect()
        }),
        grid_size: size(&o["gridSize"], d.grid_size),
        num_simulations: size(&o["numSimulations"], d.num_simulations),
        predictive: o["mode"] != "mean",
        seed: size(&o["seed"], d.seed as usize) as u32,
        ..d
    }
}

fn specs(v: &Value) -> Vec<[f64; 2]> {
    let pair = |r: &Value| [num(&r[0]), num(&r[1])];
    v.as_array().unwrap().iter().map(pair).collect()
}

#[test]
fn design_space_makes_the_documented_draws() {
    let r = load("doe_reference.json");
    for case in r["designSpace"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let models: Vec<_> = case["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(surface)
            .collect();
        let o = space_options(&case["options"]);
        let draws = o.num_simulations as f64;
        let ds = design_space(&models, &specs(&case["specs"]), o).unwrap();
        assert_eq!(ds.grid.rows, size(&case["points"], 0), "{name}");
        let ok: Vec<usize> = serde_json::from_value(case["feasible"].clone()).unwrap();
        let feasible: Vec<usize> = (0..ds.grid.rows).filter(|&i| ds.feasible[i]).collect();
        assert_eq!(feasible, ok, "{name}");
        let counts = |p: &[f64]| p.iter().map(|v| (v * draws).round()).collect::<Vec<_>>();
        let joint: Vec<f64> = ok.iter().map(|&i| ds.joint_probability[i]).collect();
        assert_eq!(counts(&joint), flat(&case["joint"]), "{name}: joint");
        let marginal = ds.marginal_probability.select_rows(&ok);
        assert_eq!(
            counts(&marginal.data),
            flat(&case["marginal"]),
            "{name}: marginal"
        );
        // Relative to the spread, as rounding is.
        let sd = flat(&case["sd"]);
        for (what, got, want) in [
            ("mean", &ds.mean_predictions, flat(&case["mean"])),
            ("sd", &ds.prediction_sd, sd.clone()),
        ] {
            let got = got.select_rows(&ok).data;
            for ((g, w), s) in got.iter().zip(&want).zip(&sd) {
                assert!(
                    (g - w).abs() <= 1e-9 * s.max(w.abs()),
                    "{name}: {what} {g} {w}"
                );
            }
        }
        // Mean, minimum, maximum over the whole grid and the first best
        // point, from the reference's counts: 0 where the mixture is open.
        let mut joint = vec![0.0; ds.grid.rows];
        let mut marginal = vec![vec![0.0; ds.grid.rows]; ds.response_names.len()];
        let rows = flat(&case["marginal"]);
        for (k, &i) in ok.iter().enumerate() {
            joint[i] = num(&case["joint"][k]);
            for (r, m) in marginal.iter_mut().enumerate() {
                m[i] = rows[k * ds.response_names.len() + r] / draws;
            }
        }
        let largest = |v: &[f64]| v.iter().copied().fold(0.0, f64::max);
        let top = largest(&joint);
        assert_eq!(Some(ds.best), joint.iter().position(|v| *v == top));
        assert_eq!(ds.compliance.len(), marginal.len());
        for (got, m) in ds.compliance.iter().zip(&marginal) {
            let mean = m.iter().sum::<f64>() / m.len() as f64;
            let least = m.iter().copied().fold(f64::INFINITY, f64::min);
            assert!(max_abs_diff(got, &[mean, least, largest(m)]) < 1e-12);
        }
        let ids: Vec<&str> = ds.warnings.iter().map(|w| w.0).collect();
        let expected: Vec<String> = serde_json::from_value(case["warnings"].clone()).unwrap();
        assert_eq!(ids, expected, "{name}");
    }
}

#[test]
fn design_space_probabilities_are_the_exact_t() {
    let r = load("doe_reference.json");
    let draws = 40000.0f64;
    for case in r["designSpace"].as_array().unwrap() {
        let exact = &case["exact"];
        if exact.is_null() {
            continue;
        }
        let name = case["name"].as_str().unwrap();
        let models: Vec<_> = case["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(surface)
            .collect();
        let o = DesignSpaceOptions {
            num_simulations: draws as usize,
            ..space_options(&case["options"])
        };
        let ds = design_space(&models, &specs(&case["specs"]), o).unwrap();
        let mut worst = 0.0f64;
        let mut check = |got: &[f64], want: Vec<f64>| {
            for (g, w) in got.iter().zip(want) {
                // At least one expected count, for near-certain points.
                let se = (w * (1.0 - w) / draws).sqrt().max(1.0 / draws);
                worst = worst.max((g - w).abs() / se);
            }
        };
        check(&ds.marginal_probability.data, flat(&exact["marginal"]));
        check(&ds.joint_probability, flat(&exact["joint"]));
        println!("{name}: largest deviation {worst:.2} standard errors");
        assert!(worst < 4.5, "{name}: {worst}");
        // SD: standard error sqrt((kurtosis - 1) / 4B), kurtosis 3 + 6/(nu - 4).
        let dfe = size(&exact["dfe"], 0) as f64;
        if ds.response_names.len() == 1 && dfe > 4.0 {
            let se = ((2.0 + 6.0 / (dfe - 4.0)) / (4.0 * draws)).sqrt();
            for (g, w) in ds.prediction_sd.data.iter().zip(flat(&exact["sd"])) {
                assert!((g / w - 1.0).abs() < 4.5 * se, "{name}: SD {g} against {w}");
            }
        }
    }
}

#[test]
fn joint_responses_lose_degrees_of_freedom_and_modes_differ() {
    // The check above can tell the laws apart: the same response alone
    // (t with 6) and beside two others (t with 4), and mean from predictive.
    let r = load("doe_reference.json");
    let case = r["designSpace"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "three joint responses, DFE 6, predictive")
        .unwrap();
    let three = surface(&case["models"][0]);
    let mut one = case["models"][0].clone();
    for row in one["y"].as_array_mut().unwrap() {
        row.as_array_mut().unwrap().truncate(1);
    }
    let one = surface(&one);
    let limits = |half: f64| {
        let ds = probe(&three, &[[f64::NEG_INFINITY, f64::INFINITY]; 3], true);
        let y = ds.mean_predictions.get(12, 0);
        [y - half, y + half]
    };
    let half = 2.5 * (1.1 * three.surface.residual_variance[0]).sqrt();
    let open = [f64::NEG_INFINITY, f64::INFINITY];
    let alone = probe(&one, &[limits(half)], true)
        .marginal_probability
        .get(12, 0);
    let beside = probe(&three, &[limits(half), open, open], true)
        .marginal_probability
        .get(12, 0);
    let mean = probe(&one, &[limits(half / 3.0)], false)
        .marginal_probability
        .get(12, 0);
    let future = probe(&one, &[limits(half / 3.0)], true)
        .marginal_probability
        .get(12, 0);
    println!(
        "alone {alone:.4}, beside two others {beside:.4}; mean {mean:.4}, predictive {future:.4}"
    );
    let apart = |p: f64, q: f64| {
        let se = ((p * (1.0 - p) + q * (1.0 - q)) / 40000.0).sqrt();
        (p - q) / se
    };
    assert!(apart(alone, beside) > 20.0 && apart(mean, future) > 20.0);
}

fn probe(model: &SurfaceModel, specs: &[[f64; 2]], predictive: bool) -> DesignSpace {
    let o = DesignSpaceOptions {
        grid_size: 5,
        num_simulations: 40000,
        predictive,
        ..DesignSpaceOptions::default()
    };
    design_space(std::slice::from_ref(model), specs, o).unwrap()
}

#[test]
fn design_space_joint_probability_uses_residual_covariance() {
    let c = &load("doe_patworks.json")["designSpace"]
        ["designSpaceJointProbabilityUsesResidualCovariance"];
    let model = surface(c);
    let o = space_options(&c["options"]);
    let ds = design_space(&[model], &specs(&c["specs"]), o).unwrap();
    let (point, tolerance) = (size(&c["point"], 0), num(&c["absTol"]));
    let joint = ds.joint_probability[point];
    println!("joint {joint:.4} against {:.4}", num(&c["joint"]));
    assert!((joint - num(&c["joint"])).abs() <= tolerance);
    let marginal = ds.marginal_probability.row(point);
    assert!(max_abs_diff(marginal, &flat(&c["marginal"])) <= tolerance);
    assert!(joint - marginal[0] * marginal[1] > 0.05);
}

#[test]
fn design_space_captures_joint_multi_cqa_compliance() {
    let c = &load("doe_patworks.json")["designSpace"]
        ["designSpaceMCAndPlotCaptureJointMultiCQACompliance"];
    let o = DesignSpaceOptions {
        response_names: serde_json::from_value(c["options"]["responseNames"].clone()).unwrap(),
        min_probability: num(&c["options"]["minProbability"]),
        ..space_options(&c["options"])
    };
    let ds = design_space(&[surface(c)], &specs(&c["specs"]), o).unwrap();
    assert_eq!(
        (ds.axis1.len(), ds.axis2.len(), ds.grid.rows),
        (25, 25, 625)
    );
    println!("design space fraction {:.3}", ds.design_space_fraction);
    assert!(ds.design_space_fraction > 0.05 && ds.design_space_fraction < 0.95);
    for i in 0..625 {
        let row = ds.marginal_probability.row(i);
        assert!(ds.joint_probability[i] <= row[0].min(row[1]) + 1e-12);
        assert!(ds.joint_probability[i] <= ds.joint_probability[ds.best]);
        assert_eq!(ds.in_design_space[i], ds.joint_probability[i] >= 0.9);
    }
    assert_eq!(ds.response_names, ["Assay", "Impurity"]);
    assert_eq!(ds.grid.row(1), [50.0, 100.0 + 200.0 / 24.0]); // second factor fastest
}

#[test]
fn design_space_closes_unvaried_mixture_factors() {
    let c = &load("doe_patworks.json")["designSpace"]["designSpaceClosesUnvariedMixtureFactors"];
    let model = surface(c);
    // responseSurfaceKeepsItsExactRFactor: inv(R) inv(R)' X'X = I.
    let coded = model
        .schema
        .encode(&runs(&model.schema, &c["runs"]))
        .unwrap();
    let x = model_matrix(&coded, &model.schema.model_factors(), model.model, None)
        .unwrap()
        .matrix;
    let (q, r) = (x.cols, &model.surface.r_factor);
    for a in 0..q {
        for b in 0..q {
            let rtr: f64 = (0..q).map(|k| r[k * q + a] * r[k * q + b]).sum();
            let xtx: f64 = (0..x.rows).map(|i| x.get(i, a) * x.get(i, b)).sum();
            assert!((rtr - xtx).abs() <= 1e-12 * x.rows as f64);
        }
    }
    let ds = design_space(&[model], &specs(&c["specs"]), space_options(&c["options"])).unwrap();
    for i in 0..ds.grid.rows {
        let g = ds.grid.row(i);
        assert!((g[0] + g[1] + g[2] - 1.0).abs() <= 1e-12);
        let a = ds.axis1[i / 11];
        assert_eq!(ds.feasible[i], a >= 0.4 - 1e-9);
        if ds.feasible[i] {
            assert!((g[1] - (1.0 - a) / 2.0).abs() <= 1e-12 && g[0] == a);
        } else {
            assert_eq!(ds.joint_probability[i], 0.0);
            assert!(!ds.in_design_space[i] && ds.mean_predictions.get(i, 0).is_nan());
            assert_eq!(g, ds.grid.row(44)); // the first feasible point
        }
    }
}

/// A fit of `y` to coded rows given in physical units.
fn fitted(
    schema: Schema,
    rows: Vec<Vec<f64>>,
    y: Vec<Vec<f64>>,
    terms: Option<Vec<Vec<f64>>>,
) -> SurfaceModel {
    let physical = Mat::new(rows.len(), schema.len(), rows.concat()).unwrap();
    let coded = schema.encode(&physical).unwrap();
    let (factors, model) = (schema.model_factors(), Model::Linear);
    let x = model_matrix(&coded, &factors, model, terms.as_deref()).unwrap();
    let y = Mat::new(y.len(), y[0].len(), y.concat()).unwrap();
    SurfaceModel {
        surface: ResponseSurface::fit(&x.matrix, &y).unwrap(),
        schema,
        model,
        terms,
    }
}

const OPEN: [f64; 2] = [f64::NEG_INFINITY, f64::INFINITY];

fn small(grid_size: usize) -> DesignSpaceOptions {
    DesignSpaceOptions {
        grid_size,
        num_simulations: 100,
        ..DesignSpaceOptions::default()
    }
}

#[test]
fn open_mixture_parts_share_by_the_middle_of_their_bounds() {
    // Middles of B and C 0.2 and 0.6: a quarter and three quarters of the
    // rest. At A = 0.8 C would be 0.15, below its bound.
    let s = Schema::new(vec![
        part("A", [0.0, 0.8]),
        part("B", [0.0, 0.4]),
        part("C", [0.2, 1.0]),
    ])
    .unwrap();
    let rows = [
        [0.0, 0.0, 1.0],
        [0.0, 0.4, 0.6],
        [0.8, 0.0, 0.2],
        [0.4, 0.4, 0.2],
        [0.4, 0.2, 0.4],
    ];
    let y = [1.0, 2.0, 1.5, 2.5, 2.2].map(|v| vec![v]).to_vec();
    let model = fitted(s, rows.map(|r| r.to_vec()).to_vec(), y, None);
    let o = DesignSpaceOptions {
        plot_factors: Some(vec![FactorRef::Name("A".into())]),
        ..small(5)
    };
    let ds = design_space(&[model], &[OPEN], o).unwrap();
    assert_eq!(ds.feasible, [true, true, true, true, false]);
    #[rustfmt::skip]
    let hand = [
        0.0, 0.25, 0.75,  0.2, 0.2, 0.6,  0.4, 0.15, 0.45,  0.6, 0.1, 0.3,
        0.0, 0.25, 0.75, // the first feasible point stands in
    ];
    assert!(max_abs_diff(&ds.grid.data, &hand) < 1e-15);
    // Certain at four of five points.
    assert_eq!(ds.joint_probability, [1.0, 1.0, 1.0, 1.0, 0.0]);
    assert!(max_abs_diff(&ds.compliance[0], &[0.8, 0.0, 1.0]) < 1e-15);
    assert_eq!((ds.best, ds.design_space_fraction), (0, 0.8));
}

#[test]
fn a_mixture_part_may_miss_its_bound_by_rounding() {
    // At A = 0.8 B is 0.2, which misses its lower bound by `miss`.
    let feasible = |miss: f64| {
        let low = 0.2 + miss;
        let s = Schema::new(vec![part("A", [0.0, 0.8]), part("B", [low, 1.0])]).unwrap();
        let rows = [0.0, 0.2, 0.4, 0.6].map(|a| vec![a, 1.0 - a]).to_vec();
        let y = [1.0, 2.0, 1.5, 2.5].map(|v| vec![v]).to_vec();
        let o = DesignSpaceOptions {
            plot_factors: Some(vec![FactorRef::Name("A".into())]),
            ..small(5)
        };
        design_space(&[fitted(s, rows, y, None)], &[OPEN], o).map(|ds| ds.feasible)
    };
    assert_eq!(feasible(5e-13).unwrap(), [true; 5]);
    // The grid allows 1e-10, the coding of its points only 1e-12: as
    // PATworks, an error between the two.
    assert_eq!(id(feasible(8e-11)), "patworks:doe:FactorBounds");
    assert_eq!(feasible(1.2e-10).unwrap(), [true, true, true, true, false]);
}

#[test]
fn the_spread_warning_counts_the_degrees_the_joint_draw_loses() {
    // DFE 3, straight line through five points: q responses leave 4 - q.
    let y = [
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [2.0, 0.0, 1.0],
        [0.0, 3.0, 1.0],
    ];
    for (q, what) in [
        (1, None),
        (2, Some("2 degrees of freedom, whose SD")),
        (3, Some("1 degrees of freedom, whose mean and SD")),
    ] {
        let model = fitted(
            Schema::new(vec![numeric("x", [-2.0, 2.0])]).unwrap(),
            (-2..=2).map(|v| vec![f64::from(v)]).collect(),
            y.map(|r| r[..q].to_vec()).to_vec(),
            None,
        );
        assert_eq!(model.surface.dfe, 3);
        let ds = design_space(&[model], &vec![OPEN; q], small(5)).unwrap();
        // One warning at most: the responses are drawn together.
        assert_eq!(ds.warnings.len(), usize::from(what.is_some()), "{q}");
        if let Some(what) = what {
            assert_eq!(ds.warnings[0].0, "patworks:doe:UndefinedSpread");
            assert!(ds.warnings[0].1.contains(what), "{}", ds.warnings[0].1);
        }
    }
}

#[test]
fn an_unplotted_category_is_its_first_label_and_terms_are_the_fits() {
    // y = 3 + x^2 for P and 10 more for Q, x coded; noise of 0.001.
    let s = Schema::new(vec![
        labels("c", &["P", "Q"]),
        numeric("x", [0.0, 10.0]),
        numeric("z", [2.0, 4.0]),
    ])
    .unwrap();
    let (mut rows, mut y) = (Vec::new(), Vec::new());
    for label in [1.0, 2.0] {
        for x in [-1.0, 0.0, 1.0] {
            for z in [-1.0, 1.0] {
                rows.push(vec![label, 5.0 + 5.0 * x, 3.0 + z]);
                y.push(vec![3.0 + x * x + 10.0 * (label - 1.0) + 0.001 * z]);
            }
        }
    }
    // Intercept, Q, x^2.
    let terms = vec![vec![0., 0., 0.], vec![1., 0., 0.], vec![0., 2., 0.]];
    // With x four columns, as "linear" has: a mix-up is wrong, not an error.
    let four = [terms.clone(), vec![vec![0., 1., 0.]]].concat();
    for terms in [terms, four] {
        let model = fitted(s.clone(), rows.clone(), y.clone(), Some(terms));
        let ds = design_space(&[model], &[[2.9, 4.1]], small(5)).unwrap();
        assert_eq!(ds.plot_factors, [1, 2]);
        assert!(ds.grid.column(0).iter().all(|c| *c == 1.0));
        for i in 0..ds.grid.rows {
            let x = ds.grid.get(i, 1) / 5.0 - 1.0;
            let mean = ds.mean_predictions.get(i, 0);
            assert!((mean - 3.0 - x * x).abs() < 0.002, "{x}: {mean}");
        }
        assert_eq!(ds.joint_probability, [1.0; 25]);
        assert_eq!(ds.best, 0); // the first of 25 equal points
    }
}

#[test]
fn nearly_equal_responses_are_drawn_independently_below_the_limit() {
    // Residuals e and e + d g with e, g orthonormal: correlation
    // r = 1 / sqrt(1 + d^2), reciprocal condition (1 - r) / (1 + r), d^2 / 4
    // to first order. The limit is 1e-12.
    let e = [1.0, -1.0, -1.0, 1.0].map(|v| v / 2.0);
    let x = [-3.0, -1.0, 1.0, 3.0];
    let g = [-1.0, 3.0, -3.0, 1.0].map(|v| v / 20f64.sqrt());
    for (rcond, warned) in [(1.1e-12, false), (0.9e-12, true)] {
        let d = 2.0 * f64::sqrt(rcond);
        let model = fitted(
            Schema::new(vec![numeric("x", [-3.0, 3.0])]).unwrap(),
            x.iter().map(|v| vec![*v]).collect(),
            (0..4).map(|i| vec![e[i], e[i] + d * g[i]]).collect(),
            None,
        );
        assert_eq!(model.surface.dfe, 2);
        let ds = design_space(&[model], &[OPEN; 2], small(5)).unwrap();
        let ids: Vec<&str> = ds.warnings.iter().map(|w| w.0).collect();
        assert_eq!(
            ids.contains(&"patworks:doe:IndependentResponses"),
            warned,
            "{rcond:e}"
        );
    }
}

#[test]
fn seeds_0_and_5489_are_one_stream() {
    // Documented at both `seed` options.
    let c = &load("doe_patworks.json")["designSpace"]
        ["designSpaceMCAndPlotCaptureJointMultiCQACompliance"];
    let (model, limits) = (surface(c), specs(&c["specs"]));
    let space = |seed| {
        let o = DesignSpaceOptions { seed, ..small(5) };
        design_space(std::slice::from_ref(&model), &limits, o).unwrap()
    };
    assert_eq!(space(0), space(5489));
    assert_ne!(space(0), space(1));
    let order = |seed| {
        let o = DesignOptions {
            seed,
            randomize: true,
            ..family(Family::FullFactorial)
        };
        design(unit(3), o, None).unwrap().run_order
    };
    assert_eq!(order(0), order(5489));
    assert_ne!(order(0), order(1));
}

#[test]
fn design_space_steps_and_refusals() {
    let c = &load("doe_patworks.json")["designSpace"]
        ["designSpaceMCAndPlotCaptureJointMultiCQACompliance"];
    let model = surface(c);
    let limits = specs(&c["specs"]);
    let o = DesignSpaceOptions {
        grid_size: 5,
        num_simulations: 150,
        ..DesignSpaceOptions::default()
    };
    let whole = design_space(&[model.clone()], &limits, o.clone()).unwrap();
    let mut run = DesignSpaceRun::new(&[model.clone()], &limits, o.clone()).unwrap();
    let mut steps = 1;
    while !run.step(1) {
        steps += 1;
    }
    assert!(steps == 150 && run.progress() == 1.0);
    assert_eq!(run.finish(), whole);

    let models = [model.clone()];
    let refused =
        |models: &[SurfaceModel], limits: &[[f64; 2]], edit: &dyn Fn(&mut DesignSpaceOptions)| {
            let mut o = o.clone();
            edit(&mut o);
            id(design_space(models, limits, o))
        };
    let same = |_: &mut DesignSpaceOptions| {};
    assert_eq!(refused(&[], &limits, &same), "patworks:doe:InvalidModels");
    for bad in [[2.0, 1.0], [1.0, 1.0], [f64::NAN, 1.0]] {
        assert_eq!(
            refused(&models, &[bad, limits[1]], &same),
            "patworks:doe:InvalidSpecs"
        );
    }
    assert_eq!(
        refused(&models, &limits[..1], &same),
        "patworks:doe:SpecCountMismatch"
    );
    let mut other = model.clone();
    other.schema.factors[0].name = "T".into();
    let four = [limits.clone(), limits.clone()].concat();
    assert_eq!(
        refused(&[model.clone(), other], &four, &same),
        "patworks:doe:SchemaMismatch"
    );
    let mut saturated = model.clone();
    saturated.surface.dfe = 0;
    assert_eq!(
        refused(&[saturated], &limits, &same),
        "patworks:doe:InsufficientDFE"
    );
    assert_eq!(
        refused(&models, &limits, &|o| o.response_names =
            Some(vec!["one".into()])),
        "patworks:doe:ResponseNames"
    );
    let index = |v: &[f64]| Some(v.iter().map(|v| FactorRef::Index(*v)).collect::<Vec<_>>());
    for bad in [&[3.0][..], &[1.0, 1.0], &[0.0], &[1.5]] {
        assert_eq!(
            refused(&models, &limits, &|o| o.plot_factors = index(bad)),
            "patworks:doe:InvalidPlotFactors"
        );
    }
    // A name given twice, even with one value.
    assert_eq!(
        refused(&models, &limits, &|o| {
            o.plot_factors = index(&[1.0]);
            o.fixed_values = vec![("Speed".into(), Setting::Number(200.0)); 2];
        }),
        "patworks:doe:FixedValues"
    );
    // A misspelled name, a plotted factor, a label for a number.
    for (name, setting) in [
        ("Sped", Setting::Number(200.0)),
        ("Temperature", Setting::Number(60.0)),
        ("Speed", Setting::Label("fast".into())),
    ] {
        let fixed = vec![(name.to_string(), setting)];
        assert_eq!(
            refused(&models, &limits, &|o| {
                o.plot_factors = index(&[1.0]);
                o.fixed_values = fixed.clone();
            }),
            "patworks:doe:FixedValues"
        );
    }
    assert_eq!(
        refused(&models, &limits, &|o| {
            o.plot_factors = index(&[1.0]);
            o.fixed_values = vec![("Speed".into(), Setting::Number(301.0))];
        }),
        "patworks:doe:FactorBounds"
    );
    assert_eq!(
        refused(&models, &limits, &|o| {
            o.grid_size = 251;
            o.num_simulations = 50000;
        }),
        "patworks:doe:TooLarge"
    );
    // A mixture part fixed where the others cannot make up the rest.
    let m = &load("doe_patworks.json")["designSpace"]["designSpaceClosesUnvariedMixtureFactors"];
    let mixture = surface(m);
    assert_eq!(
        refused(&[mixture], &[[1.0, 4.0]], &|o| {
            o.plot_factors = index(&[4.0]);
            o.fixed_values = vec![("A".into(), Setting::Number(0.2))];
        }),
        "patworks:doe:InfeasibleMixture"
    );
}
