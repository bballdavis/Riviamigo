use std::{sync::Arc, time::Duration};

use axum::{middleware, routing::get, Router};
use http::{
    header::{
        CACHE_CONTROL, CONTENT_SECURITY_POLICY, REFERRER_POLICY, STRICT_TRANSPORT_SECURITY, VARY,
        X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
    },
    HeaderValue, StatusCode,
};
use tower_governor::governor::GovernorConfigBuilder;
use tower_governor::GovernorLayer;
use tower_http::{
    classify::ServerErrorsFailureClass,
    compression::CompressionLayer,
    cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer},
    limit::RequestBodyLimitLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};

use crate::middleware::{
    auth::AppState,
    rate_limit::{self, RateLimitClass},
};

pub mod api_keys;
pub mod app_info;
pub mod auth;
pub mod backfill;
pub mod backups;
pub mod battery;
pub mod charging;
mod charging_sql;
pub mod charts;
pub mod cost_profiles;
pub mod dashboards;
pub mod efficiency;
pub mod efficiency_math;
pub mod external_connections;
pub mod grafana;
pub mod health;
pub mod history_imports;
pub mod idle_drain;
pub mod live;
pub mod locations;
pub mod maintenance_jobs;
pub mod metrics;
pub mod overview;
pub mod ownership;
pub mod parked_energy;
pub mod places;
pub mod range_normalization;
pub mod rivian_stewardship;
pub mod schedules;
pub mod settings;
pub mod state_timeline;
pub mod themes;
pub mod trip_tag_filter;
pub mod trip_tags;
pub mod trips;
pub mod users;
pub mod users_support;
pub mod vehicles;

async fn log_server_errors(
    axum::extract::State(decoding_key): axum::extract::State<jsonwebtoken::DecodingKey>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let limiter_class = classify_rate_limit_class(req.method(), req.uri().path()).as_header_value();
    let key_type = rate_limit::infer_key_type(req.headers(), &decoding_key);
    let authenticated = key_type != "ip_fallback";
    let mut response = next.run(req).await;

    if path.starts_with("/v1/") || path.starts_with("/v2/") {
        response.headers_mut().insert(
            "x-riviamigo-ratelimit-class",
            HeaderValue::from_static(limiter_class),
        );

        if let Some(after) = response.headers().get("x-ratelimit-after").cloned() {
            if !response.headers().contains_key(http::header::RETRY_AFTER) {
                response
                    .headers_mut()
                    .insert(http::header::RETRY_AFTER, after.clone());
            }
            if !response
                .headers()
                .contains_key("x-riviamigo-ratelimit-reset")
            {
                response
                    .headers_mut()
                    .insert("x-riviamigo-ratelimit-reset", after);
            }
        }
    }

    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        // Mark API-originated throttles so clients can differentiate from edge (nginx) limits.
        if !response
            .headers()
            .contains_key("x-riviamigo-ratelimit-source")
        {
            response.headers_mut().insert(
                "x-riviamigo-ratelimit-source",
                HeaderValue::from_static("api"),
            );
        }
        let limit = response
            .headers()
            .get("x-ratelimit-limit")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        let remaining = response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        let reset = response
            .headers()
            .get("x-ratelimit-after")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        tracing::warn!(
            %method,
            %path,
            status = %response.status(),
            limiter_source = "api",
            limiter_class,
            key_type,
            authenticated,
            limit,
            remaining,
            reset,
            "request rate limited"
        );
    }

    if response.status().is_server_error() {
        tracing::error!(%method, %path, status = response.status().as_u16(), "request returned server error");
    }

    response
}

