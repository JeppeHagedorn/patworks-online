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
use crate::preprocess::Step;
use crate::smoothers::Smoother;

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
    /// The data had a real axis and a feature step left none.
    pub axis_lost: bool,
}

impl State {
    pub fn input(width: usize, axis: Option<&[f64]>) -> State {
        State {
            layout: Layout::input(width, axis),
            nuisance: Nuisance::Cut(Vec::new()),
            axis_lost: false,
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
            axis_lost: self.axis_lost,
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
        State {
            axis_lost: self.axis_lost && layout.axis.is_none(),
            layout,
            nuisance,
        }
    }

    /// After a step whose outputs are computed features with these names.
    pub fn computed(&self, names: Vec<String>) -> State {
        self.features(Layout {
            width: names.len(),
            columns: None,
            axis: None,
            origins: Some(vec![Origin::default(); names.len()]),
            names: Some(names),
        })
    }

    /// After a feature step that leaves `layout`. An index axis `0..p` is no
    /// axis to lose: positions on it were indices all along. Once columns of
    /// such data are cut or joined it is one: a position is then the number
    /// of a column of the data, no longer its place.
    pub fn features(&self, layout: Layout) -> State {
        let real = |a: &Vec<f64>| a.iter().enumerate().any(|(j, v)| *v != j as f64);
        let had_axis = self.axis_lost || self.layout.axis.as_ref().is_some_and(real);
        State {
            axis_lost: had_axis && layout.axis.is_none(),
            layout,
            nuisance: Nuisance::Lost,
        }
    }

    /// Refuse a position of `steps` that would silently change its meaning
    /// here. With PositionUnits "auto" it is an axis value on the data and,
    /// without an axis, an index: 500 to 900 nm behind a composite of 1000
    /// columns would keep columns 500 to 900. PATworks reads it so.
    pub fn check_positions(&self, steps: &[Step]) -> Result<()> {
        if !self.axis_lost {
            return Ok(());
        }
        for step in steps {
            if let Some(option) = step.auto_position() {
                return Err(Error::new(
                    "patworks:preprocessing:NoAxis",
                    format!(
                        "{}: {option} is an axis value (on data without wavelengths, the number of a column of the data), and the columns that reach the step have no axis. To count these columns from 0 instead, set PositionUnits=\"index\".",
                        step.name()
                    ),
                ));
            }
            // A selector with an axis of its own passes it on.
            if step.brings_axis() {
                break;
            }
        }
        Ok(())
    }

    /// Refuse the measured background of a BackgroundFit after a feature
    /// step, as [`State::cut_filter`] refuses nuisance spectra.
    pub fn check_background(&self, step: &Smoother) -> Result<()> {
        if matches!(step, Smoother::BackgroundFit(_)) && self.nuisance == Nuisance::Lost {
            return Err(Error::new(
                "patworks:preprocessing:BackgroundSize",
                "BackgroundFit: its background is on the variables of the data, but a step before it (PCA, SpectralBandFeatures, ColumnTransformer or FeatureUnion) gives computed features. Put BackgroundFit before that step, or in one of its branches.",
            ));
        }
        Ok(())
    }

    /// A background that does not fit the columns here, with the reason when
    /// a step has cut them.
    pub fn background_was_cut(&self, mut error: Error) -> Error {
        let cut = matches!(&self.nuisance, Nuisance::Cut(cuts) if !cuts.is_empty());
        if cut
            && error.id == "patworks:preprocessing:BackgroundSize"
            && !error.message.ends_with("zeros.")
        {
            error.message.push_str(" The step before it changed the number of variables: give the background on those that are left.");
        }
        error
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
