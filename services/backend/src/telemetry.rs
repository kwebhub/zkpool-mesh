//! Lightweight W3C Trace Context propagation and OTLP HTTP/JSON span exporter.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    extract::Request,
    http::{header::HeaderName, HeaderValue},
    middleware::Next,
    response::Response,
};
use serde_json::json;
use tracing::Instrument;
use uuid::Uuid;

/// Parsed or newly created W3C trace context for a single HTTP request.
#[derive(Debug, Clone)]
pub struct TraceContext {
    pub request_id: String,
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub trace_flags: String,
}

impl TraceContext {
    /// Parse `traceparent` (`00-<32hex>-<16hex>-<2hex>`) or generate a fresh trace.
    pub fn from_headers(headers: &axum::http::HeaderMap) -> Self {
        let request_id = headers
            .get("x-request-id")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let new_span_id = generate_span_id();

        if let Some(raw) = headers.get("traceparent").and_then(|v| v.to_str().ok()) {
            let parts: Vec<&str> = raw.trim().split('-').collect();
            if parts.len() == 4
                && parts[0].len() == 2
                && parts[1].len() == 32
                && parts[2].len() == 16
                && parts[3].len() == 2
                && parts[1].chars().all(|c| c.is_ascii_hexdigit())
                && parts[2].chars().all(|c| c.is_ascii_hexdigit())
                && parts[1] != "00000000000000000000000000000000"
                && parts[2] != "0000000000000000"
            {
                return Self {
                    request_id,
                    trace_id: parts[1].to_ascii_lowercase(),
                    span_id: new_span_id,
                    parent_span_id: Some(parts[2].to_ascii_lowercase()),
                    trace_flags: parts[3].to_ascii_lowercase(),
                };
            }
        }

        Self {
            request_id,
            trace_id: generate_trace_id(),
            span_id: new_span_id,
            parent_span_id: None,
            trace_flags: "01".to_string(),
        }
    }

    /// Format current context as W3C `traceparent` header value.
    pub fn traceparent(&self) -> String {
        format!("00-{}-{}-{}", self.trace_id, self.span_id, self.trace_flags)
    }

    /// Create a child span context for outbound HTTP calls (`merkle`, `prover`).
    pub fn child(&self) -> Self {
        Self {
            request_id: self.request_id.clone(),
            trace_id: self.trace_id.clone(),
            span_id: generate_span_id(),
            parent_span_id: Some(self.span_id.clone()),
            trace_flags: self.trace_flags.clone(),
        }
    }
}

fn generate_trace_id() -> String {
    Uuid::new_v4().simple().to_string()
}

fn generate_span_id() -> String {
    let full = Uuid::new_v4().simple().to_string();
    full[..16].to_string()
}

/// Current UNIX timestamp in nanoseconds as decimal string (OTLP JSON format).
pub fn now_unix_nano() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

/// Send a single span asynchronously to `OTEL_EXPORTER_OTLP_ENDPOINT/v1/traces`.
pub fn export_span(
    service_name: &'static str,
    ctx: &TraceContext,
    name: String,
    kind: u8,
    start_ns: String,
    end_ns: String,
    status_code: u16,
    extra_attrs: Vec<(&'static str, String)>,
) {
    let endpoint = match std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => return,
    };

    let url = format!("{}/v1/traces", endpoint.trim_end_matches('/'));
    let env_name = std::env::var("DEPLOYMENT_ENV").unwrap_or_else(|_| "local".to_string());

    let mut attributes = vec![
        json!({"key": "http.status_code", "value": {"intValue": status_code.to_string()}}),
        json!({"key": "zkpool.request_id", "value": {"stringValue": ctx.request_id}}),
    ];
    for (k, v) in extra_attrs {
        attributes.push(json!({"key": k, "value": {"stringValue": v}}));
    }

    let mut span = json!({
        "traceId": ctx.trace_id,
        "spanId": ctx.span_id,
        "name": name,
        "kind": kind,
        "startTimeUnixNano": start_ns,
        "endTimeUnixNano": end_ns,
        "attributes": attributes,
        "status": { "code": if status_code >= 500 { 2 } else { 1 } }
    });

    if let Some(ref parent) = ctx.parent_span_id {
        span["parentSpanId"] = json!(parent);
    }

    let payload = json!({
        "resourceSpans": [{
            "resource": {
                "attributes": [
                    {"key": "service.name", "value": {"stringValue": service_name}},
                    {"key": "deployment.environment", "value": {"stringValue": env_name}}
                ]
            },
            "scopeSpans": [{
                "scope": {"name": service_name, "version": env!("CARGO_PKG_VERSION")},
                "spans": [span]
            }]
        }]
    });

    tokio::spawn(async move {
        let client = reqwest::Client::new();
        let _ = client
            .post(&url)
            .timeout(std::time::Duration::from_millis(1500))
            .json(&payload)
            .send()
            .await;
    });
}

/// Axum middleware that attaches `TraceContext` to the request, injects `trace_id`
/// and `request_id` into the active `tracing` span, records HTTP metrics, and
/// exports the server span to Tempo.
pub async fn trace_middleware(mut req: Request, next: Next) -> Response {
    let ctx = TraceContext::from_headers(req.headers());
    let method = req.method().to_string();
    let path = req.uri().path().to_string();
    let start_ns = now_unix_nano();
    let start_instant = std::time::Instant::now();

    req.extensions_mut().insert(ctx.clone());

    let span = tracing::info_span!(
        "http_request",
        service = "backend",
        request_id = %ctx.request_id,
        trace_id = %ctx.trace_id,
        span_id = %ctx.span_id,
        method = %method,
        path = %path
    );

    let mut response = next.run(req).instrument(span).await;

    let status = response.status().as_u16();
    let elapsed = start_instant.elapsed().as_secs_f64();

    if path != "/metrics" {
        crate::metrics::record_http_request(&method, &path, status, elapsed);
        export_span(
            "zkpool-backend",
            &ctx,
            format!("{} {}", method, path),
            2,
            start_ns,
            now_unix_nano(),
            status,
            vec![("http.method", method), ("http.target", path)],
        );
    }

    if let Ok(val) = HeaderValue::from_str(&ctx.request_id) {
        response
            .headers_mut()
            .insert(HeaderName::from_static("x-request-id"), val);
    }
    if let Ok(val) = HeaderValue::from_str(&ctx.traceparent()) {
        response
            .headers_mut()
            .insert(HeaderName::from_static("traceparent"), val);
    }

    response
}
