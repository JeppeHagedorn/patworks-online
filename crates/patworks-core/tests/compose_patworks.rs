//! ColumnTransformer, FeatureUnion and PCA as steps: PATworks' own cases.
//!
//! - `compose_patworks.json` (tools/extract_compose_fixtures.py; scikit-learn
//!   values): EcosystemCompanionTest, with its tolerances;
//! - the assertions of EcosystemCompanionTest, CoreRefactorParityTest
//!   (composites in a Pipeline) and NativeBootstrapTest (composites in the
//!   bootstrap) that apply here. Not ported: steps already fitted inside a
//!   branch (a chain holds none, except VIPSelector and SRSelector),
//!   `Metadata.Branches`, names given with the data, UMAP, saving to .mat.

mod common;

use common::{assert_close, chain, chain_with, flat, load, matrix, max_abs_diff};
use patworks_core::bootstrap::{
    run_latent_bootstrap_chain, BootstrapOptions, IntervalMethod, Kind, Quantity, Template,
};
use patworks_core::cv::CvModel;
use patworks_core::pca_model::{PcaModel, PcaOptions};
use patworks_core::pipeline::Preprocessing;
use patworks_core::supervised_pipeline::{
    cross_validate_chain, cross_validate_chain_grouped, FittedChain,
};
use patworks_core::Mat;

const COLUMNS: &str = r#"{"step":"ColumnTransformer","Remainder":"passthrough","Branches":[
    {"name":"center","steps":[{"step":"StandardScaler","WithStd":false}],"columns":[0,2,4]},
    {"name":"limits","steps":[{"step":"MinMaxScaler","FeatureRange":[-1,1]}],"columns":[1,3]}]}"#;

const AXIS: [f64; 6] = [100.0, 200.0, 300.0, 400.0, 500.0, 600.0];

fn data() -> (Mat, Mat) {
    let f = load("compose_patworks.json");
    (matrix(&f["X"]), matrix(&f["XTest"]))
}

fn difference(x: &Mat) -> Vec<f64> {
    (0..x.rows).map(|i| x.get(i, 0) - x.get(i, 1)).collect()
}

fn fit(steps: &str, x: &Mat, axis: Option<&[f64]>) -> FittedChain {
    chain(steps)
        .fit_transform(x, &difference(x), axis)
        .unwrap_or_else(|e| panic!("{steps}: {e:?}"))
        .0
}

fn error_of(steps: &str, x: &Mat) -> String {
    let id = match chain_with(steps, &[]) {
        Err(e) => e.id,
        Ok(c) => {
            c.fit_transform(x, &difference(x), None)
                .expect_err(steps)
                .id
        }
    };
    id.to_string()
}

#[test]
fn column_branches_match_sklearn_values_and_names() {
    let f = load("compose_patworks.json");
    let (x, test) = data();
    let fitted = fit(&format!("[{COLUMNS}]"), &x, Some(&AXIS));
    let worst = assert_close(
        "columns",
        &fitted.transform(&test).unwrap().data,
        &flat(&f["columns"]["transformed"]),
        f["columns"]["absTol"].as_f64().unwrap(),
        0.0,
    );
    println!("columns: {worst:e}");
    let names: Vec<&str> = f["columns"]["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_str().unwrap())
        .collect();
    assert_eq!(fitted.layout.feature_names(), names);
    let composite = fitted.composites()[0];
    let columns: Vec<_> = composite.branches.iter().map(|b| &b.columns[..]).collect();
    assert_eq!(columns, [&[0, 2, 4][..], &[1, 3], &[5]]);
    let widths: Vec<_> = composite.branches.iter().map(|b| b.width).collect();
    assert_eq!(widths, [3, 2, 1]);
    // branchesSliceAxesAndNamesInDeclaredOrder, also with a step behind.
    let axis = Some(vec![100.0, 300.0, 500.0, 200.0, 400.0, 600.0]);
    assert_eq!(fitted.layout.axis, axis);
    let behind = fit(
        &format!(r#"[{COLUMNS},{{"step":"StandardScaler","WithStd":false}}]"#),
        &x,
        Some(&AXIS),
    );
    assert_eq!(behind.layout.axis, axis);
    assert_eq!(behind.layout.feature_names(), names);
    assert_eq!(behind.layout.columns, None);
}

#[test]
fn feature_union_matches_sklearn_values_and_names() {
    let f = load("compose_patworks.json");
    let (x, test) = data();
    let fitted = fit(
        r#"[{"step":"FeatureUnion","Branches":[
            {"name":"standard","steps":[{"step":"StandardScaler"}]},
            {"name":"limits","steps":[{"step":"MinMaxScaler"}]}]}]"#,
        &x,
        None,
    );
    let worst = assert_close(
        "union",
        &fitted.transform(&test).unwrap().data,
        &flat(&f["union"]["transformed"]),
        f["union"]["absTol"].as_f64().unwrap(),
        0.0,
    );
    println!("union: {worst:e}");
    assert_eq!(
        serde_json::json!(fitted.layout.feature_names()),
        f["union"]["names"]
    );
    assert_eq!(fitted.output_columns(), 12);
}

