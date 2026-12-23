//! What every pipeline step uses, as the engine's own functions say it,
//! written down for the JavaScript side.
//!
//! `web/contract.js` declares the steps for the page and the public API. This
//! test writes the same facts from `Step::is_rowwise`, `Smoother::is_rowwise`
//! and `needs_responses`, `Filter::uses_response`, `PrepStep::accepts_missing`
//! and `holds_fitted_model` for every step, and for every option and spelling
//! that changes one, and fails when `tests/fixtures/step_facts.json` differs.
//! `node tools/check_contract.mjs` compares that file with the declaration.
//! A fact the engine has no function for is `null` there and tested by
//! behaviour in the Node check.
//!
//! After a change that is meant: `STEP_FACTS=write cargo test -p
//! patworks-core --test step_facts`, then `node tools/check_contract.mjs`.

use patworks_core::json::Value;
use patworks_core::supervised_pipeline::{Chain, ChainItem};
use patworks_core::{orthogonal, prep_completions, preprocess, smoothers};
use std::fs;
use std::path::Path;

/// The selectors' names: `selector_name` keeps them inside its body.
fn selector_names() -> Vec<String> {
    let source = include_str!("../src/supervised_pipeline.rs");
    let body = source
        .split("fn selector_name(")
        .nth(1)
        .expect("selector_name");
    let list = body.split(".into_iter()").next().expect("its list");
    list.split('"')
        .skip(1)
        .step_by(2)
        .filter(|s| s.ends_with("Selector"))
        .map(str::to_string)
        .collect()
}

/// Options a step cannot be read without.
fn required(name: &str) -> &'static str {
    match name {
        "IntensityConverter" => r#","InputUnit":"transmittance","OutputUnit":"absorbance""#,
        "RangeSelector" => r#","Start":2,"End":5"#,
        "IndexSelector" => r#","Features":[0,1]"#,
        "BandNormalizer" => r#","Start":1,"End":2"#,
        "PeakNormalizer" => r#","Point":2"#,
        "SpectralBandFeatures" => r#","Bands":[[1,2],[3,4]]"#,
        "VIPSelector" => r#","FeatureScores":[1,2]"#,
        "SRSelector" => r#","Coef":[1,2]"#,
        _ => "",
    }
}

/// Options and spellings that change a fact, or that a reader could mistake.
const VARIANTS: &[&str] = &[
    r#"{"step":"SavGol","Dimension":1}"#,
    r#"{"step":"SavGol","dimension":2}"#,
    r#"{"step":"sg","dimension":1}"#,
    r#"{"step":"SavitzkyGolay"}"#,
    r#"{"step":"NorrisWilliams"}"#,
    r#"{"step":"detrend"}"#,
    r#"{"step":"RUBBERBAND"}"#,
    r#"{"step":"hampel"}"#,
    r#"{"step":"patworks.preprocessing.snv"}"#,
    r#"{"step":"MSC","Reference":[1,2,3]}"#,
    r#"{"step":"EMSC","Reference":[1,2,3]}"#,
    r#"{"step":"whittaker","Lambda":"gcv"}"#,
    r#"{"step":"WhittakerFilter","Lambda":"GCV","LambdaScope":"calibration"}"#,
    r#"{"step":"WhittakerFilter","lambda":"cv","lambdaScope":"calibration"}"#,
    r#"{"step":"WhittakerFilter","lambda":10,"lambdaScope":"calibration"}"#,
    r#"{"step":"PSplineSmoother","lambda":"gcv"}"#,
    r#"{"step":"PSplineSmoother","lambda":"cv","LambdaScope":"calibration"}"#,
    r#"{"step":"PSplineSmoother","lambda":null,"Lambda":"gcv","LambdaScope":"calibration"}"#,
    r#"{"step":"ModifiedSincFilter","Dimension":1}"#,
    r#"{"step":"FeatureModeScaler","Scaling":"sample-std"}"#,
    r#"{"step":"FeatureModeScaler","scaling":"none"}"#,
    r#"{"step":"PQN","Reference":[1,2,3]}"#,
    r#"{"step":"PQN","reference":[]}"#,
    r#"{"step":"EISC","ConstituentSpectra":[[1,2,3]]}"#,
    r#"{"step":"EISC","constituentSpectra":[]}"#,
    r#"{"step":"EISC","constituentSpectra":null,"ConstituentSpectra":[[1,2,3]]}"#,
    r#"{"step":"patworks.preprocessing.eisc"}"#,
    r#"{"step":"patworks.preprocessing.OSC"}"#,
    r#"{"step":"glsw","mode":"grouped"}"#,
    r#"{"step":"patworks.featureSelection.SPASelector"}"#,
    r#"{"step":"patworks.featureSelection.vipselector","FeatureScores":[1,2]}"#,
    r#"{"step":"patworks.preprocessing.GroupCenter","Mode":"centroid"}"#,
    r#"{"step":"fittedimputer","Strategy":"median"}"#,
];

fn flag(value: Option<bool>) -> &'static str {
    match value {
        Some(true) => "true",
        Some(false) => "false",
        None => "null",
    }
}

