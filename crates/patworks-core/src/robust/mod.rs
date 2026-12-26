//! Robust latent models, whose fit rests on the samples that agree with one
//! another. Port of `+patworks/+internal/+robust` and of the classes on it.
//!
//! | File | What |
//! |---|---|
//! | [`mcd`] | the minimum covariance determinant: `uniMCD`, `fastMCD`, `mcdConsistency`, `mahalanobis` |
//! | [`span`] | orthogonal distances, their rounding level, exact spans: `orthogonalSpan`, `consistentSpan`, `orthogonalDistance` |
//! | [`robpca`] | ROBPCA (`robpca`, `orthogonalRefinement`) and `patworks.decomposition.RobustPCA` |
//! | [`rsimpls`] | RSIMPLS (`rsimpls`), `patworks.regression.RobustPLS`, and its part of `sampleDiagnostics` (`robustStatistics`, `robustArchetypes`) |
//! | [`path`] | Q and T² of both models with their first 1, 2, ... components: their part of `latentDiagnostics` |

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

pub mod mcd;
pub mod path;
pub mod robpca;
pub mod rsimpls;
pub mod span;

pub use robpca::{RobustPca, RobustPcaOptions};
pub use rsimpls::{RobustPls, RobustPlsOptions};