#[test]
fn pca_step_matches_sklearn() {
    let f = load("compose_patworks.json");
    let (x, test) = data();
    let tol = |k: &str| f["pcaTol"][k].as_f64().unwrap();
    for case in f["pcaCases"].as_array().unwrap() {
        let steps = format!(
            r#"[{{"step":"PCA","NumComponents":3,"Solver":{},"Whiten":{}}}]"#,
            case["solver"], case["whiten"]
        );
        let fitted = fit(&steps, &x, Some(&AXIS));
        let scores = fitted.transform(&test).unwrap();
        let worst = assert_close(
            "scores",
            &scores.data,
            &flat(&case["transformed"]),
            tol("scores"),
            0.0,
        );
        let model = fitted.pca_items()[0];
        assert_close(
            "variance",
            &model.pca.explained_variance,
            &flat(&case["variance"]),
            tol("variance"),
            0.0,
        );
        assert_close(
            "reconstructed",
            &model.inverse_transform(&scores).unwrap().data,
            &flat(&case["reconstructed"]),
            tol("scores"),
            0.0,
        );
        println!("{steps}: {worst:e}");
        assert_eq!(fitted.layout.feature_names(), ["pca0", "pca1", "pca2"]);
        assert_eq!(fitted.layout.axis, None);
    }
    // varianceFractionMatchesSklearn
    let fitted = fit(r#"[{"step":"PCA","NumComponents":0.95}]"#, &x, None);
    assert_eq!(
        fitted.output_columns() as u64,
        f["fractionCount"].as_u64().unwrap()
    );
}

#[test]
fn pca_branch_removes_the_axis_and_keeps_origins() {
    let (x, test) = data();
    let fitted = fit(
        r#"[{"step":"ColumnTransformer","Branches":[
            {"name":"latent","steps":[{"step":"PCA","NumComponents":2}],"columns":[0,1,2]},
            {"name":"raw","steps":"passthrough","columns":[3,4,5]}]}]"#,
        &x,
        Some(&AXIS),
    );
    assert_eq!(fitted.layout.axis, None);
    assert_eq!(
        fitted.layout.feature_names(),
        [
            "latent__pca0",
            "latent__pca1",
            "raw__x3",
            "raw__x4",
            "raw__x5"
        ]
    );
    let origins = fitted.layout.feature_origins();
    assert_eq!(origins[1].branch.as_deref(), Some("latent"));
    assert_eq!((origins[1].column, origins[1].axis), (None, None));
    assert_eq!((origins[3].column, origins[3].axis), (Some(4), Some(500.0)));
    assert_eq!(fitted.transform(&test).unwrap().cols, 5);
}

#[test]
fn names_choose_columns_after_a_feature_step() {
    let (x, test) = data();
    let fitted = fit(
        r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":"passthrough"}]},
            {"step":"ColumnTransformer","Branches":[
              {"name":"chosen","steps":"passthrough","columns":["a__x5","a__x1"]}]}]"#,
        &x,
        None,
    );
    let out = fitted.transform(&test).unwrap();
    for i in 0..test.rows {
        assert_eq!(out.row(i), [test.get(i, 5), test.get(i, 1)]);
    }
    assert_eq!(
        fitted.layout.feature_names(),
        ["chosen__a__x5", "chosen__a__x1"]
    );
}

