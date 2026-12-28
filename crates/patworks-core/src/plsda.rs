//! PLS discriminant analysis: port of `patworks.classification.PLSDA`.
//!
//! The labels are coded as an n x C 0/1 indicator matrix (one column per
//! class in sorted order; with a single class the indicator is one column of
//! zeros, as in PATworks) and fitted by [`Pls2`] (Improved Kernel PLS,
//! algorithm 1 or 2, mean-centred, optionally autoscaled, Y included). Each
//! class's centroid is the mean of its calibration X-scores. A sample is
//! assigned to the class whose centroid is nearest in plain Euclidean
//! distance over the A score columns: the predicted indicators are not used
//! (neither the largest-Y-hat rule nor a 0.5 threshold), the scores are not
//! whitened, class sizes are ignored, and ties go to the first class in
//! sorted order.
//!
//! `predict_proba` is the softmax of minus the distances (not a calibrated
//! probability); `decision_function` is minus the distances, or with two
//! classes the distance to the first class minus the distance to the second
//! (negative means the first class).
//!
//! Missing values (`MissingX`) are in [`crate::pls_missing`]. Not ported:
//! single precision, metadata.

use crate::class_metrics::{check_class_count, matlab_number_label, Labels};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::pls2::{Pls2, Pls2Options};

/// A fitted PLS-DA model.
#[derive(Clone, Debug)]
pub struct Plsda {
    /// The PLS2 fit of the class indicators.
    pub pls: Pls2,
    /// Sorted distinct class labels (PATworks `Classes`).
    pub classes: Labels,
    /// C x A mean calibration scores per class (PATworks `Centroids`).
    pub centroids: Mat,
}

/// Labels at every leading component count (`predictClassPath`).
#[derive(Clone, Debug)]
pub struct ClassPath {
    /// `indices[a][i]`: class (index into `classes`) of sample `i` with
    /// `a + 1` components.
    pub indices: Vec<Vec<usize>>,
    /// Entry `a`: n x C pseudo-probabilities with `a + 1` components.
    pub probabilities: Vec<Mat>,
    /// Entry `a`: n x D decision values with `a + 1` components.
    pub decisions: Vec<Mat>,
}

/// `PLSDA.m`'s `validateLabels` (and `plsdaPathSearch`'s, with its own
/// identifier): one label per sample, numbers finite integers, text not
/// missing (text cannot be missing in [`Labels`]).
pub(crate) fn validate_labels(labels: &Labels, count: usize, id: &'static str) -> Result<()> {
    if labels.len() != count || labels.is_empty() {
        return Err(Error::new(
            id,
            "Supply one discrete class label per sample.",
        ));
    }
    if let Labels::Numeric(v) = labels {
        if v.iter().any(|x| !x.is_finite() || x.fract() != 0.0) {
            return Err(Error::new(
                id,
                "Numeric class labels must be finite integers.",
            ));
        }
    }
    Ok(())
}

/// The checked labels of `rows` samples as their sorted classes, each row's
/// class and the n x C 0/1 indicator matrix (zeros with a single class).
pub(crate) fn class_indicator(labels: &Labels, rows: usize) -> Result<(Labels, Vec<usize>, Mat)> {
    validate_labels(labels, rows, "patworks:classification:InvalidLabels")?;
    let (classes, group) = labels.classes_and_codes();
    let count = classes.len();
    check_class_count(count, "patworks:classification:TooManyClasses")?;
    let mut indicator = Mat::zeros(rows, count);
    if count > 1 {
        for (i, g) in group.iter().enumerate() {
            indicator.data[i * count + g] = 1.0;
        }
    }
    Ok((classes, group, indicator))
}