pub fn build_router(state: AppState) -> Router {
    let allowed_origins: Vec<HeaderValue> = state
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| o.parse().ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins))
        .allow_methods(AllowMethods::list([
            http::Method::GET,
            http::Method::POST,
            http::Method::PUT,
            http::Method::PATCH,
            http::Method::DELETE,
        ]))
        .allow_headers(AllowHeaders::list([
            http::header::AUTHORIZATION,
            http::header::CONTENT_TYPE,
            http::header::ACCEPT,
            http::header::IF_MATCH,
            http::HeaderName::from_static("x-theme-preferences-if-match"),
        ]))
        .expose_headers([http::header::ETAG])
        .allow_credentials(true);

    let auth_ip_config = Arc::new({
        let mut builder =
            GovernorConfigBuilder::default().key_extractor(rate_limit::TrustedProxyIpKeyExtractor);
        apply_rate_limit_settings(
            &mut builder,
            state.config.rate_limit.auth_public_per_minute,
            state.config.rate_limit.auth_public_burst,
            None,
        );
        builder.use_headers().finish().unwrap()
    });
    let auth_metadata_identity_config = Arc::new({
        let mut builder = GovernorConfigBuilder::default().key_extractor(
            rate_limit::AuthIdentityKeyExtractor::new(state.jwt_keys.decoding.clone()),
        );
        apply_rate_limit_settings(
            &mut builder,
            state.config.rate_limit.auth_metadata_per_minute,
            state.config.rate_limit.auth_metadata_burst,
            Some(vec![
                http::Method::GET,
                http::Method::HEAD,
                http::Method::OPTIONS,
                http::Method::PUT,
            ]),
        );
        builder.use_headers().finish().unwrap()
    });
    let auth_read_identity_config = Arc::new({
        let mut builder = GovernorConfigBuilder::default().key_extractor(
            rate_limit::AuthIdentityKeyExtractor::new(state.jwt_keys.decoding.clone()),
        );
        apply_rate_limit_settings(
            &mut builder,
            state.config.rate_limit.auth_read_per_minute,
            state.config.rate_limit.auth_read_burst,
            Some(vec![
                http::Method::GET,
                http::Method::HEAD,
                http::Method::OPTIONS,
            ]),
        );
        builder.use_headers().finish().unwrap()
    });
    let auth_write_identity_config = Arc::new({
        let mut builder = GovernorConfigBuilder::default().key_extractor(
            rate_limit::AuthIdentityKeyExtractor::new(state.jwt_keys.decoding.clone()),
        );
        apply_rate_limit_settings(
            &mut builder,
            state.config.rate_limit.auth_write_per_minute,
            state.config.rate_limit.auth_write_burst,
            Some(vec![
                http::Method::POST,
                http::Method::PUT,
                http::Method::PATCH,
                http::Method::DELETE,
            ]),
        );
        builder.use_headers().finish().unwrap()
    });
    let heavy_read_identity_config = Arc::new({
        let mut builder = GovernorConfigBuilder::default().key_extractor(
            rate_limit::AuthIdentityKeyExtractor::new(state.jwt_keys.decoding.clone()),
        );
        apply_rate_limit_settings(
            &mut builder,
            state.config.rate_limit.heavy_read_per_minute,
            state.config.rate_limit.heavy_read_burst,
            Some(vec![
                http::Method::GET,
                http::Method::HEAD,
                http::Method::OPTIONS,
            ]),
        );
        builder.use_headers().finish().unwrap()
    });

    // Inject decoding key into request extensions so AuthUser extractor can find it.
    let decoding_key = state.jwt_keys.decoding.clone();
    let v2_decoding_key = decoding_key.clone();

    let protected_common = Router::new()
        .merge(app_info::router())
        .merge(api_keys::router())
        .merge(backups::router())
        .merge(backfill::router())
        .merge(maintenance_jobs::router())
        .merge(vehicles::router())
        .merge(battery::router())
        .merge(trips::router())
        .merge(trip_tags::router())
        .merge(charging::router())
        .merge(charts::router())
        .merge(efficiency::router())
        .merge(external_connections::router())
        .merge(metrics::router())
        .merge(dashboards::router())
        .merge(cost_profiles::router())
        .merge(places::router())
        .merge(rivian_stewardship::router())
        .merge(schedules::router())
        .merge(overview::router())
        .merge(ownership::router())
        .merge(parked_energy::router())
        .merge(state_timeline::router())
        .merge(health::router())
        .merge(history_imports::router())
        .merge(idle_drain::router())
        .merge(locations::router())
        .merge(grafana::router())
        .merge(auth::protected_router())
        .merge(settings::router())
        .merge(users::router());

    let protected_metadata = Router::new()
        .merge(auth::metadata_router())
        .merge(dashboards::metadata_router())
        .layer(GovernorLayer::new(auth_metadata_identity_config))
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    let protected_heavy = Router::new()
        .merge(live::router())
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    let protected_upload = backups::upload_router()
        .merge(history_imports::upload_router())
        .layer(GovernorLayer::new(auth_read_identity_config.clone()))
        .layer(GovernorLayer::new(auth_write_identity_config.clone()));

    let protected = Router::new()
        .merge(protected_metadata)
        .merge(
            protected_common
                .layer(GovernorLayer::new(auth_read_identity_config.clone()))
                .layer(GovernorLayer::new(auth_write_identity_config.clone()))
                .layer(RequestBodyLimitLayer::new(64 * 1024)),
        )
        .merge(protected_upload)
        .merge(protected_heavy.layer(GovernorLayer::new(heavy_read_identity_config)))
        .layer(middleware::from_fn(
            move |mut req: axum::extract::Request, next: axum::middleware::Next| {
                let key = decoding_key.clone();
                async move {
                    req.extensions_mut().insert(key);
                    next.run(req).await
                }
            },
        ));

    let protected_v2 = Router::new()
        .merge(themes::router())
        .layer(SetResponseHeaderLayer::overriding(
            CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            VARY,
            HeaderValue::from_static("Authorization, Cookie"),
        ))
        .layer(GovernorLayer::new(auth_read_identity_config))
        .layer(GovernorLayer::new(auth_write_identity_config))
        .layer(RequestBodyLimitLayer::new(96 * 1024))
        .layer(middleware::from_fn(
            move |mut req: axum::extract::Request, next: axum::middleware::Next| {
                let key = v2_decoding_key.clone();
                async move {
                    req.extensions_mut().insert(key);
                    next.run(req).await
                }
            },
        ));

    // Public auth routes with strict rate limiting
    let auth_public = auth::router()
        .layer(GovernorLayer::new(auth_ip_config))
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    Router::new()
        .route("/health", get(health))
        .nest("/v1", Router::new().merge(auth_public).merge(protected))
        .nest("/v2", protected_v2)
        .layer(middleware::from_fn_with_state(
            state.jwt_keys.decoding.clone(),
            log_server_errors,
        ))
        .layer(cors)
        .layer(CompressionLayer::new())
        // Router layers run last-added first: the id is generated, then copied to
        // the response, then the trace layer's span can carry it; every log line written while handling the
        // request then includes `request_id` without each call site naming it.
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(|request: &http::Request<_>| {
                    let request_id = request
                        .headers()
                        .get("x-request-id")
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or("-");
                    tracing::info_span!(
                        "http",
                        method = %request.method(),
                        path = %request.uri().path(),
                        request_id,
                    )
                })
                .on_request(())
                .on_response(
                    |response: &http::Response<_>, latency: Duration, _span: &tracing::Span| {
                        tracing::debug!(
                            status = response.status().as_u16(),
                            latency_ms = latency.as_millis() as u64,
                            "request completed"
                        );
                    },
                )
                // Server-error statuses are logged once, with their cause, by
                // `AppError` and `log_server_errors`; only transport-level
                // failures that never produced a response are reported here.
                .on_failure(
                    |class: ServerErrorsFailureClass, latency: Duration, _span: &tracing::Span| {
                        if let ServerErrorsFailureClass::Error(message) = class {
                            tracing::warn!(
                                error = %message,
                                latency_ms = latency.as_millis() as u64,
                                "request failed before a response was produced"
                            );
                        }
                    },
                ),
        )
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .layer(SetResponseHeaderLayer::overriding(
            STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "default-src 'self'; img-src 'self' data: blob:; \
                 style-src 'self' 'unsafe-inline'; script-src 'self'; \
                 connect-src 'self' wss:; font-src 'self' data:; frame-ancestors 'none'",
            ),
        ))
        .with_state(state)
}