/// One line of the file: the step as given, and what the engine makes of it.
fn fact(step: &str) -> String {
    let value = Value::parse(step).expect(step);
    // Not through a chain: a chain refuses SpectralBandFeatures.
    let chain = if smoothers::step_name(&value).is_some() {
        let smoother =
            smoothers::Smoother::from_json(&value).unwrap_or_else(|e| panic!("{step}: {e}"));
        Chain {
            items: vec![ChainItem::Smoother(smoother)],
        }
    } else {
        Chain::from_json(&Value::Array(vec![value])).unwrap_or_else(|e| panic!("{step}: {e}"))
    };
    assert_eq!(chain.items.len(), 1, "{step}");
    // (item, name, learns nothing from other rows, needs y, accepts NaN, holds a model)
    let (item, name, rowwise, response, missing, holds) = match &chain.items[0] {
        ChainItem::Steps(p) => {
            let s = &p.steps[0];
            ("plain", s.name(), Some(s.is_rowwise()), None, None, None)
        }
        ChainItem::Smoother(s) => (
            "smoother",
            s.name(),
            Some(s.is_rowwise()),
            Some(s.needs_responses()),
            None,
            None,
        ),
        ChainItem::Filter(f) => (
            "filter",
            f.name(),
            None,
            Some(f.uses_response()),
            None,
            None,
        ),
        ChainItem::Prep(p) => (
            "prep",
            p.name(),
            None,
            None,
            Some(p.accepts_missing()),
            Some(p.holds_fitted_model()),
        ),
        ChainItem::Selector(s) => {
            let json = s.to_json();
            let name = json.get_ci("step").and_then(|v| v.as_str()).expect(step);
            let names = selector_names();
            let known = names.iter().find(|n| *n == name).expect(step).clone();
            return format!(
                r#"{{"step":{step},"name":"{known}","item":"selector","rowwise":null,"response":null,"missing":null,"holdsFittedModel":null}}"#
            );
        }
        ChainItem::Pca(_) | ChainItem::Composite(_) => {
            unreachable!("Chain::from_json refuses {step} (the test below)")
        }
    };
    format!(
        r#"{{"step":{step},"name":"{name}","item":"{item}","rowwise":{},"response":{},"missing":{},"holdsFittedModel":{}}}"#,
        flag(rowwise),
        flag(response),
        flag(missing),
        flag(holds)
    )
}

#[test]
fn step_facts_are_as_recorded() {
    let mut names: Vec<String> = Vec::new();
    names.extend(preprocess::STEP_NAMES.iter().map(|s| s.to_string()));
    names.extend(smoothers::STEP_NAMES.iter().map(|s| s.to_string()));
    names.extend(selector_names());
    names.extend(orthogonal::FILTER_NAMES.iter().map(|s| s.to_string()));
    names.extend(prep_completions::NAMES.iter().map(|s| s.to_string()));
    let mut lines: Vec<String> = Vec::new();
    for name in &names {
        lines.push(fact(&format!(r#"{{"step":"{name}"{}}}"#, required(name))));
    }
    lines.extend(VARIANTS.iter().map(|step| fact(step)));
    let quoted: Vec<String> = names.iter().map(|n| format!("\"{n}\"")).collect();
    let text = format!(
        "{{\n\"about\": \"Written by crates/patworks-core/tests/step_facts.rs from the engine's own functions; null: the engine has no function for it.\",\n\"names\": [{}],\n\"facts\": [\n{}\n]\n}}\n",
        quoted.join(", "),
        lines.join(",\n")
    );
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/step_facts.json");
    if std::env::var("STEP_FACTS").as_deref() == Ok("write") {
        fs::write(&path, &text).expect("write step_facts.json");
    }
    let recorded = fs::read_to_string(&path).unwrap_or_default();
    assert!(
        recorded == text,
        "tests/fixtures/step_facts.json is not what the engine says; run STEP_FACTS=write cargo test -p patworks-core --test step_facts, then node tools/check_contract.mjs"
    );
}

/// PCA and the composites run in the engine but not yet through the reader the
/// bindings use, so `web/contract.js` has no entry for them. The change that
/// lets that reader take one must record its facts above and declare it.
#[test]
fn steps_the_bindings_cannot_reach_have_no_facts() {
    for step in [
        r#"{"step":"PCA","NumComponents":2}"#,
        r#"{"step":"ColumnTransformer","Branches":[{"Name":"a","Columns":[0,1],"Steps":[{"step":"SNV"}]}]}"#,
        r#"{"step":"FeatureUnion","Branches":[{"Name":"a","Steps":[{"step":"SNV"}]}]}"#,
    ] {
        let chain = Value::Array(vec![Value::parse(step).expect(step)]);
        let taken = Chain::from_json_features(&chain, &mut Vec::new());
        assert!(taken.is_ok(), "{step}: {:?}", taken.err());
        assert!(
            Chain::from_json(&chain).is_err(),
            "the bindings can reach {step} now: add it to step_facts_are_as_recorded and to web/contract.js"
        );
    }
}
