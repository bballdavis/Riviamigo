//! End-to-end checks of provider ID-token verification.
//!
//! An in-memory OIDC provider serves a discovery document, a JWKS and a token
//! endpoint through the `AsyncHttpClient` seam, and the callback flow in
//! [`super::exchange_and_verify_with`] runs against it unchanged: discovery,
//! JWKS retrieval, the authorization-code exchange and `openidconnect`'s
//! ID-token verification. The tokens are signed here with aws-lc-rs, which is
//! independent of the RustCrypto stack that `openidconnect` verifies with, so
//! a crypto upgrade in that stack is checked against an outside signer.
//!
//! The production transport (HTTPS only, SSRF-guarded) refuses loopback, so
//! the provider is not a socket; the transport has its own tests in
//! `services::outbound`.
#![cfg(test)]
use super::*;
use aws_lc_rs::{
    hmac,
    rand::SystemRandom,
    rsa::{self, KeySize},
    signature::{self as lc_signature, EcdsaKeyPair, KeyPair as _},
};
use serde_json::{json, Value};
use std::sync::Arc;
use tracing::instrument::WithSubscriber;

const ISSUER: &str = "https://idp.example.test/realms/riviamigo";
const CLIENT_ID: &str = "riviamigo-web";
const CLIENT_SECRET: &str = "provider-client-secret";
const NONCE: &str = "nonce-bound-to-the-authorization-request";
const CODE: &str = "authorization-code-from-the-provider";
const VERIFIER: &str = "pkce-verifier-held-by-the-transaction";
const SUBJECT: &str = "provider-subject-7f3c";

fn endpoint(path: &str) -> String {
    format!("{ISSUER}/protocol/openid-connect/{path}")
}

#[derive(Clone, Copy, Debug)]
enum Algorithm {
    Rs256,
    Es256,
}

enum KeyMaterial {
    Rsa(rsa::KeyPair),
    Ec(EcdsaKeyPair),
}

struct SigningKey {
    kid: &'static str,
    material: KeyMaterial,
}

impl SigningKey {
    fn generate(algorithm: Algorithm, kid: &'static str) -> Self {
        let material = match algorithm {
            Algorithm::Rs256 => KeyMaterial::Rsa(
                rsa::KeyPair::generate(KeySize::Rsa2048).expect("generate RSA test key"),
            ),
            Algorithm::Es256 => KeyMaterial::Ec(
                EcdsaKeyPair::generate(&lc_signature::ECDSA_P256_SHA256_FIXED_SIGNING)
                    .expect("generate P-256 test key"),
            ),
        };
        Self { kid, material }
    }

    fn alg(&self) -> &'static str {
        match self.material {
            KeyMaterial::Rsa(_) => "RS256",
            KeyMaterial::Ec(_) => "ES256",
        }
    }

    /// The public half, as the provider publishes it in its JWKS.
    fn jwk(&self) -> Value {
        match &self.material {
            KeyMaterial::Rsa(key) => {
                let public = rsa::PublicKeyComponents::<Vec<u8>>::from(key.public_key());
                json!({
                    "kty": "RSA",
                    "use": "sig",
                    "alg": "RS256",
                    "kid": self.kid,
                    "n": URL_SAFE_NO_PAD.encode(public.n),
                    "e": URL_SAFE_NO_PAD.encode(public.e),
                })
            }
            KeyMaterial::Ec(key) => {
                // Uncompressed SEC1 point: 0x04 || X || Y, 32 bytes each.
                let point = key.public_key().as_ref();
                assert_eq!(point.len(), 65, "uncompressed P-256 point");
                json!({
                    "kty": "EC",
                    "use": "sig",
                    "alg": "ES256",
                    "crv": "P-256",
                    "kid": self.kid,
                    "x": URL_SAFE_NO_PAD.encode(&point[1..33]),
                    "y": URL_SAFE_NO_PAD.encode(&point[33..65]),
                })
            }
        }
    }

    /// A compact JWS over `claims`, naming `header_kid` in its header.
    fn sign(&self, header_kid: &str, claims: &Value) -> String {
        let header = json!({ "alg": self.alg(), "typ": "JWT", "kid": header_kid });
        let signing_input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let rng = SystemRandom::new();
        let signature = match &self.material {
            KeyMaterial::Rsa(key) => {
                let mut signature = vec![0; key.public_modulus_len()];
                key.sign(
                    &lc_signature::RSA_PKCS1_SHA256,
                    &rng,
                    signing_input.as_bytes(),
                    &mut signature,
                )
                .expect("RS256 signature");
                signature
            }
            // The FIXED encoding is r || s, the JWS form for ES256.
            KeyMaterial::Ec(key) => key
                .sign(&rng, signing_input.as_bytes())
                .expect("ES256 signature")
                .as_ref()
                .to_vec(),
        };
        format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
}

