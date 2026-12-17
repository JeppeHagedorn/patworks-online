//! Chemometric kernels ported from PATworks (MATLAB) to dependency-free Rust.
//!
//! Conventions follow PATworks: samples in rows, variables in columns. Indices
//! are 0-based here (PATworks is 1-based); fold ids are 0-based too.
//!
//! | Module    | PATworks source                                             |
//! |-----------|-------------------------------------------------------------|
//! | [`snv`]   | `+patworks/+preprocessing/SNV.m`                            |
//! | [`pls`]   | `+patworks/+regression/PLS.m`, `+internal/fitIKPLS.m`       |
//! | [`pls2`]  | `PLS.m` for q >= 1 responses, IKPLS algorithms 1 and 2      |
//! | [`pca`]   | `+patworks/+decomposition/PCA.m` (Solver="full")            |
//! | [`splits`]| `+patworks/+modelSelection/makeSplits.m`                    |
//! | [`cv`]    | `plsPathSearch` with `Aggregation="pooled"`                 |
//! | [`metrics`]| `+patworks/+metrics/{rmse,r2}.m`                           |

pub mod cv;
pub mod error;
pub mod json;
pub mod lstsq;
pub mod matrix;
pub mod mbsd;
pub mod metrics;
pub mod pca;
pub mod pipeline;
pub mod pls;
pub mod pls2;
pub mod preprocess;
pub mod snv;
pub mod splits;
pub mod svd;
pub mod topsvd;

pub use cv::{cross_validate_pls, CvResult};
pub use error::{Error, Result};
pub use matrix::Mat;
pub use pca::Pca;
pub use pls::Pls;
pub use pls2::{Pls2, Pls2Options};
pub use snv::snv;
pub use splits::{make_fold_ids, SplitMethod};
