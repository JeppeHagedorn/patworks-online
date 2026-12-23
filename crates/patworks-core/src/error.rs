//! Errors carry the PATworks error identifier (`patworks:<area>:<Reason>`)
//! so that a caller porting MATLAB code can match on the same names.

use std::fmt;

/// What went wrong, behind one pointer: every `Result` of the crate is no wider
/// than its value needs, which saves 6 % of the start module and 4 % of the
/// extras. The fields are those of [`Fault`].
#[derive(Debug, Clone, PartialEq)]
pub struct Error(Box<Fault>);

/// The fields of an [`Error`].
#[derive(Debug, Clone, PartialEq)]
pub struct Fault {
    /// PATworks-style identifier, e.g. `patworks:regression:TooManyComponents`.
    pub id: &'static str,
    pub message: String,
    /// The row at fault, 0-based among the rows given to the function that
    /// failed, for a caller that names rows by id. The message holds the
    /// same number; [`Error::remap_rows`] keeps the two together.
    pub row: Option<usize>,
}

/// How a message numbers a row: "row 3 (0-based)".
const ROW: &str = "row ";
const MARK: &str = " (0-based)";

impl Error {
    pub fn new(id: &'static str, message: impl Into<String>) -> Self {
        Self(Box::new(Fault {
            id,
            message: message.into(),
            row: None,
        }))
    }

    /// This error, about row `row` (0-based).
    pub fn at_row(mut self, row: usize) -> Self {
        self.row = Some(row);
        self
    }

    /// An error raised on the rows `rows` of some data, about the row of the
    /// whole data: in `row` and in the message ("row 3 (0-based)", or
    /// PATworks' 1-based "sample 4" and "Row 4"). An error without `row` is
    /// read from its message ("row 3 (0-based)", "Row 3 (0-based)"), and gets it.
    pub fn remap_rows(mut self, rows: &[usize]) -> Self {
        let marked = self.marked_row();
        let Some(local) = self.row.or(marked.as_ref().map(|m| m.0)) else {
            return self;
        };
        let Some(&global) = rows.get(local) else { return self };
        // The digits of the row in the message, and the number of its first row.
        let place = marked
            .filter(|m| m.0 == local)
            .map(|(_, digits)| (digits, 0))
            .or_else(|| {
                let one_based = (local + 1).to_string();
                ["sample ", "Row "].into_iter().find_map(|word| {
                    let start = self.message.find(&format!("{word}{one_based} "))? + word.len();
                    Some((start..start + one_based.len(), 1))
                })
            });
        if let Some((digits, base)) = place {
            self.message.replace_range(digits, &(global + base).to_string());
        }
        self.row = Some(global);
        self
    }

    /// The first "row 3 (0-based)" of the message, in either case of its first
    /// letter: the number and where its digits stand. "fold 3 (0-based)" is none.
    fn marked_row(&self) -> Option<(usize, std::ops::Range<usize>)> {
        self.message.match_indices(MARK).find_map(|(end, _)| {
            let start = self.message[..end].trim_end_matches(|c: char| c.is_ascii_digit()).len();
            let word = self.message.get(start.checked_sub(ROW.len())?..start)?;
            let row = self.message[start..end].parse().ok()?;
            word.eq_ignore_ascii_case(ROW).then_some((row, start..end))
        })
    }

    /// An error raised on the query spectra of a method that also has
    /// calibration spectra. "row 3 (0-based)" means a calibration row to a
    /// caller, so the message says "query row 3 (counted from 0)", or that it
    /// is about the query spectra, and `row` is empty.
    pub fn in_query(mut self) -> Self {
        match self.marked_row() {
            Some((row, digits)) => {
                let whole = digits.start - ROW.len()..digits.end + MARK.len();
                self.message.replace_range(whole, &format!("query row {row} (counted from 0)"));
            }
            None => self.message.insert_str(0, "In the query spectra: "),
        }
        self.row = None;
        self
    }
}

impl std::ops::Deref for Error {
    type Target = Fault;
    fn deref(&self) -> &Fault {
        &self.0
    }
}

impl std::ops::DerefMut for Error {
    fn deref_mut(&mut self) -> &mut Fault {
        &mut self.0
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.message, self.id)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_error_is_one_pointer() {
        let pointer = std::mem::size_of::<usize>();
        assert_eq!(std::mem::size_of::<Error>(), pointer);
        assert_eq!(std::mem::size_of::<Result<()>>(), pointer);
    }

    #[test]
    fn a_row_is_renamed_as_data_and_in_the_text() {
        let rows = [4usize, 7, 11];
        for (error, text) in [
            (Error::new("a", "SNV is undefined: row 2 (0-based).").at_row(2), "SNV is undefined: row 11 (0-based)."),
            (Error::new("a", "SNV is undefined: row 2 (0-based)."), "SNV is undefined: row 11 (0-based)."),
            (Error::new("a", "Row 2 (0-based) has no value."), "Row 11 (0-based) has no value."),
            (Error::new("a", "Row 2 (0-based) has no value.").at_row(2), "Row 11 (0-based) has no value."),
            (Error::new("a", "Fold 1 (0-based): row 2 (0-based)."), "Fold 1 (0-based): row 11 (0-based)."),
            (Error::new("a", "Calibration sample 3 has no value.").at_row(2), "Calibration sample 12 has no value."),
            (Error::new("a", "Row 3 has no value.").at_row(2), "Row 12 has no value."),
        ] {
            let moved = error.remap_rows(&rows);
            assert_eq!((moved.message.as_str(), moved.row), (text, Some(11)));
        }
        let plain = Error::new("a", "Row 3 has no value.");
        assert_eq!(plain.clone().remap_rows(&rows), plain);
        let outside = Error::new("a", "x: row 5 (0-based)").at_row(5);
        assert_eq!(outside.clone().remap_rows(&rows), outside);
    }

    #[test]
    fn a_query_row_is_not_a_calibration_row() {
        for (text, marked) in [
            ("SNV is undefined: row 12 (0-based).", "SNV is undefined: query row 12 (counted from 0)."),
            ("Row 3 (0-based) has no value.", "query row 3 (counted from 0) has no value."),
            ("Row 4 has no value.", "In the query spectra: Row 4 has no value."),
            ("fold 2 (0-based)", "In the query spectra: fold 2 (0-based)"),
        ] {
            let error = Error::new("a", text).at_row(3).in_query();
            assert_eq!((error.message.as_str(), error.row), (marked, None));
        }
    }
}