/// compositesRefitOnEachTrainingFold: a centring branch learns the means of
/// the training rows.
#[test]
fn composites_refit_on_each_training_fold() {
    let (x, _) = data();
    let y = difference(&x);
    let folds: Vec<usize> = (0..x.rows).map(|i| i % 3).collect();
    let c = chain(&format!("[{COLUMNS}]"));
    let r =
        cross_validate_chain(&x, &y, None, &c, &folds, &CvModel::Pls { scale: false }, 2).unwrap();
    assert!(r.out_of_fold_predictions.is_finite());
    let train: Vec<usize> = (0..x.rows).filter(|i| folds[*i] != 0).collect();
    let y_train: Vec<f64> = train.iter().map(|&i| y[i]).collect();
    let (fitted, _) = c
        .fit_transform(&x.select_rows(&train), &y_train, None)
        .unwrap();
    // The branch maps the zero row to minus its means.
    let zero = fitted.transform(&Mat::zeros(1, 6)).unwrap();
    for (k, j) in [0, 2, 4].into_iter().enumerate() {
        let mean = train.iter().map(|&i| x.get(i, j)).sum::<f64>() / train.len() as f64;
        assert!((zero.get(0, k) + mean).abs() <= 2e-14);
    }
}

#[test]
fn a_fitted_branch_is_refused_by_cross_validation() {
    let (x, _) = data();
    let y = difference(&x);
    let c = chain(
        r#"[{"step":"FeatureUnion","Branches":[
            {"name":"chosen","steps":[{"step":"VIPSelector","FeatureScores":[1,2,0,0,1,2]}]},
            {"name":"raw","steps":"passthrough"}]}]"#,
    );
    let folds: Vec<usize> = (0..x.rows).map(|i| i % 3).collect();
    let e = cross_validate_chain(&x, &y, None, &c, &folds, &CvModel::Pls { scale: false }, 1)
        .unwrap_err();
    assert_eq!(e.id, "patworks:modelSelection:FittedTemplate");
}

