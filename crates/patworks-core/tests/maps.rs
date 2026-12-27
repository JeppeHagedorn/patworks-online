//! t-SNE, UMAP and trustworthiness against
//!
//! - what PATworks' own tests state (`maps_patworks.json`,
//!   tools/extract_maps_fixtures.py), with their tolerances;
//! - independent calculations (`maps_reference.json`,
//!   tools/make_maps_reference.py says by which methods). The limits are said
//!   at each comparison, with what was observed;
//! - what must hold whatever the numbers are.
//!
//! How well the maps keep neighbours beside those of scikit-learn and
//! umap-learn is compared in tools/check_maps.mjs, on the WebAssembly build.

mod common;

use common::{flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::augment::RandomState;
use patworks_core::embedding::{squared_distance, trustworthiness};
use patworks_core::pca::Pca;
use patworks_core::tsne::{Tsne, TsneOptions};
use patworks_core::umap::{curve, descend, membership, row_seed, Umap, UmapOptions};
use patworks_core::{snv, Mat};
use serde_json::Value;

fn close(what: &str, observed: f64, limit: f64) {
    println!("{what:<70} {observed:.1e}  (limit {limit:.0e})");
    assert!(observed <= limit, "{what}: {observed:e} > {limit:e}");
}

fn whole(v: &Value) -> usize {
    v.as_u64().unwrap() as usize
}

fn wholes(v: &Value) -> Vec<usize> {
    v.as_array().unwrap().iter().map(whole).collect()
}

fn tsne_options(o: &Value) -> TsneOptions {
    let mut out = TsneOptions::default();
    for (name, v) in o.as_object().unwrap() {
        match name.as_str() {
            "numComponents" => out.num_components = whole(v),
            "perplexity" => out.perplexity = v.as_f64().unwrap(),
            "maxIterations" => out.max_iterations = whole(v),
            "exaggerationIterations" => out.exaggeration_iterations = whole(v),
            "learningRate" => out.learning_rate = v.as_f64().unwrap(),
            "maxMemoryMB" => out.max_memory_mb = v.as_f64().unwrap(),
            _ => panic!("option {name}"),
        }
    }
    out
}

fn umap_options(o: &Value) -> UmapOptions {
    let mut out = UmapOptions::default();
    for (name, v) in o.as_object().unwrap() {
        match name.as_str() {
            "numNeighbors" => out.num_neighbors = whole(v),
            "maxIterations" => out.max_iterations = whole(v),
            "transformEpochs" => out.transform_epochs = whole(v),
            "maxMemoryMB" => out.max_memory_mb = v.as_f64().unwrap(),
            "standardize" => out.standardize = v.as_bool().unwrap(),
            "seed" => out.seed = whole(v) as u32,
            _ => panic!("option {name}"),
        }
    }
    out
}

fn shifted(x: &Mat, by: f64) -> Mat {
    Mat::new(x.rows, x.cols, x.data.iter().map(|v| v + by).collect()).unwrap()
}

/// `neighborAgreement()` of PATworks' test: the share of the k nearest rows of
/// X that are among the k nearest of Y.
fn agreement(x: &Mat, y: &Mat, k: usize) -> f64 {
    let near = |z: &Mat, i: usize| {
        let mut others: Vec<usize> = (0..z.rows).filter(|j| *j != i).collect();
        others.sort_by(|a, b| {
            squared_distance(z.row(i), z.row(*a)).total_cmp(&squared_distance(z.row(i), z.row(*b)))
        });
        others.truncate(k);
        others
    };
    let kept: usize = (0..x.rows)
        .map(|i| {
            let own = near(y, i);
            near(x, i).iter().filter(|j| own.contains(j)).count()
        })
        .sum();
    kept as f64 / (k * x.rows) as f64
}

/// The rows in the order in which the test spreads them: every seventh.
fn spread_out(y: &Mat) -> Mat {
    let order: Vec<usize> = (0..y.rows).map(|i| i * 7 % y.rows).collect();
    y.select_rows(&order)
}

/// `independentObjective()` of PATworks' test.
fn literal_objective(p: &Mat, y: &Mat) -> (f64, Vec<f64>) {
    let n = y.rows;
    let mut student = Mat::zeros(n, n);
    for i in 0..n {
        for j in (0..n).filter(|j| *j != i) {
            student.data[i * n + j] = 1.0 / (1.0 + squared_distance(y.row(i), y.row(j)));
        }
    }
    let total: f64 = student.data.iter().sum();
    let mut cost = 0.0;
    let mut gradient = vec![0.0; n * y.cols];
    for i in 0..n {
        for j in 0..n {
            let (p, q) = (p.get(i, j), student.get(i, j) / total);
            if p > 0.0 {
                cost += p * (p / q).ln();
            }
            for c in 0..y.cols {
                gradient[i * y.cols + c] +=
                    4.0 * (p - q) * student.get(i, j) * (y.get(i, c) - y.get(j, c));
            }
        }
    }
    (cost, gradient)
}

// ------------------------------------------------------------------ t-SNE

#[test]
fn tsne_by_patworks_tests() {
    let f = load("maps_patworks.json");
    let x = matrix(&f["embeddingData"]);
    let t = &f["tsne"];

    let c = &t["affinities"];
    let fitted = Tsne::fit(&x, &tsne_options(&c["options"])).unwrap();
    let p = fitted.probabilities();
    let limits = &c["limits"];
    let mirrored = common::transpose(&p);
    close(
        "P is symmetric",
        max_abs_diff(&p.data, &mirrored.data),
        limits["symmetric"].as_f64().unwrap(),
    );
    close(
        "P sums to 1",
        (p.data.iter().sum::<f64>() - 1.0).abs(),
        limits["sum"].as_f64().unwrap(),
    );
    assert!((0..x.rows).all(|i| p.get(i, i) == 0.0));
    let target = 5f64.ln();
    let off = fitted
        .conditional_entropy
        .iter()
        .map(|h| (h - target).abs());
    close(
        "the entropies are log(perplexity)",
        off.fold(0.0, f64::max),
        limits["entropy"].as_f64().unwrap(),
    );
    assert!(fitted.entropy_converged.iter().all(|c| *c));

    let c = &t["gradient"];
    let fitted = Tsne::fit(&matrix(&c["rows"]), &tsne_options(&c["options"])).unwrap();
    let y = matrix(&c["Y"]);
    let (cost, gradient) = fitted.objective(&y).unwrap();
    assert!(cost.is_finite());
    let h = c["step"].as_f64().unwrap();
    let differences: Vec<f64> = (0..y.data.len())
        .map(|i| {
            let moved = |by: f64| {
                let mut z = y.clone();
                z.data[i] += by;
                fitted.objective(&z).unwrap().0
            };
            (moved(h) - moved(-h)) / (2.0 * h)
        })
        .collect();
    close(
        "the gradient by finite differences",
        max_abs_diff(&gradient.data, &differences),
        c["limit"].as_f64().unwrap(),
    );

    let c = &t["neighborhoods"];
    let fitted = Tsne::fit(&x, &tsne_options(&c["options"])).unwrap();
    let k = whole(&c["neighbors"]);
    let (own, other) = (
        agreement(&x, &fitted.embedding, k),
        agreement(&x, &spread_out(&fitted.embedding), k),
    );
    println!("neighbours kept: {own:.2}, of a map in disorder {other:.2}");
    assert!(own > other + c["above"].as_f64().unwrap());
    assert!(fitted.kl_divergence < fitted.initial_kl_divergence);
    assert!(fitted.embedding.is_finite());

    let c = &t["memory"];
    let refused = Tsne::fit(&x, &tsne_options(&c["options"])).unwrap_err();
    assert_eq!(refused.id, c["error"].as_str().unwrap());

    let c = &t["duplicates"];
    let fitted = Tsne::fit(&matrix(&c["rows"]), &tsne_options(&c["options"])).unwrap();
    assert!(fitted.embedding.is_finite());
    assert!(!fitted.entropy_converged.iter().all(|c| *c));

    let c = &t["wide"];
    let fitted = Tsne::fit(&matrix(&c["rows"]), &tsne_options(&c["options"])).unwrap();
    let limit = c["limit"].as_f64().unwrap();
    let y = matrix(&c["Y"]);
    let (cost, gradient) = fitted.objective(&y).unwrap();
    let (expected, slope) = literal_objective(&fitted.probabilities(), &y);
    close(
        "wide groups: KL, term by term",
        (cost - expected).abs(),
        limit,
    );
    close(
        "wide groups: its gradient, term by term",
        max_abs_diff(&gradient.data, &slope),
        limit,
    );
    let by = flat(&c["shift"]);
    let mut away = y.clone();
    for (i, v) in away.data.iter_mut().enumerate() {
        *v += by[i % 2];
    }
    let (moved, moved_slope) = fitted.objective(&away).unwrap();
    close("... the same elsewhere", (moved - cost).abs(), limit);
    close(
        "... and its gradient",
        max_abs_diff(&moved_slope.data, &gradient.data),
        limit,
    );
    let e = &c["entropy"];
    close(
        "wide groups: entropies, log 2 where two are equally near",
        max_abs_diff(&fitted.conditional_entropy, &flat(&e["values"])),
        e["limit"].as_f64().unwrap(),
    );
    let converged: Vec<bool> = e["converged"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_bool().unwrap())
        .collect();
    assert_eq!(fitted.entropy_converged, converged);

    let c = &t["oneColumn"];
    let fitted = Tsne::fit(&matrix(&c["rows"]), &tsne_options(&c["options"])).unwrap();
    assert_eq!((fitted.embedding.rows, fitted.embedding.cols), (12, 1));
}

/// Rows of a data set of the reference.
fn data_set(reference: &Value, name: &str) -> Mat {
    if name != "beer" {
        return matrix(&reference["data"][name]);
    }
    let beer = load_beer();
    let [a, b] = ["calibration", "test"].map(|part| matrix(&beer[part]["X"]));
    let all = Mat::new(a.rows + b.rows, a.cols, [a.data, b.data].concat()).unwrap();
    snv(&all).unwrap()
}

#[test]
fn tsne_by_another_calculation() {
    let f = load("maps_reference.json");
    for name in ["clusters", "beer"] {
        let c = &f["tsne"][name];
        let x = data_set(&f, name);
        let options = TsneOptions {
            perplexity: c["perplexity"].as_f64().unwrap(),
            max_iterations: 300,
            exaggeration_iterations: whole(&c["exaggerationIterations"]),
            learning_rate: c["learningRate"].as_f64().unwrap(),
            ..TsneOptions::default()
        };
        let fitted = Tsne::fit(&x, &options).unwrap();
        let widths = flat(&c["widths"]);
        let off = fitted
            .bandwidths
            .iter()
            .zip(&widths)
            .map(|(a, b)| (a / b - 1.0).abs());
        // The port stops at an entropy within 1e-7.
        close(&format!("{name}: widths"), off.fold(0.0, f64::max), 1e-6);
        let every = whole(&c["every"]);
        let p = fitted.probabilities();
        let some: Vec<f64> = (0..x.rows)
            .step_by(every)
            .flat_map(|i| (0..x.rows).step_by(every).map(move |j| (i, j)))
            .map(|(i, j)| p.get(i, j))
            .collect();
        let expected = flat(&c["P"]);
        let largest = expected.iter().fold(0.0f64, |m, v| m.max(*v));
        close(
            &format!("{name}: probabilities, of the largest"),
            max_abs_diff(&some, &expected) / largest,
            1e-6,
        );
        let (kl, slope) = fitted.objective(&matrix(&c["Y"])).unwrap();
        let expected = flat(&c["gradient"]);
        let largest = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        close(
            &format!("{name}: KL as scikit-learn's"),
            (kl / c["kl"].as_f64().unwrap() - 1.0).abs(),
            1e-6,
        );
        close(
            &format!("{name}: ... and its gradient, of the largest"),
            max_abs_diff(&slope.data, &expected) / largest,
            1e-6,
        );
        let history = flat(&c["history"]);
        let off = fitted
            .cost_history
            .iter()
            .zip(&history)
            .map(|(a, b)| (a - b).abs());
        close(
            &format!("{name}: KL after each of 300 steps"),
            off.fold(0.0, f64::max),
            1e-6,
        );
        // The last step is the best, so the map is where it led.
        let moved = matrix(&c["moved"]);
        let wide = moved.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        close(
            &format!("{name}: the coordinates after them, of the largest"),
            max_abs_diff(&fitted.embedding.data, &moved.data) / wide,
            1e-6,
        );
    }
}

#[test]
fn tsne_whatever_the_numbers() {
    let f = load("maps_patworks.json");
    let x = matrix(&f["embeddingData"]);
    let options = TsneOptions {
        perplexity: 8.0,
        max_iterations: 300,
        exaggeration_iterations: 100,
        learning_rate: 50.0,
        ..TsneOptions::default()
    };
    let fitted = Tsne::fit(&x, &options).unwrap();
    // The map that is kept is the best one after the exaggeration.
    let best = fitted.cost_history[100..]
        .iter()
        .fold(f64::INFINITY, |m, v| m.min(*v));
    assert_eq!(fitted.kl_divergence, best);
    let (kl, _) = fitted.objective(&fitted.embedding).unwrap();
    close("the KL of the map", (kl - best).abs(), 1e-13);
    assert_eq!(fitted.cost_history.len(), 300);
    assert_eq!(fitted.termination_reason, "maximum-iterations");

    // In portions it is the same map.
    let mut run = Tsne::new(&x, &options).unwrap();
    let mut stages = Vec::new();
    while !run.step(1.0).unwrap() {
        let now = run.progress();
        assert!(now.done <= now.total);
        if stages.last() != Some(&now.stage) {
            stages.push(now.stage);
        }
    }
    assert_eq!(stages, ["distances", "neighbours", "map"]);
    assert_eq!(run.embedding.data, fitted.embedding.data);

    // The PCA start takes no random number; the random one does.
    let seeded = |seed: u32, random_start: bool| {
        let o = TsneOptions {
            seed,
            random_start,
            ..options.clone()
        };
        Tsne::fit(&x, &o).unwrap().embedding.data
    };
    assert_eq!(seeded(1, false), seeded(2, false));
    assert_eq!(seeded(1, true), seeded(1, true));
    assert_ne!(seeded(1, true), seeded(2, true));

    // A gradient that small ends it: at once after the exaggeration.
    let lax = TsneOptions {
        min_gradient_norm: 1e9,
        ..options.clone()
    };
    let short = Tsne::fit(&x, &lax).unwrap();
    assert_eq!(short.termination_reason, "gradient-tolerance");
    assert_eq!(short.cost_history.len(), 101);

    // One step: without exaggeration, so that there is a map to keep.
    let one = TsneOptions {
        max_iterations: 1,
        ..options.clone()
    };
    let one = Tsne::fit(&x, &one).unwrap();
    assert!(one.kl_divergence.is_finite() && one.embedding.is_finite());

    // Equal rows: no width, no principal component, and still a map.
    let same = Mat::new(8, 3, vec![2.5; 24]).unwrap();
    let flat_map = Tsne::fit(
        &same,
        &TsneOptions {
            perplexity: 3.0,
            ..options.clone()
        },
    )
    .unwrap();
    assert!(flat_map.embedding.is_finite());

    let refusal = |x: &Mat, o: TsneOptions| Tsne::fit(x, &o).unwrap_err().id;
    let few = x.select_rows(&[0, 1, 2]);
    assert_eq!(
        refusal(&few, options.clone()),
        "patworks:decomposition:TooFewSamples"
    );
    assert_eq!(
        refusal(
            &x,
            TsneOptions {
                perplexity: 36.0,
                ..options.clone()
            }
        ),
        "patworks:decomposition:InvalidPerplexity"
    );
    assert_eq!(
        fitted.objective(&few).unwrap_err().id,
        "patworks:decomposition:EmbeddingSize"
    );
    let huge = Mat::new(4, 1, vec![-1e200, 1e200, 0.0, 1.0]).unwrap();
    let small = TsneOptions {
        perplexity: 2.0,
        ..options
    };
    assert_eq!(
        refusal(&huge, small),
        "patworks:decomposition:EmbeddingScale"
    );
}

// ------------------------------------------------------------------ UMAP

#[test]
fn umap_by_patworks_tests() {
    let f = load("maps_patworks.json");
    let x = matrix(&f["embeddingData"]);
    let u = &f["umap"];

    let fitted = Umap::fit(&x, &umap_options(&u["graph"]["options"])).unwrap();
    let (rows, columns) = (fitted.graph.rows(), &fitted.graph.column);
    let mut full = Mat::zeros(x.rows, x.rows);
    for ((i, j), w) in rows.iter().zip(columns).zip(&fitted.graph.weight) {
        assert!(i != j && *w > 0.0 && *w <= 1.0 + f64::EPSILON);
        full.data[i * x.rows + j] = *w;
    }
    close(
        "the graph is symmetric",
        max_abs_diff(&full.data, &common::transpose(&full).data),
        1e-14,
    );
    assert!(fitted.sigma.iter().all(|s| *s > 0.0));

    let c = &u["neighborhoods"];
    let fitted = Umap::fit(&x, &umap_options(&c["options"])).unwrap();
    let k = whole(&c["neighbors"]);
    let (own, other) = (
        agreement(&x, &fitted.embedding, k),
        agreement(&x, &spread_out(&fitted.embedding), k),
    );
    println!("neighbours kept: {own:.2}, of a map in disorder {other:.2}");
    assert!(own > other + c["above"].as_f64().unwrap());
    let new = shifted(
        &x.select_rows(&wholes(&c["newRows"])),
        c["shift"].as_f64().unwrap(),
    );
    let placed = fitted.transform(&new).unwrap();
    assert!(placed.rows == 3 && placed.cols == 2 && placed.is_finite());
    assert_eq!(fitted.transform(&x).unwrap().data, fitted.embedding.data);
    assert_eq!(fitted.transform(&new).unwrap().data, placed.data);
    let alone = fitted.transform(&new.select_rows(&[1])).unwrap();
    assert_eq!(alone.data, placed.row(1));

    let c = &u["duplicates"];
    let groups = matrix(&f["tsne"]["duplicates"]["rows"]);
    let fitted = Umap::fit(&groups, &umap_options(&c["options"])).unwrap();
    assert!(fitted.embedding.is_finite());

    let o = umap_options(&u["repeated"]["options"]);
    let once = Umap::fit(&x, &o).unwrap().embedding.data;
    assert_eq!(once, Umap::fit(&x, &o).unwrap().embedding.data);

    let c = &u["wide"];
    let fitted = Umap::fit(
        &matrix(&f["tsne"]["wide"]["rows"]),
        &umap_options(&c["options"]),
    )
    .unwrap();
    close(
        "small distances in groups far apart",
        max_abs_diff(&fitted.neighbor_distances, &flat(&c["distances"])),
        c["limit"].as_f64().unwrap(),
    );

    let c = &u["memory"];
    let refused = Umap::fit(&x, &umap_options(&c["options"])).err().unwrap();
    assert_eq!(refused.id, c["error"].as_str().unwrap());
    let c = &u["width"];
    let fitted = Umap::fit(&x, &umap_options(&c["options"])).unwrap();
    let refused = fitted.transform(&Mat::zeros(2, 3)).unwrap_err();
    assert_eq!(refused.id, c["error"].as_str().unwrap());
}

#[test]
fn umap_by_another_calculation() {
    let f = load("maps_reference.json");
    for c in f["curves"].as_array().unwrap() {
        let [m, s, a, b] = ["minDist", "spread", "a", "b"].map(|k| c[k].as_f64().unwrap());
        let (own_a, own_b) = curve(m, s).unwrap();
        // fminsearch stops when the sum of squares changes by less than 1e-10.
        close(
            &format!("the curve for {m} and {s}: a {a:.4}, b {b:.4}"),
            (own_a / a - 1.0).abs().max((own_b / b - 1.0).abs()),
            1e-5,
        );
    }

    let c = &f["umap"];
    let all = data_set(&f, "clusters");
    let some: Vec<usize> = (0..all.rows).step_by(whole(&c["every"])).collect();
    let x = all.select_rows(&some);
    let k = whole(&c["numNeighbors"]);
    let options = UmapOptions {
        num_neighbors: k,
        max_iterations: 5,
        ..UmapOptions::default()
    };
    let fitted = Umap::fit(&x, &options).unwrap();
    let near: Vec<usize> = c["neighbors"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(wholes)
        .collect();
    assert_eq!(fitted.neighbor_indices, near);
    let off = fitted.sigma.iter().zip(flat(&c["widths"]));
    let off = off.map(|(a, b)| (a / b - 1.0).abs()).fold(0.0, f64::max);
    // The port stops at a sum of weights within 1e-6.
    close("widths of the neighbourhoods", off, 1e-5);
    let g = &c["graph"];
    let [head, tail] = ["head", "tail"].map(|k| wholes(&g[k]));
    let weight = flat(&g["weight"]);
    // Column by column, as the port goes through them.
    assert_eq!(fitted.graph.column, head);
    assert_eq!(fitted.graph.rows(), tail);
    close(
        "weights of the graph",
        max_abs_diff(&fitted.graph.weight, &weight),
        1e-5,
    );

    // The descent on the reference's weights: the numbers of one stream.
    let seed = whole(&c["seed"]) as u32;
    let mut stream = RandomState::new(seed);
    let start = matrix(&c["start"]);
    let mut y = Mat::zeros(x.rows, 2);
    for j in 0..2 {
        for i in 0..x.rows {
            y.data[2 * i + j] = 10.0 * stream.standard_normal();
        }
    }
    close(
        "the random start",
        max_abs_diff(&y.data, &start.data),
        1e-13,
    );
    let ab = (c["a"].as_f64().unwrap(), c["b"].as_f64().unwrap());
    let pairs = (&head[..], &tail[..], &weight[..]);
    descend(
        &mut y,
        None,
        pairs,
        ab,
        whole(&c["epochs"]),
        1.0,
        5,
        &mut stream,
    );
    let map = matrix(&c["map"]);
    close(
        "the map after 12 epochs, number for number",
        max_abs_diff(&y.data, &map.data),
        1e-8,
    );
    let new = matrix(&c["new"]);
    let (mut worst, epochs) = (0.0f64, whole(&c["transformEpochs"]));
    for (row, p) in c["placed"].as_array().unwrap().iter().enumerate() {
        let own = whole(&p["seed"]) as u32;
        assert_eq!(row_seed(new.row(row), seed), own);
        let mut stream = RandomState::new(own);
        stream.standard_normal();
        stream.standard_normal();
        let mut y = Mat::new(1, 2, flat(&p["start"])).unwrap();
        let (near, weights) = (wholes(&p["neighbors"]), flat(&p["weights"]));
        let pairs = (&vec![0; near.len()][..], &near[..], &weights[..]);
        descend(&mut y, Some(&map), pairs, ab, epochs, 0.25, 5, &mut stream);
        worst = worst.max(max_abs_diff(&y.data, &flat(&p["place"])));
    }
    close("new rows after 10 epochs, number for number", worst, 1e-8);
}

#[test]
fn umap_whatever_the_numbers() {
    let f = load("maps_patworks.json");
    let x = matrix(&f["embeddingData"]);
    let options = UmapOptions {
        num_neighbors: 6,
        max_iterations: 40,
        transform_epochs: 20,
        ..UmapOptions::default()
    };
    let fitted = Umap::fit(&x, &options).unwrap();

    // In portions it is the same map.
    let mut run = Umap::new(&x, &options).unwrap();
    let mut stages = Vec::new();
    while !run.step(1.0).unwrap() {
        let now = run.progress();
        assert!(now.done <= now.total);
        if stages.last() != Some(&now.stage) {
            stages.push(now.stage);
        }
    }
    assert_eq!(stages, ["neighbours", "map"]);
    assert_eq!(run.embedding.data, fitted.embedding.data);

    // A training row among others is put where it is on the map; one that
    // occurs twice, in the middle.
    let twice = x.select_rows(&(0..x.rows).chain([4]).collect::<Vec<_>>());
    let double = Umap::fit(&twice, &options).unwrap();
    let placed = double.transform(&twice.select_rows(&[2, 4])).unwrap();
    assert_eq!(placed.row(0), double.embedding.row(2));
    for c in 0..2 {
        let (a, b) = (double.embedding.get(4, c), double.embedding.get(x.rows, c));
        assert!((placed.get(1, c) - (a + b) / 2.0).abs() < 1e-14);
    }

    // The weights of a neighbourhood add up to log2(k); the nearest has 1.
    let distances = [0.5, 0.7, 1.0, 1.5, 2.5];
    let (weights, rho, sigma, matched) = membership(&distances, 1.0);
    assert!(matched && rho == 0.5 && weights[0] == 1.0 && sigma > 0.0);
    close(
        "weights add up to log2(k)",
        (weights.iter().sum::<f64>() - 5f64.log2()).abs(),
        1e-6,
    );
    // Between two: half way from the first to the second.
    assert_eq!(membership(&distances, 1.5).1, 0.6);
    // The same distance five times cannot.
    assert!(!membership(&[2.0; 5], 1.0).3);

    let refusal = |x: &Mat, change: &dyn Fn(&mut UmapOptions)| {
        let mut o = options.clone();
        change(&mut o);
        Umap::fit(x, &o).err().unwrap().id
    };
    let few = x.select_rows(&[0, 1, 2]);
    let id = |name: &str| format!("patworks:decomposition:{name}");
    assert_eq!(refusal(&few, &|o| o.num_neighbors = 2), id("TooFewSamples"));
    assert_eq!(refusal(&x, &|o| o.num_neighbors = 36), id("TooFewSamples"));
    assert_eq!(refusal(&x, &|o| o.num_components = 35), id("TooFewSamples"));
    assert_eq!(
        refusal(&x, &|o| o.local_connectivity = 6.5),
        id("LocalConnectivity")
    );
    assert_eq!(refusal(&x, &|o| o.min_dist = 1.5), id("InvalidMinDist"));
    let far = Mat::new(1, 4, vec![1e200; 4]).unwrap();
    assert_eq!(fitted.transform(&far).unwrap_err().id, id("EmbeddingScale"));
}

// ------------------------------------------------------------------ trustworthiness

#[test]
fn trustworthiness_by_patworks_tests() {
    let f = load("maps_patworks.json");
    let t = &f["trustworthiness"];
    let c = &t["byHand"];
    let (x, map) = (matrix(&c["X"]), matrix(&c["map"]));
    let (value, continuity) = trustworthiness(&x, &map, &[1]).unwrap();
    close("four points by hand", (value[0] - 0.5).abs(), 1e-14);
    close("... continuity", (continuity[0] - 0.5).abs(), 1e-14);

    let c = &t["copy"];
    let x = matrix(&c["X"]);
    let rotation = matrix(&c["rotation"]);
    let mut turned = Mat::zeros(x.rows, x.cols);
    for i in 0..x.rows {
        for j in 0..x.cols {
            turned.data[i * x.cols + j] = (0..x.cols)
                .map(|k| 3.0 * x.get(i, k) * rotation.get(k, j))
                .sum();
        }
    }
    let ks = wholes(&c["numNeighbors"]);
    let (value, continuity) = trustworthiness(&x, &turned, &ks).unwrap();
    assert!(value
        .iter()
        .chain(&continuity)
        .all(|v| (v - 1.0).abs() < 1e-12));
    let r = &c["random"];
    let (value, _) = trustworthiness(&x, &matrix(&c["unrelated"]), &[5]).unwrap();
    close(
        "a map of something else",
        (value[0] - r["value"].as_f64().unwrap()).abs(),
        r["limit"].as_f64().unwrap(),
    );

    let c = &t["definition"];
    let (x, map) = (matrix(&c["X"]), matrix(&c["map"]));
    let (value, continuity) = trustworthiness(&x, &map, &wholes(&c["numNeighbors"])).unwrap();
    close(
        "the definition, term by term",
        max_abs_diff(&value, &flat(&c["value"])),
        1e-12,
    );
    close(
        "... continuity",
        max_abs_diff(&continuity, &flat(&c["continuity"])),
        1e-12,
    );

    let e = &t["errors"];
    let id = |x: &Mat, map: &Mat, k: usize| trustworthiness(x, map, &[k]).unwrap_err().id;
    assert_eq!(
        id(&x, &map.select_rows(&[0, 1, 2]), 5),
        e["rows"].as_str().unwrap()
    );
    assert_eq!(id(&x, &map, 20), e["neighbors"].as_str().unwrap());
}

#[test]
fn trustworthiness_by_scikit_learn() {
    let f = load("maps_reference.json");
    for name in ["clusters", "curve", "beer"] {
        let x = data_set(&f, name);
        let map = Pca::fit(&x, Some(2)).unwrap().x_scores;
        let (value, continuity) = trustworthiness(&x, &map, &[5, 10]).unwrap();
        let expected = &f["trust"][name];
        close(
            &format!("{name}: a PCA map, scikit-learn"),
            max_abs_diff(&value, &flat(&expected[0])),
            1e-12,
        );
        close(
            &format!("{name}: ... continuity"),
            max_abs_diff(&continuity, &flat(&expected[1])),
            1e-12,
        );
    }
}