async fn health(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> impl axum::response::IntoResponse {
    match crate::services::redis_health::ping(&state.redis).await {
        Ok(()) => (StatusCode::OK, "ok"),
        Err(error) => {
            tracing::error!(operation = "health", error = %error, "secure session store unavailable");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "secure session storage unavailable",
            )
        }
    }
}

fn classify_rate_limit_class(method: &http::Method, path: &str) -> RateLimitClass {
    if path.starts_with("/v1/auth/login")
        || path.starts_with("/v1/auth/register")
        || path.starts_with("/v1/auth/setup")
        || path.starts_with("/v1/auth/account-invitations/")
        || path.starts_with("/v1/auth/bootstrap")
        || path.starts_with("/v1/auth/refresh")
        || path.starts_with("/v1/auth/oidc/start")
        || path.starts_with("/v1/auth/oidc/callback")
    {
        return RateLimitClass::AuthPublic;
    }

    if path.starts_with("/v1/auth/me")
        || path.starts_with("/v1/auth/preferences")
        || path.starts_with("/v1/auth/identities")
        || path.starts_with("/v2/auth/preferences")
        || path.starts_with("/v2/themes")
        || path == "/v1/settings/timezone"
        || path.starts_with("/v1/dashboards/by-slug/")
    {
        return RateLimitClass::AuthMetadata;
    }

    if path == "/v1/vehicles/live" || path.contains("/live-session") {
        return RateLimitClass::HeavyRead;
    }

    match *method {
        http::Method::GET | http::Method::HEAD | http::Method::OPTIONS => RateLimitClass::AuthRead,
        _ => RateLimitClass::AuthWrite,
    }
}

fn apply_rate_limit_settings<K, M>(
    builder: &mut GovernorConfigBuilder<K, M>,
    per_minute: u32,
    burst: u32,
    methods: Option<Vec<http::Method>>,
) where
    K: tower_governor::key_extractor::KeyExtractor,
    M: governor::middleware::RateLimitingMiddleware<governor::clock::QuantaInstant>,
{
    let period = Duration::from_secs_f64(60.0 / f64::from(per_minute));
    builder.period(period).burst_size(burst);
    if let Some(methods) = methods {
        builder.methods(methods);
    }
}
