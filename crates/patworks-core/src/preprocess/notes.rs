//! What a step has to say of the rows it was given: PATworks' warnings of a
//! divisor that is zero (`ZeroRobustSpread`, `ZeroPeakFactor`,
//! `ZeroBandFactor`), of variables without a scale (`ConstantFeatures`) and of
//! values that no intensity has (`NonPhysicalInput`). The numbers are what
//! they were; the steps only say it, and only to who listens ([`heard`]): the
//! bindings that fit or apply a chain. A cross-validation inside the engine
//! does not. (Text throughout: the start module holds this too.)

use std::cell::Cell;

thread_local! {
    static NOTES: Cell<Option<String>> = const { Cell::new(None) };
}

/// `run`, and what the steps in it had to say, in their order: JSON objects
/// `{"text", "rows"}` with commas between them, "" for nothing. `{}` in a text
/// is where the names of its rows belong (0-based, of the rows that the chain
/// was given); one about variables has no rows.
pub fn heard<T>(run: impl FnOnce() -> T) -> (T, String) {
    NOTES.set(Some(String::new()));
    let out = run();
    (out, NOTES.take().unwrap_or_default())
}

/// Say `text`, which has no quotation mark, of `rows`, or of variables.
pub(crate) fn say(rows: &[usize], text: &str) {
    if let Some(mut notes) = NOTES.take() {
        if !notes.is_empty() {
            notes.push(',');
        }
        notes.push_str(&format!("{{\"text\":\"{text}\",\"rows\":{rows:?}}}"));
        NOTES.set(Some(notes));
    }
}
