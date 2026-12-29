//! Monthly regular and premium gasoline prices: the EIA series, its response
//! parser, and the refresh that stores them for the ownership cost ledger.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, NaiveDate, Utc};
use reqwest::Url;
use serde::Serialize;
use sqlx::PgPool;

use crate::{
    errors::AppError,
    services::{
        external_connections as connections,
        outbound::{outbound_client_for_url, read_response_limited, riviamigo_user_agent},
    },
};

/// Shared, rate-limited key that api.data.gov publishes for evaluation. One
/// daily request stays far inside its allowance; an administrator can store
/// their own free EIA key on the connection instead.
const EIA_DEMO_KEY: &str = "DEMO_KEY";
pub(super) const EIA_REGULAR_SERIES: &str = "EMM_EPMR_PTE_NUS_DPG";
pub(super) const EIA_PREMIUM_SERIES: &str = "EMM_EPMP_PTE_NUS_DPG";
const FUEL_PRICE_START: &str = "2012-01";
const FUEL_PRICE_REFRESH_INTERVAL: Duration = Duration::hours(24);
/// After any attempt, successful or not, wait before contacting the provider
/// again so a failing provider is not retried on every page load.
const FUEL_PRICE_RETRY_INTERVAL: Duration = Duration::hours(6);
/// The refresh runs after the response is sent, so it can wait longer than a
/// page would: EIA's API is often slow to answer the full monthly series. Set
/// on the request itself, because the shared outbound client stops every
/// request at 20 s.
pub(super) const FUEL_PRICE_FETCH_TIMEOUT: StdDuration = StdDuration::from_secs(45);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FuelPriceMonth {
    pub month: NaiveDate,
    pub regular_usd: Option<f64>,
    pub premium_usd: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FuelPrices {
    /// Whether the fuel-price connection may contact its provider.
    pub connection_enabled: bool,
    pub months: Vec<FuelPriceMonth>,
    pub last_updated_at: Option<DateTime<Utc>>,
    /// True when the most recent refresh attempt failed and stored months are
    /// being served instead.
    pub refresh_failed: bool,
    /// True when this request started a refresh in the background. The stored
    /// months are served now; a later request returns the refreshed ones, or
    /// `refresh_failed` if the provider did not answer.
    pub refresh_pending: bool,
}

/// Set while a background refresh runs in this process. Only the request that
/// sets it may start a download, and requests made meanwhile report the
/// refresh as pending instead of reading the previous attempt's error as this
/// one's.
static REFRESH_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// Clears [`REFRESH_IN_FLIGHT`] when the refresh ends, even by a panic.
pub(super) struct InFlightGuard;

/// Takes this process's single refresh slot, or returns None while another
/// refresh holds it. Until anything is stored, a recorded attempt never holds
/// back the first download (see [`refresh_decision`]), so without the slot a
/// page polling every few seconds would start a new download on each poll.
pub(super) fn take_refresh_slot() -> Option<InFlightGuard> {
    REFRESH_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .ok()
        .map(|_| InFlightGuard)
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        REFRESH_IN_FLIGHT.store(false, Ordering::Release);
    }
}

/// What a request learned about the stored series before serving it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RefreshState {
    connection_enabled: bool,
    refresh_failed: bool,
    refresh_pending: bool,
}

impl RefreshState {
    const DISABLED: Self = Self {
        connection_enabled: false,
        refresh_failed: false,
        refresh_pending: false,
    };

    fn serving(refresh_failed: bool) -> Self {
        if REFRESH_IN_FLIGHT.load(Ordering::Acquire) {
            return Self {
                connection_enabled: true,
                refresh_failed: false,
                refresh_pending: true,
            };
        }
        Self {
            connection_enabled: true,
            refresh_failed,
            refresh_pending: false,
        }
    }
}

/// Build the EIA v2 request for the two national retail gasoline series.
pub fn fuel_price_endpoint(api_key: Option<&str>, length: u32) -> Result<Url, AppError> {
    let mut url = Url::parse(connections::FUEL_PRICES_BASE_URL)
        .and_then(|base| base.join("v2/petroleum/pri/gnd/data/"))
        .map_err(|_| AppError::Validation("fuel price endpoint is invalid".into()))?;
    url.query_pairs_mut()
        .append_pair(
            "api_key",
            api_key
                .map(str::trim)
                .filter(|key| !key.is_empty())
                .unwrap_or(EIA_DEMO_KEY),
        )
        .append_pair("frequency", "monthly")
        .append_pair("data[0]", "value")
        .append_pair("facets[series][]", EIA_REGULAR_SERIES)
        .append_pair("facets[series][]", EIA_PREMIUM_SERIES)
        .append_pair("start", FUEL_PRICE_START)
        .append_pair("sort[0][column]", "period")
        .append_pair("sort[0][direction]", "desc")
        .append_pair("length", &length.to_string());
    Ok(url)
}

