//! The documented import file format, `riviamigo.history.v1`.
//!
//! CSV: a header row `timestamp,metric,value` with an optional `unit` column,
//! then one sample per line. JSON: `{"format": "riviamigo.history.v1",
//! "samples": [{"ts", "metric", "value", "unit"?}]}`. Metric ids and units
//! come from the catalog. A bad line is reported and skipped; the rest of the
//! file still imports.

use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use super::catalog::{self, MetricDef, FILE_FORMAT};
use super::normalize::{normalize, Raw};
use super::rows::Sample;

/// Uploads larger than this are refused before parsing.
pub const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
/// More samples than this in one file are refused.
pub const MAX_SAMPLES: usize = 5_000_000;
/// How many rejected lines are described back to the caller.
pub const MAX_REPORTED_ERRORS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileFormat {
    Csv,
    Json,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LineError {
    /// 1-based CSV line, or 1-based position in the JSON `samples` array.
    pub line: usize,
    pub message: String,
}

/// What reading a file found, apart from the samples themselves.
#[derive(Debug, Default, Clone)]
pub struct FileStats {
    /// Data lines (CSV) or array entries (JSON) read.
    pub read: usize,
    pub rejected: usize,
    /// Samples of metrics the caller did not select, or empty values.
    pub ignored: usize,
    pub errors: Vec<LineError>,
}

/// A whole file parsed into memory. Imports stream with [`parse_each`]
/// instead; this is for tests and small callers.
#[derive(Debug, Default)]
pub struct ParsedFile {
    pub samples: Vec<Sample>,
    pub read: usize,
    pub rejected: usize,
    pub ignored: usize,
    pub errors: Vec<LineError>,
}

struct Reader<'a> {
    stats: FileStats,
    selected: &'a [&'static MetricDef],
    sink: &'a mut dyn FnMut(Sample),
}

impl Reader<'_> {
    fn reject(&mut self, line: usize, message: String) {
        self.stats.rejected += 1;
        if self.stats.errors.len() < MAX_REPORTED_ERRORS {
            self.stats.errors.push(LineError { line, message });
        }
    }

    /// Count one more data line; `Err` once the file has too many.
    fn next_line(&mut self) -> Result<(), String> {
        self.stats.read += 1;
        if self.stats.read > MAX_SAMPLES {
            return Err(format!("the file has more than {MAX_SAMPLES} samples"));
        }
        Ok(())
    }

    fn accept(&mut self, line: usize, ts: &str, metric: &str, value: Raw<'_>, unit: Option<&str>) {
        let Some(def) = catalog::metric(metric.trim()) else {
            self.reject(line, format!("unknown metric `{}`", metric.trim()));
            return;
        };
        if !self.selected.iter().any(|picked| picked.id == def.id) {
            self.stats.ignored += 1;
            return;
        }
        let ts = match parse_timestamp(ts) {
            Ok(ts) => ts,
            Err(message) => return self.reject(line, message),
        };
        match normalize(def, value, unit) {
            Ok(Some(value)) => (self.sink)(Sample {
                ts,
                metric: def.id,
                value,
            }),
            Ok(None) => self.stats.ignored += 1,
            Err(message) => self.reject(line, message),
        }
    }
}