/// Euclidean distances from every row of `scores` (first `count` columns) to
/// every centroid, n x C (`centroidDistances`). The rows are subtracted
/// before squaring: `||t||^2 + ||c||^2 - 2 t c'` cancels when two centroids
/// lie close together and far from the origin.
pub(crate) fn score_distances(scores: &Mat, centroids: &Mat, count: usize) -> Mat {
    let mut data = Vec::with_capacity(scores.rows * centroids.rows);
    for i in 0..scores.rows {
        let t = &scores.row(i)[..count];
        for k in 0..centroids.rows {
            let square = |(a, b): (&f64, &f64)| (a - b) * (a - b);
            let sum: f64 = t.iter().zip(centroids.row(k)).map(square).sum();
            data.push(sum.sqrt());
        }
    }
    Mat {
        rows: scores.rows,
        cols: centroids.rows,
        data,
    }
}

/// Nearest centroid per row; the first on ties.
pub(crate) fn nearest(distances: &Mat) -> Vec<usize> {
    (0..distances.rows)
        .map(|i| {
            let row = distances.row(i);
            let mut best = 0;
            for (k, d) in row.iter().enumerate().skip(1) {
                if *d < row[best] {
                    best = k;
                }
            }
            best
        })
        .collect()
}

/// Softmax of minus the distances, per row.
pub(crate) fn distances_to_proba(distances: &Mat) -> Mat {
    let mut out = distances.clone();
    for i in 0..out.rows {
        let row = out.row_mut(i);
        let top = row.iter().fold(f64::INFINITY, |m, d| m.min(*d));
        for v in row.iter_mut() {
            *v = (-*v + top).exp();
        }
        let total = row.iter().fold(0.0, |s, v| s + v);
        for v in row.iter_mut() {
            *v /= total;
        }
    }
    out
}

/// Two classes: d1 - d2 (n x 1); otherwise minus the distances.
pub(crate) fn distances_to_decision(distances: &Mat) -> Mat {
    if distances.cols == 2 {
        let values = (0..distances.rows)
            .map(|i| distances.get(i, 0) - distances.get(i, 1))
            .collect();
        Mat::new(distances.rows, 1, values).unwrap()
    } else {
        let mut out = distances.clone();
        out.data.iter_mut().for_each(|v| *v = -*v);
        out
    }
}

impl Plsda {
    /// Fit `options.num_components` latent variables to the class labels
    /// `labels` (one per row of `x`).
    pub fn fit(x: &Mat, labels: &Labels, options: &Pls2Options) -> Result<Self> {
        let n = x.rows;
        let (classes, group, indicator) = class_indicator(labels, n)?;
        let count = classes.len();
        let pls = Pls2::fit(x, &indicator, options)?;
        let a = pls.num_components;
        let mut centroids = Mat::zeros(count, a);
        for k in 0..count {
            let members: Vec<usize> = (0..n).filter(|&i| group[i] == k).collect();
            for j in 0..a {
                let sum = members.iter().fold(0.0, |s, &i| s + pls.x_scores.get(i, j));
                centroids.data[k * a + j] = sum / members.len() as f64;
            }
        }
        Ok(Self {
            pls,
            classes,
            centroids,
        })
    }

    pub fn num_components(&self) -> usize {
        self.pls.num_components
    }

    pub fn num_classes(&self) -> usize {
        self.classes.len()
    }

    /// The rank of `Coef` and of any `X Coef'`: the class columns sum to one,
    /// so at most classes - 1 of them are independent, and each component
    /// adds one direction. For
    /// [`crate::feature_selection::pooled_selectivity_ratios`].
    pub fn coefficient_rank(&self) -> usize {
        self.pls
            .max_stable_components
            .min(self.num_classes().saturating_sub(1))
    }