#[test]
fn invalid_options_columns_and_empty_output_fail() {
    let (x, _) = data();
    let columns = |c: &str| {
        format!(
            r#"[{{"step":"ColumnTransformer","Branches":[{{"name":"a","steps":"passthrough","columns":{c}}}]}}]"#
        )
    };
    for (steps, id) in [
        (r#"[{"step":"ColumnTransformer","Branches":[{"name":"a","steps":"passthrough"}]}]"#.to_string(), "patworks:compose:InvalidBranches"),
        (r#"[{"step":"ColumnTransformer","Branches":[]}]"#.into(), "patworks:compose:InvalidBranches"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":"passthrough"},{"name":"a","steps":"passthrough"}]}]"#.into(), "patworks:compose:InvalidName"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"remainder","steps":"passthrough"}]}]"#.into(), "patworks:compose:InvalidName"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"end","steps":"passthrough"}]}]"#.into(), "patworks:compose:InvalidName"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"1st","steps":"passthrough"}]}]"#.into(), "patworks:compose:InvalidName"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":"other"}]}]"#.into(), "patworks:compose:InvalidTransformer"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":[]}]}]"#.into(), "patworks:compose:InvalidTransformer"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":[{"step":"PLS"}]}]}]"#.into(), "patworks:compose:InvalidTransformer"),
        (r#"[{"step":"ColumnTransformer","Remainder":"keep","Branches":[{"name":"a","steps":"passthrough","columns":[0]}]}]"#.into(), "MATLAB:validators:mustBeMember"),
        (r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":"drop"}]}]"#.into(), "patworks:compose:EmptyOutput"),
        (columns("[]"), "patworks:compose:EmptyOutput"),
        (columns("[0,0]"), "patworks:compose:InvalidColumns"),
        (columns("[6]"), "patworks:compose:InvalidColumns"),
        (columns("[-1]"), "patworks:compose:InvalidColumns"),
        (columns("[0.5]"), "patworks:compose:InvalidColumns"),
        (columns("[true,false]"), "patworks:compose:InvalidColumns"),
        (columns(r#"["x0"]"#), "patworks:compose:InvalidColumns"),
        // No axis in this test.
        (columns(r#"{"start":100,"end":300}"#), "patworks:compose:InvalidColumns"),
        (r#"[{"step":"PCA","NumComponents":0}]"#.into(), "patworks:decomposition:InvalidComponentCount"),
        (r#"[{"step":"PCA","MissingX":"em"}]"#.into(), "MATLAB:validators:mustBeFinite"),
        (r#"[{"step":"PCA","NumComponents":7}]"#.into(), "patworks:decomposition:TooManyComponents"),
    ] {
        assert_eq!(error_of(&steps, &x), id, "{steps}");
    }
}

/// Cross-validation gives the own error of a wrong PCA, band or composite
/// step, as the fit does, also when more components are asked for than it
/// could ever give.
#[test]
fn cross_validation_names_what_is_wrong_with_a_feature_step() {
    let (x, _) = data();
    let y = difference(&x);
    let folds: Vec<usize> = (0..x.rows).map(|i| i % 3).collect();
    let columns = |c: &str| {
        format!(
            r#"[{{"step":"ColumnTransformer","Branches":[{{"name":"a","steps":"passthrough","columns":{c}}}]}}]"#
        )
    };
    let empty = "patworks:compose:EmptyOutput";
    let invalid = "patworks:compose:InvalidColumns";
    let too_many = "patworks:regression:TooManyComponents";
    let dropped = r#"{"step":"FeatureUnion","Branches":[{"name":"a","steps":"drop"}]}"#;
    for (steps, id) in [
        (format!("[{dropped}]"), empty),
        // Behind a row-wise step, which is moved in front of the folds.
        (format!(r#"[{{"step":"SNV"}},{dropped}]"#), empty),
        (columns("[]"), empty),
        (columns("[99]"), invalid),
        (columns("[true,false]"), invalid),
        (columns(r#"["zz"]"#), invalid),
        // Five components of three variables, and bands without an axis.
        (
            r#"[{"step":"IndexSelector","Features":[0,1,2]},{"step":"PCA","NumComponents":5}]"#
                .into(),
            "patworks:decomposition:TooManyComponents",
        ),
        (
            r#"[{"step":"SpectralBandFeatures","Bands":[[1,2],[3,4]],"Measures":["area"]}]"#.into(),
            "patworks:data:SpectralAxis",
        ),
        // Nothing wrong with it: the count is.
        (columns("[0,1]"), too_many),
        (r#"[{"step":"PCA","NumComponents":2}]"#.into(), too_many),
    ] {
        for count in [1, 4] {
            let r = cross_validate_chain(
                &x,
                &y,
                None,
                &chain(&steps),
                &folds,
                &CvModel::Pls { scale: false },
                count,
            );
            if id == too_many && count == 1 {
                assert!(r.is_ok(), "{steps}");
                continue;
            }
            let e = r.unwrap_err();
            assert_eq!(e.id, id, "{steps}, {count}: {}", e.message);
            if id == too_many {
                assert!(e.message.contains("at most 2 components"), "{}", e.message);
            }
        }
    }
}

/// Columns a "drop" branch names are used: the remainder leaves them out
/// (ColumnTransformer.m, fit: `used` before `isDropped`).
#[test]
fn dropped_columns_stay_out_of_the_remainder() {
    let (x, test) = data();
    let fitted = fit(
        r#"[{"step":"ColumnTransformer","Remainder":"passthrough","Branches":[
            {"name":"kept","steps":"passthrough","columns":[4]},
            {"name":"gone","steps":"drop","columns":[1,3]}]}]"#,
        &x,
        None,
    );
    assert_eq!(
        fitted.layout.feature_names(),
        [
            "kept__x4",
            "remainder__x0",
            "remainder__x2",
            "remainder__x5"
        ]
    );
    let out = fitted.transform(&test).unwrap();
    for i in 0..test.rows {
        let row = test.row(i);
        assert_eq!(out.row(i), [row[4], row[0], row[2], row[5]]);
    }
}

/// A branch gets the groups of its rows, at the fit and at the transform
/// (GroupCenter, "within", needs them at both).
#[test]
fn branches_get_the_groups() {
    let (x, _) = data();
    let y = difference(&x);
    let folds: Vec<usize> = (0..x.rows).map(|i| i % 3).collect();
    // Two groups, uneven, both in every training fold.
    let groups: Vec<usize> = (0..x.rows).map(|i| usize::from(i % 5 < 2)).collect();
    let step = r#"{"step":"GroupCenter"}"#;
    let cv = |steps: &str, groups: Option<&[usize]>| {
        cross_validate_chain_grouped(
            &x,
            &y,
            None,
            groups,
            &chain(steps),
            &folds,
            &CvModel::Pls { scale: false },
            2,
        )
    };
    let union =
        format!(r#"[{{"step":"FeatureUnion","Branches":[{{"name":"a","steps":[{step}]}}]}}]"#);
    let plain = cv(&format!("[{step}]"), Some(&groups)).unwrap();
    let branch = cv(&union, Some(&groups)).unwrap();
    assert_eq!(
        plain.out_of_fold_predictions.data,
        branch.out_of_fold_predictions.data
    );
    assert_eq!(plain.rmsec, branch.rmsec);
    assert_eq!(
        cv(&union, None).unwrap_err().id,
        "patworks:preprocessing:MissingGroupLabels"
    );
}

/// Without the features entry a chain refuses them as before.
#[test]
fn the_entry_without_features_is_unchanged() {
    use patworks_core::json::Value;
    use patworks_core::supervised_pipeline::Chain;
    for (steps, id) in [
        (r#"[{"step":"PCA"}]"#, "patworks:preprocessing:UnknownStep"),
        (
            r#"[{"step":"FeatureUnion","Branches":[{"name":"a","steps":"passthrough"}]}]"#,
            "patworks:preprocessing:UnknownStep",
        ),
    ] {
        let e = Chain::from_json(&Value::parse(steps).unwrap()).unwrap_err();
        assert_eq!(e.id, id, "{steps}");
    }
    let bands = r#"[{"step":"SpectralBandFeatures","Bands":[[1,2]]}]"#;
    assert!(Chain::from_json(&Value::parse(bands).unwrap()).is_err());
    assert!(chain_with(bands, &[]).is_ok());
}

#[test]
fn json_round_trips() {
    let steps = format!(
        r#"[{COLUMNS},{{"step":"FeatureUnion","PrefixFeatureNames":false,"Branches":[
            {{"name":"p","steps":[{{"step":"PCA","NumComponents":0.9,"Whiten":true}}]}},
            {{"name":"q","steps":"drop"}}]}},
            {{"step":"ColumnTransformer","Branches":[
              {{"name":"r","steps":"passthrough","columns":{{"start":1,"end":2}}}},
              {{"name":"m","steps":"passthrough","columns":[true,false]}},
              {{"name":"n","steps":"passthrough","columns":"pca0"}},
              {{"name":"o","steps":"passthrough","columns":["all"]}}]}}]"#
    );
    let first = chain(&steps);
    let again = chain(&first.to_json().to_json());
    assert_eq!(first, again);
}

/// CoreRefactorParityTest: composites inside a Pipeline give the same from
/// fitTransform and from fit then transform.
#[test]
fn fit_transform_equals_fit_then_transform() {
    let x = Mat::new(
        30,
        48,
        (0..30 * 48)
            .map(|k| {
                let (i, j) = ((k / 48 + 1) as f64, (k % 48) as f64);
                2.0 + (0.3 * i).sin() * (0.2 * j).cos() + 0.01 * (12.9 * i * j).sin()
            })
            .collect(),
    )
    .unwrap();
    let savgol = r#"{"step":"SavGol","Window":5,"PolyOrder":2,"Derivative":1}"#;
    let list = |a: usize, b: usize| format!("{:?}", (a..b).collect::<Vec<_>>());
    for steps in [
        format!(
            r#"[{{"step":"ColumnTransformer","Branches":[
                {{"name":"low","steps":[{{"step":"SNV"}}],"columns":{}}},
                {{"name":"high","steps":[{savgol}],"columns":{}}}]}}]"#,
            list(0, 24),
            list(24, 48)
        ),
        format!(
            r#"[{{"step":"FeatureUnion","Branches":[
                {{"name":"snv","steps":[{{"step":"SNV"}}]}},{{"name":"sg1","steps":[{savgol}]}}]}}]"#
        ),
    ] {
        let (fitted, z) = chain(&steps)
            .fit_transform(&x, &difference(&x), None)
            .unwrap();
        assert_eq!(
            max_abs_diff(&fitted.transform(&x).unwrap().data, &z.data),
            0.0
        );
    }
}

fn bootstrap(
    kind: Kind,
    components: usize,
    steps: &str,
) -> patworks_core::Result<patworks_core::bootstrap::BootstrapResult> {
    let (x, _) = data();
    let y = difference(&x);
    run_latent_bootstrap_chain(
        &Template {
            kind,
            preprocessing: Preprocessing::default(),
            components,
            scale: false,
        },
        &chain(steps),
        None,
        &x,
        (kind == Kind::Pls).then_some(&y[..]),
        None,
        &BootstrapOptions {
            num_bootstraps: 50,
            seed: 19,
            method: IntervalMethod::Percentile,
            ..BootstrapOptions::default()
        },
    )
}

/// passthroughAndDropBranchesRemainValidNativePreprocessing.
#[test]
fn passthrough_and_drop_branches_run_in_the_bootstrap() {
    let r = bootstrap(
        Kind::Pca,
        2,
        r#"[{"step":"ColumnTransformer","PrefixFeatureNames":false,"Branches":[
            {"name":"retained","steps":"passthrough","columns":[0,1,2,3,4]},
            {"name":"discarded","steps":"drop","columns":[5]}]}]"#,
    )
    .unwrap();
    let (x, _) = data();
    let five = Mat::new(
        x.rows,
        5,
        (0..x.rows).flat_map(|i| x.row(i)[..5].to_vec()).collect(),
    )
    .unwrap();
    let reference = PcaModel::fit(
        &five,
        &PcaOptions {
            num_components: patworks_core::pca_model::ComponentCount::Count(2),
            ..PcaOptions::default()
        },
    )
    .unwrap();
    let (_, loadings) = r
        .blocks
        .iter()
        .find(|(q, _)| *q == Quantity::Loadings)
        .unwrap();
    let mut worst = 0.0f64;
    for j in 0..5 {
        for a in 0..2 {
            worst = worst
                .max((loadings.original[j * 2 + a] - reference.pca.components.get(a, j)).abs());
        }
    }
    println!("bootstrap loadings: {worst:e}");
    assert!(worst <= 1e-12, "{worst:e}");
    assert_eq!(r.num_valid, 50);
    assert_eq!(r.feature_names.unwrap(), ["x0", "x1", "x2", "x3", "x4"]);
    assert!(r.kept_columns.is_empty());
}