/// Parse an EIA v2 response into `(month, grade, price)` rows, skipping rows
/// this build does not understand.
pub fn parse_fuel_prices(body: &serde_json::Value) -> Vec<(NaiveDate, &'static str, f64)> {
    let Some(rows) = body
        .get("response")
        .and_then(|response| response.get("data"))
        .and_then(|data| data.as_array())
    else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| {
            let grade = match row.get("series")?.as_str()? {
                EIA_REGULAR_SERIES => "regular",
                EIA_PREMIUM_SERIES => "premium",
                _ => return None,
            };
            let month = NaiveDate::parse_from_str(
                &format!("{}-01", row.get("period")?.as_str()?),
                "%Y-%m-%d",
            )
            .ok()?;
            // EIA has returned this field both as a number and as a string.
            let value = row.get("value")?;
            let price = value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))?;
            (price.is_finite() && price > 0.0 && price < 100.0).then_some((month, grade, price))
        })
        .collect()
}

fn decrypt_api_key(age_key: &str, encrypted: Option<&[u8]>) -> Option<String> {
    let encrypted = encrypted?;
    let decrypted = age_key
        .parse::<age::x25519::Identity>()
        .map_err(|_| anyhow::anyhow!("age key is not a valid identity"))
        .and_then(|identity| {
            crate::ingestion::session_store::decrypt_json::<String>(encrypted, &identity)
        });
    match decrypted {
        Ok(key) => Some(key),
        Err(error) => {
            // The refresh continues with the shared demo key; say so once per fetch.
            tracing::warn!(
                provider = connections::FUEL_PRICES,
                error = ?error,
                "stored fuel price api key unreadable, using shared demo key"
            );
            None
        }
    }
}

/// A request to the price provider, used by the download and by the
/// connection test in Settings. EIA answers 403 without a User-Agent that
/// carries a link.
pub fn fuel_price_get(client: &reqwest::Client, endpoint: Url) -> reqwest::RequestBuilder {
    client
        .get(endpoint)
        .header(reqwest::header::USER_AGENT, riviamigo_user_agent())
}

/// The download request. Its own timeout replaces the outbound client's 20 s
/// limit, which would otherwise end a slow EIA answer long before
/// [`FUEL_PRICE_FETCH_TIMEOUT`].
pub(super) fn fuel_price_request(
    client: &reqwest::Client,
    endpoint: Url,
) -> reqwest::RequestBuilder {
    fuel_price_get(client, endpoint).timeout(FUEL_PRICE_FETCH_TIMEOUT)
}

async fn fetch_fuel_prices(
    api_key: Option<&str>,
) -> Result<Vec<(NaiveDate, &'static str, f64)>, String> {
    let endpoint = fuel_price_endpoint(api_key, 5000).map_err(|error| error.to_string())?;
    let client = outbound_client_for_url(&endpoint, &[])
        .await
        .map_err(|error| error.to_string())?;
    let response = fuel_price_request(&client, endpoint)
        .send()
        .await
        // The request URL carries the API key; never let it reach a log or
        // the stored error text.
        .map_err(|error| error.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let bytes = read_response_limited(response, 4 * 1024 * 1024, "Fuel prices")
        .await
        .map_err(|error| error.to_string())?;
    let body: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "unreadable provider response".to_string())?;
    let rows = parse_fuel_prices(&body);
    if rows.is_empty() {
        return Err("provider returned no price rows".into());
    }
    Ok(rows)
}