/// Parse an import file into memory. `selected` limits which metrics are
/// kept.
pub fn parse(
    format: FileFormat,
    body: &[u8],
    selected: &[&'static MetricDef],
) -> Result<ParsedFile, String> {
    let mut samples = Vec::new();
    let stats = parse_each(format, body, selected, &mut |sample| samples.push(sample))?;
    Ok(ParsedFile {
        samples,
        read: stats.read,
        rejected: stats.rejected,
        ignored: stats.ignored,
        errors: stats.errors,
    })
}

/// Parse an import file, handing each accepted sample to `sink` as it is
/// read, so neither the samples nor (for JSON) the document are held in
/// memory. `selected` limits which metrics are kept. A file that cannot be
/// read at all is an `Err`, after `sink` may already have seen samples.
pub fn parse_each(
    format: FileFormat,
    body: &[u8],
    selected: &[&'static MetricDef],
    sink: &mut dyn FnMut(Sample),
) -> Result<FileStats, String> {
    if body.len() > MAX_FILE_BYTES {
        return Err("the file is larger than 64 MiB".into());
    }
    let text = std::str::from_utf8(body).map_err(|_| "the file is not UTF-8 text".to_string())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut reader = Reader {
        stats: FileStats::default(),
        selected,
        sink,
    };
    match format {
        FileFormat::Csv => parse_csv(text, &mut reader)?,
        FileFormat::Json => parse_json(text, &mut reader)?,
    }
    Ok(reader.stats)
}

fn parse_csv(text: &str, reader: &mut Reader<'_>) -> Result<(), String> {
    let mut lines = text
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty());
    let (_, header) = lines.next().ok_or("the file is empty")?;
    let header: Vec<String> = split_csv_line(header)
        .map_err(|message| format!("header: {message}"))?
        .into_iter()
        .map(|name| name.trim().to_ascii_lowercase())
        .collect();
    let column = |names: &[&str]| {
        header
            .iter()
            .position(|name| names.contains(&name.as_str()))
    };
    let ts_col =
        column(&["timestamp", "ts", "time"]).ok_or("the header needs a `timestamp` column")?;
    let metric_col = column(&["metric"]).ok_or("the header needs a `metric` column")?;
    let value_col = column(&["value"]).ok_or("the header needs a `value` column")?;
    let unit_col = column(&["unit"]);

    for (index, line) in lines {
        let number = index + 1;
        reader.next_line()?;
        let fields = match split_csv_line(line) {
            Ok(fields) => fields,
            Err(message) => {
                reader.reject(number, message);
                continue;
            }
        };
        let field = |col: usize| fields.get(col).map(String::as_str);
        let (Some(ts), Some(metric), Some(value)) =
            (field(ts_col), field(metric_col), field(value_col))
        else {
            reader.reject(number, "the line has too few columns".into());
            continue;
        };
        let unit = unit_col
            .and_then(field)
            .filter(|unit| !unit.trim().is_empty());
        reader.accept(number, ts, metric, Raw::Text(value), unit);
    }
    Ok(())
}

/// Split one CSV line, honouring double-quoted fields with `""` escapes.
fn split_csv_line(line: &str) -> Result<Vec<String>, String> {
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut chars = line.trim_end_matches('\r').chars().peekable();
    let mut quoted = false;
    while let Some(ch) = chars.next() {
        match (quoted, ch) {
            (true, '"') if chars.peek() == Some(&'"') => {
                chars.next();
                field.push('"');
            }
            (true, '"') => quoted = false,
            (true, _) => field.push(ch),
            (false, '"') if field.trim().is_empty() => {
                field.clear();
                quoted = true;
            }
            (false, ',') => fields.push(std::mem::take(&mut field)),
            (false, _) => field.push(ch),
        }
    }
    if quoted {
        return Err("a quoted field is not closed".into());
    }
    fields.push(field);
    Ok(fields)
}

/// Read the JSON document as a stream: the `samples` array is walked one
/// entry at a time and each entry is dropped once it is read.
fn parse_json(text: &str, reader: &mut Reader<'_>) -> Result<(), String> {
    use serde::de::Deserializer as _;
    let mut deserializer = serde_json::Deserializer::from_str(text);
    let mut limit = None;
    let format = (&mut deserializer)
        .deserialize_map(JsonFile {
            reader,
            limit: &mut limit,
        })
        .and_then(|format| deserializer.end().map(|()| format));
    if let Some(limit) = limit {
        return Err(limit);
    }
    let format = format.map_err(|error| format!("the JSON does not match the format: {error}"))?;
    if let Some(format) = format.as_deref() {
        if format != FILE_FORMAT {
            return Err(format!(
                "unsupported format `{format}`; expected `{FILE_FORMAT}`"
            ));
        }
    }
    Ok(())
}

/// The top-level object: `format` (optional) and `samples` (required).
struct JsonFile<'r, 'a> {
    reader: &'r mut Reader<'a>,
    /// Set when the file has too many samples, to report that and not a JSON
    /// error.
    limit: &'r mut Option<String>,
}

impl<'de> serde::de::Visitor<'de> for JsonFile<'_, '_> {
    type Value = Option<String>;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("an object with a `samples` array")
    }

    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut format = None;
        let mut samples = false;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "format" => format = map.next_value::<Option<String>>()?,
                "samples" => {
                    map.next_value_seed(JsonSamples {
                        reader: &mut *self.reader,
                        limit: &mut *self.limit,
                    })?;
                    samples = true;
                }
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                }
            }
        }
        if !samples {
            return Err(serde::de::Error::missing_field("samples"));
        }
        Ok(format)
    }
}