/// hiddenLatentAndNonlinearBranches..., nestedBranchPipelines...,
/// hiddenFittedBranchesRejectAndDirectLatentPrefixRejects.
#[test]
fn latent_steps_before_a_bootstrapped_model_are_refused() {
    for steps in [
        r#"[{"step":"PCA","NumComponents":2}]"#,
        r#"[{"step":"ColumnTransformer","Branches":[{"name":"latent","steps":[{"step":"PCA","NumComponents":2}],"columns":"all"}]}]"#,
        r#"[{"step":"FeatureUnion","Branches":[{"name":"nested","steps":[{"step":"StandardScaler"},
            {"step":"FeatureUnion","Branches":[{"name":"deep","steps":[{"step":"PCA","NumComponents":2}]}]}]}]}]"#,
    ] {
        for kind in [Kind::Pca, Kind::Pls] {
            let e = bootstrap(kind, 1, steps).unwrap_err();
            assert_eq!(e.id, "patworks:modelSelection:Preprocessing", "{steps}");
        }
    }
    // As at the top level, selectors and learnt responses in a branch.
    let union = |inner: &str| {
        format!(r#"[{{"step":"FeatureUnion","Branches":[{{"name":"a","steps":[{inner}]}}]}}]"#)
    };
    for inner in [
        r#"{"step":"CovSelSelector","TopK":2}"#,
        r#"{"step":"OSC","NumComponents":1}"#,
        r#"{"step":"VIPSelector","FeatureScores":[1,2,0,0,1,2]}"#,
    ] {
        let top = bootstrap(Kind::Pca, 1, &format!("[{inner}]")).unwrap_err();
        let branch = bootstrap(Kind::Pca, 1, &union(inner)).unwrap_err();
        assert_eq!(top.id, branch.id, "{inner}");
    }
    assert!(bootstrap(Kind::Pls, 1, &union(r#"{"step":"SNV"}"#)).is_ok());
}
