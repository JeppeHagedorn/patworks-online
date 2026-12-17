//! A small JSON reader, enough for step specifications and reference
//! fixtures, so the core keeps no dependencies.
//!
//! Beyond RFC 8259 it accepts the `NaN`, `Infinity` and `-Infinity` tokens
//! that Python's `json` writes. Object keys keep their order; lookups by
//! `get_ci` ignore ASCII case, so a step can be written with PATworks'
//! option names (`PolyOrder`) or JavaScript's (`polyOrder`).

use crate::error::{Error, Result};

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("patworks:json:Invalid", message)
}

impl Value {
    /// Compact JSON text. Non-finite numbers are written as `null`.
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut String) {
        match self {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Number(v) if v.is_finite() => {
                // Shortest text that reads back to the same double.
                if v.fract() == 0.0 && v.abs() < 1e15 {
                    out.push_str(&format!("{}", *v as i64));
                } else {
                    out.push_str(&format!("{v:?}"));
                }
            }
            Value::Number(_) => out.push_str("null"),
            Value::String(s) => {
                out.push('"');
                for c in s.chars() {
                    match c {
                        '"' => out.push_str("\\\""),
                        '\\' => out.push_str("\\\\"),
                        '\n' => out.push_str("\\n"),
                        '\r' => out.push_str("\\r"),
                        '\t' => out.push_str("\\t"),
                        c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                        c => out.push(c),
                    }
                }
                out.push('"');
            }
            Value::Array(items) => {
                out.push('[');
                for (k, item) in items.iter().enumerate() {
                    if k > 0 {
                        out.push(',');
                    }
                    item.write(out);
                }
                out.push(']');
            }
            Value::Object(members) => {
                out.push('{');
                for (k, (key, value)) in members.iter().enumerate() {
                    if k > 0 {
                        out.push(',');
                    }
                    Value::String(key.clone()).write(out);
                    out.push(':');
                    value.write(out);
                }
                out.push('}');
            }
        }
    }

    pub fn parse(text: &str) -> Result<Value> {
        let mut parser = Parser {
            bytes: text.as_bytes(),
            at: 0,
            depth: 0,
        };
        parser.space();
        let value = parser.value()?;
        parser.space();
        if parser.at != parser.bytes.len() {
            return Err(invalid(format!(
                "Unexpected text after the JSON value at byte {}.",
                parser.at
            )));
        }
        Ok(value)
    }

    /// The member `key` of an object, ignoring ASCII case.
    pub fn get_ci(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Object(members) => members
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(key))
                .map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn members(&self) -> &[(String, Value)] {
        match self {
            Value::Object(members) => members,
            _ => &[],
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Value::Number(v) => Some(*v),
            Value::Null => Some(f64::NAN),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::String(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[Value]> {
        match self {
            Value::Array(items) => Some(items),
            _ => None,
        }
    }

    /// A flat numeric array (`null` read as NaN); a scalar is a 1-vector.
    pub fn as_f64_vec(&self) -> Option<Vec<f64>> {
        match self {
            Value::Array(items) => items.iter().map(Value::as_f64).collect(),
            Value::Number(v) => Some(vec![*v]),
            _ => None,
        }
    }

    /// Rows of numbers as a matrix; `None` if ragged or not numeric.
    pub fn as_rows(&self) -> Option<(usize, usize, Vec<f64>)> {
        let rows = self.as_array()?;
        let mut data = Vec::new();
        let mut cols = None;
        for row in rows {
            let values = row.as_f64_vec()?;
            if *cols.get_or_insert(values.len()) != values.len() {
                return None;
            }
            data.extend(values);
        }
        Some((rows.len(), cols.unwrap_or(0), data))
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    at: usize,
    depth: usize,
}

impl Parser<'_> {
    fn space(&mut self) {
        while self.at < self.bytes.len()
            && matches!(self.bytes[self.at], b' ' | b'\t' | b'\n' | b'\r')
        {
            self.at += 1;
        }
    }

    fn eat(&mut self, literal: &str) -> bool {
        if self.bytes[self.at..].starts_with(literal.as_bytes()) {
            self.at += literal.len();
            true
        } else {
            false
        }
    }

    fn value(&mut self) -> Result<Value> {
        self.depth += 1;
        if self.depth > 256 {
            return Err(invalid("JSON nested too deeply."));
        }
        let result = match self.bytes.get(self.at) {
            None => Err(invalid("Unexpected end of JSON.")),
            Some(b'{') => self.object(),
            Some(b'[') => self.array(),
            Some(b'"') => self.string().map(Value::String),
            Some(b't') if self.eat("true") => Ok(Value::Bool(true)),
            Some(b'f') if self.eat("false") => Ok(Value::Bool(false)),
            Some(b'n') if self.eat("null") => Ok(Value::Null),
            Some(b'N') if self.eat("NaN") => Ok(Value::Number(f64::NAN)),
            Some(b'I') if self.eat("Infinity") => Ok(Value::Number(f64::INFINITY)),
            Some(b'-') if self.eat("-Infinity") => Ok(Value::Number(f64::NEG_INFINITY)),
            Some(_) => self.number(),
        };
        self.depth -= 1;
        result
    }

    fn object(&mut self) -> Result<Value> {
        self.at += 1;
        let mut members = Vec::new();
        self.space();
        if self.eat("}") {
            return Ok(Value::Object(members));
        }
        loop {
            self.space();
            if self.bytes.get(self.at) != Some(&b'"') {
                return Err(invalid(format!("Expected a key at byte {}.", self.at)));
            }
            let key = self.string()?;
            self.space();
            if !self.eat(":") {
                return Err(invalid(format!("Expected ':' at byte {}.", self.at)));
            }
            self.space();
            let value = self.value()?;
            members.push((key, value));
            self.space();
            if self.eat(",") {
                continue;
            }
            if self.eat("}") {
                return Ok(Value::Object(members));
            }
            return Err(invalid(format!(
                "Expected ',' or '}}' at byte {}.",
                self.at
            )));
        }
    }

    fn array(&mut self) -> Result<Value> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if self.eat("]") {
            return Ok(Value::Array(items));
        }
        loop {
            self.space();
            items.push(self.value()?);
            self.space();
            if self.eat(",") {
                continue;
            }
            if self.eat("]") {
                return Ok(Value::Array(items));
            }
            return Err(invalid(format!("Expected ',' or ']' at byte {}.", self.at)));
        }
    }

    fn hex4(&mut self) -> Result<u32> {
        let digits = self
            .bytes
            .get(self.at..self.at + 4)
            .ok_or_else(|| invalid("Truncated \\u escape."))?;
        let text = std::str::from_utf8(digits).map_err(|_| invalid("Bad \\u escape."))?;
        let code = u32::from_str_radix(text, 16).map_err(|_| invalid("Bad \\u escape."))?;
        self.at += 4;
        Ok(code)
    }

    fn string(&mut self) -> Result<String> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while self.at < self.bytes.len()
                && self.bytes[self.at] != b'"'
                && self.bytes[self.at] != b'\\'
            {
                if self.bytes[self.at] < 0x20 {
                    return Err(invalid("Control character in a JSON string."));
                }
                self.at += 1;
            }
            out.push_str(
                std::str::from_utf8(&self.bytes[start..self.at])
                    .map_err(|_| invalid("Invalid UTF-8."))?,
            );
            match self.bytes.get(self.at) {
                None => return Err(invalid("Unterminated JSON string.")),
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                _ => {
                    self.at += 1;
                    let escape = *self
                        .bytes
                        .get(self.at)
                        .ok_or_else(|| invalid("Truncated escape."))?;
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let mut code = self.hex4()?;
                            if (0xD800..0xDC00).contains(&code) && self.eat("\\u") {
                                let low = self.hex4()?;
                                if (0xDC00..0xE000).contains(&low) {
                                    code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                }
                            }
                            out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                        }
                        _ => return Err(invalid("Unknown escape in a JSON string.")),
                    }
                }
            }
        }
    }

    fn number(&mut self) -> Result<Value> {
        let start = self.at;
        while self.at < self.bytes.len()
            && matches!(
                self.bytes[self.at],
                b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E'
            )
        {
            self.at += 1;
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).unwrap_or("");
        text.parse::<f64>()
            .map(Value::Number)
            .map_err(|_| invalid(format!("Unexpected text at byte {start}.")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_values_and_python_tokens() {
        let v = Value::parse(r#" {"a": [1, -2.5e3, null, NaN, Infinity, -Infinity], "B": {"s": "x\"\u00e9\ud83d\ude00"}, "t": true} "#).unwrap();
        let a = v.get_ci("A").unwrap().as_f64_vec().unwrap();
        assert_eq!(a[0], 1.0);
        assert_eq!(a[1], -2500.0);
        assert!(a[2].is_nan() && a[3].is_nan());
        assert_eq!(a[4], f64::INFINITY);
        assert_eq!(a[5], f64::NEG_INFINITY);
        assert_eq!(
            v.get_ci("b").unwrap().get_ci("S").unwrap().as_str(),
            Some("x\"é😀")
        );
        assert_eq!(v.get_ci("t").unwrap().as_bool(), Some(true));
    }

    #[test]
    fn writes_what_it_reads() {
        let text = r#"{"a":[1,-2.5,0.1,1e-300,null],"s":"q\"\\\n\u0001é","b":false,"o":{}}"#;
        let v = Value::parse(text).unwrap();
        assert_eq!(Value::parse(&v.to_json()).unwrap(), v);
        assert_eq!(Value::Number(0.1).to_json(), "0.1");
        assert_eq!(Value::Number(f64::NAN).to_json(), "null");
    }

    #[test]
    fn rejects_malformed_text() {
        for bad in [
            "",
            "{",
            "[1,]",
            "{\"a\" 1}",
            "[1] x",
            "\"abc",
            "tru",
            "[1 2]",
        ] {
            assert!(Value::parse(bad).is_err(), "{bad}");
        }
        let deep = "[".repeat(300) + &"]".repeat(300);
        assert!(Value::parse(&deep).is_err());
    }
}