async fn store_fuel_prices(
    pool: &PgPool,
    rows: &[(NaiveDate, &'static str, f64)],
) -> Result<(), AppError> {
    let months: Vec<NaiveDate> = rows.iter().map(|row| row.0).collect();
    let grades: Vec<&str> = rows.iter().map(|row| row.1).collect();
    let prices: Vec<f64> = rows.iter().map(|row| row.2).collect();
    sqlx::query(
        "INSERT INTO riviamigo.fuel_price_months (month, grade, price_usd_per_gallon, fetched_at)
         SELECT month, grade, price, now()
         FROM UNNEST($1::date[], $2::text[], $3::float8[]) AS incoming(month, grade, price)
         ON CONFLICT (month, grade) DO UPDATE SET
           price_usd_per_gallon = EXCLUDED.price_usd_per_gallon,
           fetched_at = EXCLUDED.fetched_at",
    )
    .bind(months)
    .bind(grades)
    .bind(prices)
    .execute(pool)
    .await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefreshDecision {
    /// Serve the stored months without contacting the provider.
    Serve { refresh_failed: bool },
    /// The stored copy is stale and no recent attempt holds a refresh back.
    Refresh { previously_failed: bool },
}

pub(super) fn refresh_decision(
    now: DateTime<Utc>,
    last_attempt_at: Option<DateTime<Utc>>,
    last_success_at: Option<DateTime<Utc>>,
    has_last_error: bool,
    last_stored_at: Option<DateTime<Utc>>,
) -> RefreshDecision {
    let previously_failed = has_last_error
        && last_attempt_at.is_some()
        && last_success_at.is_none_or(|success| last_attempt_at > Some(success));
    let fresh = last_stored_at.is_some_and(|at| now - at < FUEL_PRICE_REFRESH_INTERVAL);
    // A connection test also records an attempt. Until something is stored,
    // only a failed attempt may hold the first download back.
    let recently_attempted = last_attempt_at.is_some_and(|at| now - at < FUEL_PRICE_RETRY_INTERVAL)
        && (last_stored_at.is_some() || previously_failed);
    if fresh || recently_attempted {
        RefreshDecision::Serve {
            refresh_failed: !fresh && previously_failed,
        }
    } else {
        RefreshDecision::Refresh { previously_failed }
    }
}

/// Records a refresh attempt only if no other request has recorded one since
/// `observed_last_attempt_at` was read: a compare-and-set on the activity
/// row, so exactly one of several concurrent stale reads wins the refresh.
/// The row lock taken by `ON CONFLICT DO UPDATE` serializes the contenders,
/// and each re-checks the condition against the winner's committed value.
pub(super) async fn claim_fuel_price_refresh<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    connection_id: &str,
    observed_last_attempt_at: Option<DateTime<Utc>>,
) -> Result<bool, AppError> {
    let claimed = sqlx::query_scalar::<_, String>(
        r#"INSERT INTO riviamigo.external_connection_activity AS activity
             (connection_id, last_attempt_at, usage_date, request_count)
           VALUES ($1, now(), CURRENT_DATE, 1)
           ON CONFLICT (connection_id) DO UPDATE SET
             last_attempt_at = now(),
             usage_date = CURRENT_DATE,
             request_count = CASE
               WHEN activity.usage_date = CURRENT_DATE THEN activity.request_count + 1
               ELSE 1 END
           WHERE activity.last_attempt_at IS NOT DISTINCT FROM $2
           RETURNING connection_id"#,
    )
    .bind(connection_id)
    .bind(observed_last_attempt_at)
    .fetch_optional(executor)
    .await?;
    Ok(claimed.is_some())
}

/// Start a refresh of the stored series when the connection is enabled and
/// the stored copy is stale. The provider is contacted in a background task,
/// never while a page waits: the request serves the stored months at once.
/// Failures are recorded on the connection and reported by later requests.
async fn start_fuel_price_refresh_if_stale(
    pool: &PgPool,
    age_key: &str,
) -> Result<RefreshState, AppError> {
    let settings = match connections::load(pool, connections::FUEL_PRICES).await {
        Ok(settings) => settings,
        Err(AppError::NotFound) => return Ok(RefreshState::DISABLED),
        Err(error) => return Err(error),
    };
    if !settings.is_active() {
        return Ok(RefreshState::DISABLED);
    }

    let (last_attempt_at, last_success_at, last_error) =
        sqlx::query_as::<_, (Option<DateTime<Utc>>, Option<DateTime<Utc>>, Option<String>)>(
            "SELECT last_attempt_at, last_success_at, last_error
         FROM riviamigo.external_connection_activity
         WHERE connection_id = $1",
        )
        .bind(connections::FUEL_PRICES)
        .fetch_optional(pool)
        .await?
        .unwrap_or((None, None, None));
    let last_stored_at = sqlx::query_scalar::<_, Option<DateTime<Utc>>>(
        "SELECT MAX(fetched_at) FROM riviamigo.fuel_price_months",
    )
    .fetch_one(pool)
    .await?;

    let previously_failed = match refresh_decision(
        Utc::now(),
        last_attempt_at,
        last_success_at,
        last_error.is_some(),
        last_stored_at,
    ) {
        RefreshDecision::Serve { refresh_failed } => {
            return Ok(RefreshState::serving(refresh_failed))
        }
        RefreshDecision::Refresh { previously_failed } => previously_failed,
    };

    // One download at a time in this process: a request made while one runs
    // serves the stored months and reports the refresh as pending.
    let Some(slot) = take_refresh_slot() else {
        return Ok(RefreshState::serving(previously_failed));
    };

    // Concurrent page loads all see the same stale state. Only the request
    // that records the attempt starts a refresh; the others serve the stored
    // months, exactly as if the attempt had just been made. A request that
    // loses the claim gives the slot back before reporting, so it does not
    // call the refresh it did not start pending.
    match claim_fuel_price_refresh(pool, connections::FUEL_PRICES, last_attempt_at).await {
        Ok(true) => {}
        Ok(false) => {
            drop(slot);
            return Ok(RefreshState::serving(previously_failed));
        }
        Err(error) => {
            drop(slot);
            // A refresh failure never fails the page; serve what is stored.
            tracing::warn!(
                provider = connections::FUEL_PRICES,
                error = %error,
                "fuel price refresh claim failed, serving stored prices"
            );
            return Ok(RefreshState::serving(previously_failed));
        }
    }
    let api_key = decrypt_api_key(age_key, settings.api_key_encrypted.as_deref());
    let pool = pool.clone();
    tokio::spawn(async move {
        let _slot = slot;
        refresh_fuel_prices(&pool, api_key).await;
    });
    Ok(RefreshState {
        connection_enabled: true,
        refresh_failed: false,
        refresh_pending: true,
    })
}

/// Download, store and record one refresh. Runs in a background task.
async fn refresh_fuel_prices(pool: &PgPool, api_key: Option<String>) {
    let started = std::time::Instant::now();
    let fetched = tokio::time::timeout(
        FUEL_PRICE_FETCH_TIMEOUT,
        fetch_fuel_prices(api_key.as_deref()),
    )
    .await
    .unwrap_or_else(|_| Err("request timed out".into()));
    let stored = match fetched {
        Ok(rows) => {
            let count = rows.len();
            store_fuel_prices(pool, &rows)
                .await
                .map(|()| count)
                .map_err(|_| "could not store the downloaded prices".to_string())
        }
        Err(message) => Err(message),
    };
    match stored {
        Ok(count) => {
            tracing::info!(
                provider = connections::FUEL_PRICES,
                count,
                duration_ms = started.elapsed().as_millis() as u64,
                "fuel prices refreshed"
            );
            connections::record_success(pool, connections::FUEL_PRICES).await;
        }
        Err(message) => {
            // The message names the failure (for example `HTTP 503`) and never
            // carries the request URL, which holds the API key.
            tracing::warn!(
                provider = connections::FUEL_PRICES,
                error = %message,
                duration_ms = started.elapsed().as_millis() as u64,
                "fuel price refresh failed, serving stored prices"
            );
            connections::record_failure(pool, connections::FUEL_PRICES, &message).await;
        }
    }
}

/// Stored monthly prices. A stale copy starts a background refresh when the
/// connection allows it, and is served meanwhile. Stored months are returned
/// even while the connection is disabled.
pub async fn fuel_prices(pool: &PgPool, age_key: &str) -> Result<FuelPrices, AppError> {
    // A refresh problem never fails the page: report it as a failed refresh
    // and serve whatever months are stored.
    let state = start_fuel_price_refresh_if_stale(pool, age_key)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(
                provider = connections::FUEL_PRICES,
                error = %error,
                "fuel price refresh check failed, serving stored prices"
            );
            RefreshState::serving(true)
        });
    let rows = sqlx::query_as::<_, (NaiveDate, Option<f64>, Option<f64>, Option<DateTime<Utc>>)>(
        "SELECT month,
                MAX(price_usd_per_gallon) FILTER (WHERE grade = 'regular') AS regular_usd,
                MAX(price_usd_per_gallon) FILTER (WHERE grade = 'premium') AS premium_usd,
                MAX(fetched_at) AS fetched_at
         FROM riviamigo.fuel_price_months
         GROUP BY month
         ORDER BY month",
    )
    .fetch_all(pool)
    .await?;
    let last_updated_at = rows.iter().filter_map(|row| row.3).max();
    Ok(FuelPrices {
        connection_enabled: state.connection_enabled,
        months: rows
            .into_iter()
            .map(|row| FuelPriceMonth {
                month: row.0,
                regular_usd: row.1,
                premium_usd: row.2,
            })
            .collect(),
        last_updated_at,
        refresh_failed: state.refresh_failed,
        refresh_pending: state.refresh_pending,
    })
}
