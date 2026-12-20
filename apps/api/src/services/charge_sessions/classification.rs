//! Pure charge-session classification: source and confidence labels, charger
//! type and network inference, grouping keys, and external alias parsing.

use chrono::{DateTime, Utc};

use super::{
    ChargeSessionSummaryPayload, CHARGE_SESSION_CONFIDENCE_API_ONLY,
    CHARGE_SESSION_CONFIDENCE_TELEMETRY, CHARGE_SESSION_CONFIDENCE_TELEMETRY_ENRICHED,
    CHARGE_SESSION_SOURCE_RIVIAN_API, CHARGE_SESSION_SOURCE_TELEMETRY,
    CHARGE_SESSION_SOURCE_TELEMETRY_AND_API,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalAliasKind {
    Cdrs,
    Txn,
    Vtxn,
    NetworkSession,
    Legacy,
    Unknown,
}

impl ExternalAliasKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ExternalAliasKind::Cdrs => "cdrs",
            ExternalAliasKind::Txn => "txn",
            ExternalAliasKind::Vtxn => "vtxn",
            ExternalAliasKind::NetworkSession => "network_session",
            ExternalAliasKind::Legacy => "legacy",
            ExternalAliasKind::Unknown => "unknown",
        }
    }

    pub(super) fn rank(self) -> i32 {
        match self {
            ExternalAliasKind::Cdrs => 0,
            ExternalAliasKind::Txn => 1,
            ExternalAliasKind::NetworkSession => 2,
            ExternalAliasKind::Vtxn => 3,
            ExternalAliasKind::Legacy => 4,
            ExternalAliasKind::Unknown => 5,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ChargeSessionExternalAlias {
    pub external_id: String,
    pub alias_kind: ExternalAliasKind,
    pub transaction_id_grouping_key: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub enum UnmatchedInsertPolicy {
    Never,
    Always,
    RecentOnly {
        now: DateTime<Utc>,
        lookback_days: i64,
    },
}

pub(super) fn summarize_source(existing: Option<&str>, has_api: bool) -> &'static str {
    if !has_api {
        return CHARGE_SESSION_SOURCE_TELEMETRY;
    }

    match existing {
        Some(CHARGE_SESSION_SOURCE_RIVIAN_API) => CHARGE_SESSION_SOURCE_RIVIAN_API,
        Some(CHARGE_SESSION_SOURCE_TELEMETRY_AND_API) => CHARGE_SESSION_SOURCE_TELEMETRY_AND_API,
        Some(CHARGE_SESSION_SOURCE_TELEMETRY) => CHARGE_SESSION_SOURCE_TELEMETRY_AND_API,
        Some(_) => CHARGE_SESSION_SOURCE_TELEMETRY_AND_API,
        None => CHARGE_SESSION_SOURCE_TELEMETRY_AND_API,
    }
}

pub fn confidence_for_source(source: &str) -> &'static str {
    match source {
        CHARGE_SESSION_SOURCE_RIVIAN_API => CHARGE_SESSION_CONFIDENCE_API_ONLY,
        CHARGE_SESSION_SOURCE_TELEMETRY_AND_API => CHARGE_SESSION_CONFIDENCE_TELEMETRY_ENRICHED,
        _ => CHARGE_SESSION_CONFIDENCE_TELEMETRY,
    }
}

/// A vendor name reduced to lowercase letters and digits, so "Electrify
/// America", "ELECTRIFY_AMERICA" and "ElectrifyAmerica" compare equal.
fn vendor_key(vendor: Option<&str>) -> Option<String> {
    let key: String = vendor?
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    (!key.is_empty()).then_some(key)
}

/// Networks Rivian bills for. Matched on the start of the vendor key, so
/// names such as "Rivian Adventure Network" and "Tesla Supercharger" count.
const PAID_NETWORK_PREFIXES: &[&str] = &[
    "rivian",
    "electrifyamerica",
    "electrifycanada",
    "evgo",
    "chargepoint",
    "tesla",
    "ionna",
];

/// Networks whose Rivian-billed sessions are DC fast charging. Rivian's own
/// Waypoints chargers are Level 2, so only the Adventure Network counts.
const DC_NETWORK_PREFIXES: &[&str] = &[
    "rivianadventure",
    "electrifyamerica",
    "electrifycanada",
    "evgo",
    "tesla",
    "ionna",
];

/// [`DC_NETWORK_PREFIXES`], plus a bare "Rivian" vendor, as a Postgres
/// pattern for a vendor key: the vendor lowercased with everything but
/// letters and digits removed, as in
/// `regexp_replace(lower(network_vendor), '[^a-z0-9]', '', 'g')`.
pub const DC_NETWORK_KEY_PATTERN: &str =
    "^(rivian$|rivianadventure|electrifyamerica|electrifycanada|evgo|tesla|ionna)";

pub fn infer_is_rivian_network(vendor: Option<&str>) -> Option<bool> {
    let key = vendor_key(vendor)?;
    Some(
        PAID_NETWORK_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix)),
    )
}

/// Rivian's charger types for DC fast charging, lowercased. Ownership matches
/// the stored type against these in SQL.
pub const DC_API_CHARGER_TYPES: &[&str] = &["dc", "dcfc", "ran15_dispenser", "supercharger"];

/// Rivian's charger types for AC charging, lowercased.
pub const AC_API_CHARGER_TYPES: &[&str] = &["wallbox", "ac", "level1", "level2", "j1772"];

/// The charger type Rivian's Parallax `charging.session.status` names in its
/// EVSE type (field 3): 1 on every AC session and 2 on every DC session seen
/// so far, including DC sessions whose average rate tapered low. Any other
/// value is unknown, so the caller falls back to its rate-based guess.
pub fn charger_type_from_evse(evse_type: Option<i32>) -> Option<&'static str> {
    match evse_type {
        Some(1) => Some("ac"),
        Some(2) => Some("dc"),
        _ => None,
    }
}