struct JsonSamples<'r, 'a> {
    reader: &'r mut Reader<'a>,
    limit: &'r mut Option<String>,
}

impl<'de> serde::de::DeserializeSeed<'de> for JsonSamples<'_, '_> {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> serde::de::Visitor<'de> for JsonSamples<'_, '_> {
    type Value = ();

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("an array of samples")
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let mut index = 0;
        while let Some(entry) = seq.next_element::<serde_json::Value>()? {
            index += 1;
            if let Err(message) = self.reader.next_line() {
                *self.limit = Some(message.clone());
                return Err(serde::de::Error::custom(message));
            }
            json_entry(self.reader, index, &entry);
        }
        Ok(())
    }
}

fn json_entry(reader: &mut Reader<'_>, number: usize, entry: &serde_json::Value) {
    let Some(object) = entry.as_object() else {
        reader.reject(number, "a sample must be an object".into());
        return;
    };
    let ts = match object.get("ts").or_else(|| object.get("timestamp")) {
        Some(serde_json::Value::String(ts)) => ts.clone(),
        Some(serde_json::Value::Number(ts)) => ts.to_string(),
        _ => {
            reader.reject(number, "a sample needs `ts`".into());
            return;
        }
    };
    let Some(metric) = object.get("metric").and_then(|metric| metric.as_str()) else {
        reader.reject(number, "a sample needs `metric`".into());
        return;
    };
    let value = match object.get("value") {
        Some(serde_json::Value::Number(value)) => match value.as_f64() {
            Some(value) => Raw::Number(value),
            None => {
                reader.reject(number, "the value is not a number".into());
                return;
            }
        },
        Some(serde_json::Value::Bool(value)) => Raw::Bool(*value),
        Some(serde_json::Value::String(value)) => Raw::Text(value),
        Some(serde_json::Value::Null) | None => {
            reader.stats.ignored += 1;
            return;
        }
        Some(_) => {
            reader.reject(number, "the value must be a number, text or boolean".into());
            return;
        }
    };
    let unit = object.get("unit").and_then(|unit| unit.as_str());
    reader.accept(number, &ts, metric, value, unit);
}

/// The earliest timestamp an import accepts. No Rivian reported data before.
pub fn earliest_allowed() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2018, 1, 1, 0, 0, 0).unwrap()
}

