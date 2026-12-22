//! What a chain knows about its columns while it is fitted and afterwards.
//!
//! Every step up to wave 9 returned columns of its input: cut, smoothed or
//! scaled, but still at a wavelength. PCA scores, band measures and the joined
//! branches of a composite ([`crate::compose`]) are not. After such a *feature
//! step* no list can say which input column an output is, so
//! [`Layout::columns`] is an `Option`: every reader has to say what it does
//! without one.
//!
//! [`State`] also carries the cuts made so far, with which a later EPO or
//! GLSW cuts its nuisance spectra. After a feature step they are [`Nuisance::Lost`]:
//! comparing widths would not do, because a composite can return as many
//! columns as it received, in another order.

use crate::error::{Error, Result};
use crate::orthogonal::Filter;
use crate::pipeline::FittedPreprocessing;

/// Where one output column comes from, after a feature step.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Origin {
    /// The branch that gave it (`outer__inner` when composites are nested).
    pub branch: Option<String>,
    /// The input column of the whole chain it still is; `None` for a computed
    /// feature.
    pub column: Option<usize>,
    /// Its axis value, for a column that still has one.
    pub axis: Option<f64>,
}

/// The columns at one point of a chain.
#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    pub width: usize,
    /// The input column of each output, in order; `None` after a feature step.
    pub columns: Option<Vec<usize>>,
    pub axis: Option<Vec<f64>>,
    /// The name of each output; only after a feature step (before one, column
    /// `j` of the input is `x<j>`, PATworks' default).
    pub names: Option<Vec<String>>,
    /// Beside `names`.
    pub origins: Option<Vec<Origin>>,
}

impl Layout {
    /// The untouched input.
    pub fn input(width: usize, axis: Option<&[f64]>) -> Layout {
        Layout {
            width,
            columns: Some((0..width).collect()),
            axis: axis.map(<[f64]>::to_vec),
            names: None,
            origins: None,
        }
    }

    /// The name of every column (PATworks `getFeatureNamesOut`).
    pub fn feature_names(&self) -> Vec<String> {
        match (&self.names, &self.columns) {
            (Some(names), _) => names.clone(),
            (None, Some(columns)) => columns.iter().map(|c| format!("x{c}")).collect(),
            (None, None) => (0..self.width).map(|c| format!("x{c}")).collect(),
        }
    }

    /// The origin of every column, before a feature step too.
    pub fn feature_origins(&self) -> Vec<Origin> {
        if let Some(origins) = &self.origins {
            return origins.clone();
        }
        (0..self.width)
            .map(|j| Origin {
                branch: None,
                column: self.columns.as_ref().map(|c| c[j]),
                axis: self.axis.as_ref().map(|a| a[j]),
            })
            .collect()
    }

    /// Keep the columns `positions`, in that order.
    pub fn select(&self, positions: &[usize]) -> Layout {
        fn pick<T: Clone>(values: &Option<Vec<T>>, positions: &[usize]) -> Option<Vec<T>> {
            values
                .as_ref()
                .map(|v| positions.iter().map(|&j| v[j].clone()).collect())
        }
        Layout {
            width: positions.len(),
            columns: pick(&self.columns, positions),
            axis: pick(&self.axis, positions),
            names: pick(&self.names, positions),
            origins: pick(&self.origins, positions),
        }
    }
}

/// The nuisance spectra of a later filter are on the chain's input columns.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Nuisance {
    /// (input width, kept positions) of every selection made so far, in order.
    Cut(Vec<(usize, Vec<usize>)>),
    /// A feature step came before: they fit no more, whatever their width.
    Lost,
}

/// The columns and the cuts at one point of a chain.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct State {
    pub layout: Layout,
    pub nuisance: Nuisance,
}

impl State {
    pub fn input(width: usize, axis: Option<&[f64]>) -> State {
        State {
            layout: Layout::input(width, axis),
            nuisance: Nuisance::Cut(Vec::new()),
        }
    }

    /// After a selection of `positions`.
    pub fn selected(&self, positions: &[usize]) -> State {
        let mut nuisance = self.nuisance.clone();
        if let Nuisance::Cut(cuts) = &mut nuisance {
            cuts.push((self.layout.width, positions.to_vec()));
        }
        State {
            layout: self.layout.select(positions),
            nuisance,
        }
    }

    /// After plain steps fitted on these columns. The axis is theirs: a
    /// selector may bring its own.
    pub fn after_steps(&self, fitted: &FittedPreprocessing) -> State {
        let mut nuisance = self.nuisance.clone();
        if let Nuisance::Cut(cuts) = &mut nuisance {
            let mut width = self.layout.width;
            for f in &fitted.fitted {
                if let Some(kept) = f.kept_columns() {
                    cuts.push((width, kept.to_vec()));
                    width = kept.len();
                }
            }
        }
        let mut layout = self.layout.select(&fitted.kept);
        layout.axis = fitted.axis.clone();
        State { layout, nuisance }
    }

    /// After a step whose outputs are computed features with these names.
    pub fn computed(names: Vec<String>) -> State {
        State::features(Layout {
            width: names.len(),
            columns: None,
            axis: None,
            origins: Some(vec![Origin::default(); names.len()]),
            names: Some(names),
        })
    }

    /// After a feature step that leaves `layout`.
    pub fn features(layout: Layout) -> State {
        State {
            layout,
            nuisance: Nuisance::Lost,
        }
    }

    /// `filter` with its nuisance spectra cut to the columns here; refused
    /// after a feature step.
    pub fn cut_filter(&self, filter: &Filter) -> Result<Filter> {
        let mut filter = filter.clone();
        match &self.nuisance {
            Nuisance::Cut(cuts) => {
                for (width, positions) in cuts {
                    filter.select_columns(*width, positions);
                }
            }
            Nuisance::Lost if filter.has_nuisance_spectra() => {
                return Err(Error::new(
                    "patworks:preprocessing:ExternalWidth",
                    format!(
                        "{}: its nuisance spectra are on the variables of the data, but a step before it (PCA, SpectralBandFeatures, ColumnTransformer or FeatureUnion) gives computed features. Put {} before that step, or in one of its branches.",
                        filter.name(),
                        filter.name()
                    ),
                ));
            }
            Nuisance::Lost => {}
        }
        Ok(filter)
    }
}
