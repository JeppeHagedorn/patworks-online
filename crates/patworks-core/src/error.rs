//! Errors carry the PATworks error identifier (`patworks:<area>:<Reason>`)
//! so that a caller porting MATLAB code can match on the same names.

use std::fmt;

#[derive(Debug, Clone, PartialEq)]
pub struct Error {
    /// PATworks-style identifier, e.g. `patworks:regression:TooManyComponents`.
    pub id: &'static str,
    pub message: String,
}

impl Error {
    pub fn new(id: &'static str, message: impl Into<String>) -> Self {
        Self {
            id,
            message: message.into(),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.message, self.id)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