/// The provider's published key and a second key of the same type that the
/// provider never published, standing in for a forger.
struct KeyPairSet {
    provider: SigningKey,
    forger: SigningKey,
}

impl KeyPairSet {
    fn generate(algorithm: Algorithm) -> Self {
        Self {
            provider: SigningKey::generate(algorithm, "provider-signing-key"),
            forger: SigningKey::generate(algorithm, "forger-signing-key"),
        }
    }
}

#[derive(Debug)]
struct RecordedRequest {
    method: http::Method,
    uri: String,
    authorization: Option<String>,
    body: String,
}

/// A provider that answers discovery, JWKS and token requests from memory.
struct MockProvider {
    jwks: Value,
    id_token: String,
    requests: Mutex<Vec<RecordedRequest>>,
}

impl MockProvider {
    fn new(published: &SigningKey, id_token: String) -> Self {
        Self {
            jwks: json!({ "keys": [published.jwk()] }),
            id_token,
            requests: Mutex::new(Vec::new()),
        }
    }

    fn discovery_document() -> Value {
        json!({
            "issuer": ISSUER,
            "authorization_endpoint": endpoint("auth"),
            "token_endpoint": endpoint("token"),
            "jwks_uri": endpoint("certs"),
            "response_types_supported": ["code"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256", "ES256"],
            "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
            "code_challenge_methods_supported": ["S256"],
        })
    }

    fn respond(&self, request: HttpRequest) -> HttpResponse {
        let uri = request.uri().to_string();
        let method = request.method().clone();
        self.requests.lock().unwrap().push(RecordedRequest {
            method: method.clone(),
            uri: uri.clone(),
            authorization: request
                .headers()
                .get(http::header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
            body: String::from_utf8_lossy(request.body()).into_owned(),
        });
        let body = if method == http::Method::GET
            && uri == format!("{ISSUER}/.well-known/openid-configuration")
        {
            Self::discovery_document()
        } else if method == http::Method::GET && uri == endpoint("certs") {
            self.jwks.clone()
        } else if method == http::Method::POST && uri == endpoint("token") {
            json!({
                "access_token": "provider-access-token",
                "token_type": "Bearer",
                "expires_in": 300,
                "id_token": self.id_token,
            })
        } else {
            return http::Response::builder()
                .status(http::StatusCode::NOT_FOUND)
                .body(Vec::new())
                .unwrap();
        };
        http::Response::builder()
            .status(http::StatusCode::OK)
            .header(http::header::CONTENT_TYPE, "application/json")
            .body(body.to_string().into_bytes())
            .unwrap()
    }

    fn token_requests(&self) -> Vec<RecordedRequest> {
        std::mem::take(&mut *self.requests.lock().unwrap())
            .into_iter()
            .filter(|request| request.uri == endpoint("token"))
            .collect()
    }
}

impl<'c> AsyncHttpClient<'c> for MockProvider {
    type Error = std::io::Error;
    type Future = std::future::Ready<Result<HttpResponse, Self::Error>>;

    fn call(&'c self, request: HttpRequest) -> Self::Future {
        std::future::ready(Ok(self.respond(request)))
    }
}

fn settings() -> EffectiveAuthenticationSettings {
    EffectiveAuthenticationSettings {
        oidc_enabled: true,
        password_login_enabled: true,
        issuer_url: Some(ISSUER.into()),
        public_base_url: Some("https://riviamigo.example.test".into()),
        client_id: Some(CLIENT_ID.into()),
        client_secret: Some(CLIENT_SECRET.into()),
        button_label: "Sign in with SSO".into(),
        scopes: "openid email profile".into(),
        token_auth_method: "auto".into(),
        auto_signup: false,
        auto_link_verified_email: false,
        oidc_auto_login: false,
        allowed_email_domains: vec![],
        required_claim_name: None,
        required_claim_value: None,
    }
}

fn transaction() -> Transaction {
    Transaction {
        state: "oauth-state".into(),
        browser_binding: browser_binding("browser-cookie"),
        nonce: NONCE.into(),
        verifier: VERIFIER.into(),
        return_to: "/".into(),
        user_id: None,
        link: false,
        pending_password_hash: None,
        invitation_id: None,
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn valid_claims() -> Value {
    json!({
        "iss": ISSUER,
        "sub": SUBJECT,
        "aud": CLIENT_ID,
        "iat": now(),
        "exp": now() + 300,
        "nonce": NONCE,
        "email": "Driver@Example.test",
        "email_verified": true,
        "groups": ["fleet"],
    })
}

fn with_claim(name: &str, value: Value) -> Value {
    let mut claims = valid_claims();
    claims[name] = value;
    claims
}

/// The callback's log output, so a test can tell which stage refused a token:
/// every refusal maps to the same `AppError::Unauthorized`.
#[derive(Clone, Default)]
struct CapturedLogs(Arc<Mutex<Vec<u8>>>);

impl CapturedLogs {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
}

impl std::io::Write for CapturedLogs {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLogs {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

async fn run_callback(provider: &MockProvider) -> (Result<VerifiedIdentity, AppError>, String) {
    // Discovery records the matched issuer form in a process-wide slot.
    let _slot = MATCHED_ISSUER_FORM_TEST_LOCK.lock().await;
    let logs = CapturedLogs::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(logs.clone())
        .with_max_level(tracing::Level::DEBUG)
        .with_ansi(false)
        .without_time()
        .finish();
    let result = exchange_and_verify_with(&settings(), &transaction(), CODE, provider)
        .with_subscriber(subscriber)
        .await;
    (result, logs.text())
}

/// Runs the callback with `id_token` and checks that ID-token verification,
/// not an earlier stage, refused it with `expected_error`.
async fn assert_rejected(
    label: &str,
    published: &SigningKey,
    id_token: String,
    expected_error: &str,
) {
    let provider = MockProvider::new(published, id_token);
    let (result, logs) = run_callback(&provider).await;
    assert!(
        matches!(result, Err(AppError::Unauthorized)),
        "{label}: expected Unauthorized, got {result:?}"
    );
    assert_eq!(
        provider.token_requests().len(),
        1,
        "{label}: the code exchange ran"
    );
    let rejection = logs
        .lines()
        .find(|line| line.contains("OIDC id token rejected"))
        .unwrap_or_else(|| panic!("{label}: not refused at ID-token verification; logs:\n{logs}"));
    assert!(
        rejection.contains(expected_error),
        "{label}: expected `{expected_error}`, got: {rejection}"
    );
}

async fn accepts_a_valid_token(algorithm: Algorithm, keys: &KeyPairSet) {
    let id_token = keys.provider.sign(keys.provider.kid, &valid_claims());
    let provider = MockProvider::new(&keys.provider, id_token);

    let (result, logs) = run_callback(&provider).await;
    let identity = result.unwrap_or_else(|error| {
        panic!("{algorithm:?}: valid ID token rejected: {error:?}; logs:\n{logs}")
    });

    assert_eq!(identity.issuer, ISSUER);
    assert_eq!(identity.subject, SUBJECT);
    assert_eq!(identity.email.as_deref(), Some("driver@example.test"));
    assert!(identity.email_verified);
    assert_eq!(identity.claims["groups"], json!(["fleet"]));

    // The ID token arrived through a real authorization-code exchange that
    // carried the PKCE verifier and the client's credentials.
    let token_requests = provider.token_requests();
    assert_eq!(token_requests.len(), 1, "{algorithm:?}: one token request");
    let token_request = &token_requests[0];
    assert_eq!(token_request.method, http::Method::POST);
    let form: BTreeMap<String, String> = url::form_urlencoded::parse(token_request.body.as_bytes())
        .into_owned()
        .collect();
    assert_eq!(
        form.get("grant_type").map(String::as_str),
        Some("authorization_code")
    );
    assert_eq!(form.get("code").map(String::as_str), Some(CODE));
    assert_eq!(
        form.get("code_verifier").map(String::as_str),
        Some(VERIFIER)
    );
    assert!(
        token_request
            .authorization
            .as_deref()
            .is_some_and(|value| value.starts_with("Basic ")),
        "{algorithm:?}: client authenticates to the token endpoint"
    );
}

const BAD_SIGNATURE: &str = "Signature verification failed";

async fn rejects_untrustworthy_tokens(algorithm: Algorithm, keys: &KeyPairSet) {
    let provider_kid = keys.provider.kid;
    let cases = [
        (
            "signature from an unpublished key under the provider's key ID",
            keys.forger.sign(provider_kid, &valid_claims()),
            BAD_SIGNATURE,
        ),
        (
            "signature that does not cover the payload",
            {
                let genuine = keys.provider.sign(provider_kid, &valid_claims());
                let tampered = keys
                    .provider
                    .sign(provider_kid, &with_claim("sub", json!("someone-else")));
                let (_, genuine_signature) = genuine.rsplit_once('.').unwrap();
                let (tampered_input, _) = tampered.rsplit_once('.').unwrap();
                format!("{tampered_input}.{genuine_signature}")
            },
            BAD_SIGNATURE,
        ),
        (
            "wrong issuer",
            keys.provider.sign(
                provider_kid,
                &with_claim("iss", json!("https://attacker.example.test")),
            ),
            "Invalid issuer",
        ),
        (
            "wrong audience",
            keys.provider
                .sign(provider_kid, &with_claim("aud", json!("another-client"))),
            "Invalid audiences",
        ),
        (
            "expired",
            keys.provider.sign(provider_kid, &{
                let mut claims = with_claim("exp", json!(now() - 3600));
                claims["iat"] = json!(now() - 7200);
                claims
            }),
            "Expired",
        ),
        (
            "nonce from another authorization request",
            keys.provider
                .sign(provider_kid, &with_claim("nonce", json!("replayed-nonce"))),
            "Invalid nonce",
        ),
    ];

    // Each token differs from the accepted one in a single field.
    for (case, id_token, expected_error) in cases {
        assert_rejected(
            &format!("{algorithm:?}: {case}"),
            &keys.provider,
            id_token,
            expected_error,
        )
        .await;
    }
}

/// A compact JWS with an arbitrary `alg` header and caller-made signature.
fn token_with_alg(alg: &str, claims: &Value, sign: impl Fn(&[u8]) -> Vec<u8>) -> String {
    let header = json!({ "alg": alg, "typ": "JWT" });
    let signing_input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(header.to_string()),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    let signature = sign(signing_input.as_bytes());
    format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(signature))
}

/// The provider advertises only RS256 and ES256, so the verifier must refuse
/// any other `alg`, even one it could check: HS256 keyed with the client
/// secret is a valid MAC for a confidential client, and `none` has no
/// signature at all.
#[tokio::test]
async fn algorithms_the_provider_does_not_advertise_are_refused() {
    let keys = KeyPairSet::generate(Algorithm::Es256);
    let client_secret_mac = hmac::Key::new(hmac::HMAC_SHA256, CLIENT_SECRET.as_bytes());
    let cases = [
        (
            "HS256 keyed with the client secret",
            token_with_alg("HS256", &valid_claims(), |input| {
                hmac::sign(&client_secret_mac, input).as_ref().to_vec()
            }),
        ),
        (
            "unsigned (alg none)",
            token_with_alg("none", &valid_claims(), |_| Vec::new()),
        ),
    ];
    for (case, id_token) in cases {
        assert_rejected(case, &keys.provider, id_token, BAD_SIGNATURE).await;
    }
}

#[tokio::test]
async fn rs256_provider_id_tokens_are_verified_end_to_end() {
    let keys = KeyPairSet::generate(Algorithm::Rs256);
    accepts_a_valid_token(Algorithm::Rs256, &keys).await;
    rejects_untrustworthy_tokens(Algorithm::Rs256, &keys).await;
}

#[tokio::test]
async fn es256_provider_id_tokens_are_verified_end_to_end() {
    let keys = KeyPairSet::generate(Algorithm::Es256);
    accepts_a_valid_token(Algorithm::Es256, &keys).await;
    rejects_untrustworthy_tokens(Algorithm::Es256, &keys).await;
}