    /// n x A predictor scores of new samples (as `Pls2::transform`).
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.pls.transform(x)
    }

    /// n x C Euclidean distances to the centroids in the score space of
    /// the leading `count` components.
    pub fn distances(&self, x: &Mat, count: usize) -> Result<Mat> {
        let scores = self.transform(x)?;
        Ok(score_distances(&scores, &self.centroids, count))
    }

    /// The nearest class of each row, as an index into `classes`.
    pub fn predict_indices(&self, x: &Mat) -> Result<Vec<usize>> {
        Ok(nearest(&self.distances(x, self.num_components())?))
    }

    /// The nearest class of each row.
    pub fn predict(&self, x: &Mat) -> Result<Labels> {
        Ok(self.classes.select(&self.predict_indices(x)?))
    }

    /// n x C softmax of minus the centroid distances (rows sum to 1).
    pub fn predict_proba(&self, x: &Mat) -> Result<Mat> {
        Ok(distances_to_proba(
            &self.distances(x, self.num_components())?,
        ))
    }

    /// Minus the distances (n x C), or d1 - d2 (n x 1) with two classes.
    pub fn decision_function(&self, x: &Mat) -> Result<Mat> {
        Ok(distances_to_decision(
            &self.distances(x, self.num_components())?,
        ))
    }

    /// Labels, probabilities and decisions with 1..A components (one
    /// transform; the centroids' leading columns).
    pub fn predict_class_path(&self, x: &Mat) -> Result<ClassPath> {
        let scores = self.transform(x)?;
        let mut path = ClassPath {
            indices: Vec::new(),
            probabilities: Vec::new(),
            decisions: Vec::new(),
        };
        for count in 1..=self.num_components() {
            let d = score_distances(&scores, &self.centroids, count);
            path.indices.push(nearest(&d));
            path.probabilities.push(distances_to_proba(&d));
            path.decisions.push(distances_to_decision(&d));
        }
        Ok(path)
    }

    /// Classes of each row with 1..A components: entry `a` uses `a + 1`
    /// (indices into `classes`), without the probabilities.
    pub fn predict_index_path(&self, x: &Mat) -> Result<Vec<Vec<usize>>> {
        let scores = self.transform(x)?;
        Ok((1..=self.num_components())
            .map(|count| nearest(&score_distances(&scores, &self.centroids, count)))
            .collect())
    }

    /// Accuracy of the predictions of `x` against `labels`, weighted by
    /// `sample_weights` (`PLSDA.score`).
    pub fn score(&self, x: &Mat, labels: &Labels, sample_weights: Option<&[f64]>) -> Result<f64> {
        let predicted = self.predict(x)?;
        validate_labels(
            labels,
            predicted.len(),
            "patworks:classification:InvalidLabels",
        )?;
        let n = predicted.len();
        let weights = match sample_weights {
            None => vec![1.0; n],
            Some(w) => {
                if w.len() != n || w.iter().any(|v| !v.is_finite() || *v < 0.0) {
                    return Err(Error::new(
                        "patworks:regression:InvalidSampleWeight",
                        "SampleWeights must be nonnegative with one value per sample.",
                    ));
                }
                w.to_vec()
            }
        };
        let total = weights.iter().fold(0.0, |s, v| s + v);
        if !total.is_finite() || total <= 0.0 {
            return Err(Error::new(
                "patworks:regression:InvalidSampleWeight",
                "SampleWeights must have a finite positive sum.",
            ));
        }
        // Numbers against text compare as text, as MATLAB's == does.
        let same = |i: usize| match (&predicted, labels) {
            (Labels::Numeric(_), Labels::Numeric(_)) | (Labels::Text(_), Labels::Text(_)) => {
                predicted.same(i, labels, i)
            }
            (Labels::Numeric(p), Labels::Text(t)) => matlab_number_label(p[i]) == t[i],
            (Labels::Text(p), Labels::Numeric(t)) => p[i] == matlab_number_label(t[i]),
        };
        let correct = (0..n).fold(0.0, |s, i| s + if same(i) { weights[i] } else { 0.0 });
        Ok(correct / total)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(v: &[&str]) -> Labels {
        Labels::Text(v.iter().map(|s| s.to_string()).collect())
    }

    /// PLSModelTest.classificationData
    fn three_classes() -> (Mat, Labels) {
        let x = Mat::new(
            9,
            2,
            vec![
                -3.0, -1.0, -2.5, -0.5, -2.8, -1.2, 0.0, 3.0, 0.5, 2.8, -0.5, 3.2, 3.0, -1.0, 2.5,
                -1.3, 3.2, -0.5,
            ],
        )
        .unwrap();
        let labels = text(&[
            "amber", "amber", "amber", "blue", "blue", "blue", "crimson", "crimson", "crimson",
        ]);
        (x, labels)
    }

    #[test]
    fn classifies_strings_using_score_centroids() {
        // PLSModelTest.classifiesStringsUsingScoreCentroids
        let (x, labels) = three_classes();
        for algorithm in [
            crate::pls2::Algorithm::Ikpls1,
            crate::pls2::Algorithm::Ikpls2,
        ] {
            let options = Pls2Options {
                algorithm,
                ..Default::default()
            };
            let model = Plsda::fit(&x, &labels, &options).unwrap();
            assert_eq!(model.classes, text(&["amber", "blue", "crimson"]));
            assert_eq!(model.predict(&x).unwrap(), labels);
            let p = model.predict_proba(&x).unwrap();
            for i in 0..9 {
                let total: f64 = p.row(i).iter().sum();
                assert!((total - 1.0).abs() < 1e-12);
                assert!(p.row(i).iter().all(|v| *v >= 0.0));
            }
            assert!((model.score(&x, &labels, None).unwrap() - 1.0).abs() <= f64::EPSILON);
        }
    }

    #[test]
    fn binary_decision_signs_match_predicted_labels() {
        // PLSModelTest.binaryDecisionSignsMatchPredictedLabels
        let x = Mat::new(
            6,
            2,
            vec![
                -3.0, 0.0, -2.0, 1.0, -1.0, 0.0, 1.0, 0.0, 2.0, 1.0, 3.0, 0.0,
            ],
        )
        .unwrap();
        let labels = Labels::Numeric(vec![10.0, 10.0, 10.0, 20.0, 20.0, 20.0]);
        let options = Pls2Options {
            num_components: 1,
            ..Default::default()
        };
        let model = Plsda::fit(&x, &labels, &options).unwrap();
        let decision = model.decision_function(&x).unwrap();
        let Labels::Numeric(predicted) = model.predict(&x).unwrap() else {
            panic!()
        };
        assert_eq!(decision.cols, 1);
        for (i, p) in predicted.iter().enumerate() {
            let d = decision.get(i, 0);
            assert!(if *p == 10.0 { d < 0.0 } else { d > 0.0 });
        }
        // predictAllComponents: one component, 6 rows, 2 indicator columns.
        let all = model.pls.predict_all_components(&x).unwrap();
        assert_eq!((all.len(), all[0].rows, all[0].cols), (1, 6, 2));
    }

    #[test]
    fn rejects_continuous_labels() {
        // PLSModelTest.classificationRejectsContinuousAndMultilabelTargets
        let (x, _) = three_classes();
        let tenths = Labels::Numeric((1..=9).map(|i| i as f64 / 10.0).collect());
        let e = Plsda::fit(&x, &tenths, &Pls2Options::default()).unwrap_err();
        assert_eq!(e.id, "patworks:classification:InvalidLabels");
        let short = Labels::Numeric(vec![1.0; 8]);
        let e = Plsda::fit(&x, &short, &Pls2Options::default()).unwrap_err();
        assert_eq!(e.id, "patworks:classification:InvalidLabels");
    }

    #[test]
    fn class_path_with_fewer_components_equals_smaller_models() {
        let (x, labels) = three_classes();
        let big = Plsda::fit(
            &x,
            &labels,
            &Pls2Options {
                num_components: 2,
                ..Default::default()
            },
        )
        .unwrap();
        let path = big.predict_class_path(&x).unwrap();
        let small = Plsda::fit(
            &x,
            &labels,
            &Pls2Options {
                num_components: 1,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(path.indices[0], small.predict_indices(&x).unwrap());
        let p = small.predict_proba(&x).unwrap();
        for (a, b) in path.probabilities[0].data.iter().zip(&p.data) {
            assert!((a - b).abs() < 1e-12);
        }
        assert_eq!(path.indices[1], big.predict_indices(&x).unwrap());
        assert_eq!(big.predict_index_path(&x).unwrap(), path.indices);
    }
}