/// RFC 3339 (with an offset), `YYYY-MM-DD HH:MM:SS` with an offset, or Unix
/// epoch seconds or milliseconds. Times without an offset are refused because
/// their time zone is unknown.
pub fn parse_timestamp(raw: &str) -> Result<DateTime<Utc>, String> {
    let raw = raw.trim();
    let parsed = if let Ok(epoch) = raw.parse::<f64>() {
        if !epoch.is_finite() || epoch < 0.0 {
            return Err(format!("`{raw}` is not a valid time"));
        }
        // Values past 10^11 seconds (year 5138) must be milliseconds.
        let millis = if epoch >= 1e11 {
            epoch
        } else {
            epoch * 1_000.0
        };
        Utc.timestamp_millis_opt(millis.round() as i64)
            .single()
            .ok_or_else(|| format!("`{raw}` is not a valid time"))?
    } else if let Ok(ts) = DateTime::parse_from_rfc3339(raw) {
        ts.with_timezone(&Utc)
    } else if let Ok(ts) = DateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%.f%:z") {
        ts.with_timezone(&Utc)
    } else if NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%.f").is_ok()
        || NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%.f").is_ok()
    {
        return Err(format!(
            "`{raw}` has no time zone; add Z or an offset such as +00:00"
        ));
    } else {
        return Err(format!("`{raw}` is not a valid time"));
    };
    if parsed < earliest_allowed() || parsed > Utc::now() + chrono::Duration::days(1) {
        return Err(format!("`{raw}` is outside the supported time range"));
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::history_import::normalize::Value;

    fn all() -> Vec<&'static MetricDef> {
        catalog::METRICS.iter().collect()
    }

    #[test]
    fn parses_csv_with_units_quotes_and_bad_lines() {
        let csv = "timestamp,metric,value,unit\n\
                   2025-02-01T10:00:00Z,battery_level,81,%\n\
                   2025-02-01T10:00:00Z,odometer_miles,16093.44,km\n\
                   \"2025-02-01 10:05:00+00:00\",tire_fl_psi,\"2.9\",bar\n\
                   2025-02-01T10:06:00Z,battery_level,unavailable,\n\
                   2025-02-01T10:07:00,battery_level,80,\n\
                   2025-02-01T10:08:00Z,warp_speed,9,\n\
                   1738404600,battery_level,79,\n";
        let parsed = parse(FileFormat::Csv, csv.as_bytes(), &all()).unwrap();
        assert_eq!(parsed.read, 7);
        assert_eq!(parsed.samples.len(), 4);
        assert_eq!(parsed.ignored, 1);
        assert_eq!(parsed.rejected, 2);
        assert_eq!(parsed.errors[0].line, 6);
        assert!(parsed.errors[0].message.contains("time zone"));
        assert_eq!(parsed.errors[1].line, 7);
        match &parsed.samples[1].value {
            Value::Number(miles) => assert!((miles - 10_000.0).abs() < 1e-6),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn csv_header_needs_the_required_columns() {
        let err = parse(FileFormat::Csv, b"time,value\n", &all()).unwrap_err();
        assert!(err.contains("metric"));
        assert!(parse(FileFormat::Csv, b"", &all()).is_err());
    }

    #[test]
    fn parses_json_samples_with_mixed_value_types() {
        let json = r#"{"format":"riviamigo.history.v1","samples":[
            {"ts":"2025-02-01T10:00:00Z","metric":"battery_level","value":81},
            {"ts":1738404000000,"metric":"door_front_left_closed","value":true},
            {"ts":"2025-02-01T10:00:00Z","metric":"power_state","value":"sleep"},
            {"ts":"2025-02-01T10:00:00Z","metric":"battery_level","value":null},
            {"metric":"battery_level","value":1},
            "nope"
        ]}"#;
        let parsed = parse(FileFormat::Json, json.as_bytes(), &all()).unwrap();
        assert_eq!(parsed.samples.len(), 3);
        assert_eq!(parsed.ignored, 1);
        assert_eq!(parsed.rejected, 2);
        assert_eq!(parsed.samples[1].value, Value::Bool(true));
    }

    #[test]
    fn json_rejects_another_format() {
        let err = parse(FileFormat::Json, br#"{"format":"x","samples":[]}"#, &all()).unwrap_err();
        assert!(err.contains("unsupported format"));
    }

    #[test]
    fn unselected_metrics_are_ignored_not_rejected() {
        let selected = vec![catalog::metric("odometer_miles").unwrap()];
        let csv = "timestamp,metric,value\n2025-02-01T10:00:00Z,battery_level,81\n";
        let parsed = parse(FileFormat::Csv, csv.as_bytes(), &selected).unwrap();
        assert_eq!(parsed.ignored, 1);
        assert_eq!(parsed.rejected, 0);
    }

    #[test]
    fn timestamps_accept_epochs_and_refuse_odd_ranges() {
        let seconds = parse_timestamp("1738404000").unwrap();
        let millis = parse_timestamp("1738404000000").unwrap();
        assert_eq!(seconds, millis);
        assert!(parse_timestamp("2010-01-01T00:00:00Z").is_err());
        assert!(parse_timestamp("next tuesday").is_err());
    }
}