/// SQL for the charger type named by a stored `parallax_charger_status`
/// (`plug=..;display=..;evse=N`), or NULL. Same mapping as
/// [`charger_type_from_evse`]. Pass the column, qualified as the query needs.
#[macro_export]
macro_rules! evse_charger_type_sql {
    ($column:literal) => {
        concat!(
            "(CASE substring(",
            $column,
            " from 'evse=([0-9]+)') WHEN '1' THEN 'ac' WHEN '2' THEN 'dc' END)"
        )
    };
}

pub fn normalize_api_charger_type(value: Option<&str>) -> Option<&'static str> {
    let value = value?.trim().to_ascii_lowercase();
    if DC_API_CHARGER_TYPES.contains(&value.as_str()) {
        return Some("dc");
    }
    AC_API_CHARGER_TYPES
        .contains(&value.as_str())
        .then_some("ac")
}

pub fn infer_api_charger_type(vendor: Option<&str>, is_home: Option<bool>) -> Option<&'static str> {
    if is_home == Some(true) {
        return Some("ac");
    }

    let key = vendor_key(vendor)?;
    (key == "rivian"
        || DC_NETWORK_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix)))
    .then_some("dc")
}

pub fn normalize_grouping_key(raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }

    let mut pieces = raw
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect::<Vec<_>>();
    if pieces.is_empty() {
        return None;
    }
    pieces.sort_unstable();
    pieces.dedup();
    Some(pieces.join(","))
}

fn parse_data_source_alias(data_source: &str) -> Option<(ExternalAliasKind, String)> {
    let mut parts = data_source.splitn(2, ':');
    let prefix = parts.next()?.trim();
    let external_id = parts.next()?.trim();
    if external_id.is_empty() {
        return None;
    }

    let kind = match prefix {
        "CDRS" => ExternalAliasKind::Cdrs,
        "TXN" => ExternalAliasKind::Txn,
        "VTXN" => ExternalAliasKind::Vtxn,
        _ => ExternalAliasKind::Unknown,
    };
    Some((kind, external_id.to_string()))
}

pub(super) fn infer_alias_kind_from_id(external_id: &str) -> ExternalAliasKind {
    if external_id.starts_with("USCPI") {
        ExternalAliasKind::NetworkSession
    } else {
        ExternalAliasKind::Legacy
    }
}

pub fn parse_summary_aliases(
    summary: &ChargeSessionSummaryPayload,
) -> Vec<ChargeSessionExternalAlias> {
    let grouping_key = normalize_grouping_key(
        summary
            .meta
            .as_ref()
            .and_then(|meta| meta.transaction_id_grouping_key.as_deref()),
    );
    let mut aliases = Vec::<ChargeSessionExternalAlias>::new();

    if let Some(data_sources) = summary
        .meta
        .as_ref()
        .and_then(|meta| meta.data_sources.as_ref())
    {
        for data_source in data_sources {
            if let Some((alias_kind, external_id)) = parse_data_source_alias(data_source) {
                aliases.push(ChargeSessionExternalAlias {
                    external_id,
                    alias_kind,
                    transaction_id_grouping_key: grouping_key.clone(),
                });
            }
        }
    }

    if let Some(transaction_id) = summary.transaction_id.as_ref().map(|value| value.trim()) {
        if !transaction_id.is_empty()
            && !aliases
                .iter()
                .any(|alias| alias.external_id == transaction_id)
        {
            aliases.push(ChargeSessionExternalAlias {
                external_id: transaction_id.to_string(),
                alias_kind: infer_alias_kind_from_id(transaction_id),
                transaction_id_grouping_key: grouping_key.clone(),
            });
        }
    }

    aliases.sort_by(|left, right| {
        left.alias_kind
            .rank()
            .cmp(&right.alias_kind.rank())
            .then_with(|| left.external_id.cmp(&right.external_id))
    });
    aliases.dedup_by(|left, right| left.external_id == right.external_id);
    aliases
}

pub fn preferred_external_alias(
    aliases: &[ChargeSessionExternalAlias],
) -> Option<&ChargeSessionExternalAlias> {
    aliases
        .iter()
        .min_by(|left, right| left.alias_kind.rank().cmp(&right.alias_kind.rank()))
}

pub(super) fn should_insert_unmatched_session(
    policy: UnmatchedInsertPolicy,
    started_at: Option<DateTime<Utc>>,
) -> bool {
    match policy {
        UnmatchedInsertPolicy::Never => false,
        UnmatchedInsertPolicy::Always => started_at.is_some(),
        UnmatchedInsertPolicy::RecentOnly { now, lookback_days } => {
            started_at.is_some_and(|start| start >= now - chrono::Duration::days(lookback_days))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{infer_api_charger_type, DC_NETWORK_KEY_PATTERN, DC_NETWORK_PREFIXES};

    #[test]
    fn the_sql_dc_pattern_matches_the_dc_networks() {
        assert_eq!(
            DC_NETWORK_KEY_PATTERN,
            format!("^(rivian$|{})", DC_NETWORK_PREFIXES.join("|")),
            "keep the SQL pattern in step with DC_NETWORK_PREFIXES"
        );
        // The pattern's bare-"rivian" case is the one infer_api_charger_type
        // treats as DC; Waypoints is not.
        assert_eq!(infer_api_charger_type(Some("Rivian"), None), Some("dc"));
        assert_eq!(infer_api_charger_type(Some("Rivian Waypoints"), None), None);
    }
}
