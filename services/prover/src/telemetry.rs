//! Lightweight W3C Trace Context propagation, Prometheus metrics, and OTLP HTTP/JSON span exporter.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    extract::Request,
    http::{header::HeaderName, HeaderValue},
    middleware::Next,
    response::Response,
};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tracing::Instrument;
use uuid::Uuid;

static PROVE_OK_TOTAL: AtomicU64 = AtomicU64::new(0);
static PROVE_ERR_TOTAL: AtomicU64 = AtomicU64::new(0);
static PROVE_DURATION_MS_SUM: AtomicU64 = AtomicU64::new(0);
static PROVE_DURATION_COUNT: AtomicU64 = AtomicU64::new(0);
static BUCKET_1S: AtomicU64 = AtomicU64::new(0);
static BUCKET_5S: AtomicU64 = AtomicU64::new(0);
static BUCKET_10S: AtomicU64 = AtomicU64::new(0);
static BUCKET_15S: AtomicU64 = AtomicU64::new(0);
static BUCKET_30S: AtomicU64 = AtomicU64::new(0);
static BUCKET_60S: AtomicU64 = AtomicU64::new(0);

pub fn record_prove(ok: bool, duration_secs: f64) {
    if ok {
        PROVE_OK_TOTAL.fetch_add(1, Ordering::Relaxed);
    } else {
        PROVE_ERR_TOTAL.fetch_add(1, Ordering::Relaxed);
    }
    let ms = (duration_secs * 1000.0) as u64;
    PROVE_DURATION_MS_SUM.fetch_add(ms, Ordering::Relaxed);
    PROVE_DURATION_COUNT.fetch_add(1, Ordering::Relaxed);

    if duration_secs <= 1.0 {
        BUCKET_1S.fetch_add(1, Ordering::Relaxed);
    }
    if duration_secs <= 5.0 {
        BUCKET_5S.fetch_add(1, Ordering::Relaxed);
    }
    if duration_secs <= 10.0 {
        BUCKET_10S.fetch_add(1, Ordering::Relaxed);
    }
    if duration_secs <= 15.0 {
        BUCKET_15S.fetch_add(1, Ordering::Relaxed);
    }
    if duration_secs <= 30.0 {
        BUCKET_30S.fetch_add(1, Ordering::Relaxed);
    }
    if duration_secs <= 60.0 {
        BUCKET_60S.fetch_add(1, Ordering::Relaxed);
    }
}

pub fn render_metrics() -> String {
    let ok = PROVE_OK_TOTAL.load(Ordering::Relaxed);
    let err = PROVE_ERR_TOTAL.load(Ordering::Relaxed);
    let count = PROVE_DURATION_COUNT.load(Ordering::Relaxed);
    let sum_secs = (PROVE_DURATION_MS_SUM.load(Ordering::Relaxed) as f64) / 1000.0;

    format!(
        concat!(
            "# HELP prover_requests_total Total Groth16 prove requests\n",
            "# TYPE prover_requests_total counter\n",
            "prover_requests_total{{status=\"200\"}} {}\n",
            "prover_requests_total{{status=\"500\"}} {}\n",
            "# HELP prover_proof_duration_seconds Groth16 proof generation latency in seconds\n",
            "# TYPE prover_proof_duration_seconds histogram\n",
            "prover_proof_duration_seconds_bucket{{le=\"1\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"5\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"10\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"15\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"30\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"60\"}} {}\n",
            "prover_proof_duration_seconds_bucket{{le=\"+Inf\"}} {}\n",
            "prover_proof_duration_seconds_sum {:.6}\n",
            "prover_proof_duration_seconds_count {}\n"
        ),
        ok,
        err,
        BUCKET_1S.load(Ordering::Relaxed),
        BUCKET_5S.load(Ordering::Relaxed),
        BUCKET_10S.load(Ordering::Relaxed),
        BUCKET_15S.load(Ordering::Relaxed),
        BUCKET_30S.load(Ordering::Relaxed),
        BUCKET_60S.load(Ordering::Relaxed),
        count,
        sum_secs,
        count
    )
}

#[derive(Debug, Clone)]
pub struct TraceContext {
    pub request_id: String,
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub trace_flags: String,
}

impl TraceContext {
    pub fn from_headers(headers: &axum::http::HeaderMap) -> Self {
        let request_id = headers
            .get("x-request-id")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let new_span_id = Uuid::new_v4().simple().to_string()[..16].to_string();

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
            trace_id: Uuid::new_v4().simple().to_string(),
            span_id: new_span_id,
            parent_span_id: None,
            trace_flags: "01".to_string(),
        }
    }

    pub fn traceparent(&self) -> String {
        format!("00-{}-{}-{}", self.trace_id, self.span_id, self.trace_flags)
    }
}

pub fn now_unix_nano() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

fn export_span_http(
    ctx: &TraceContext,
    name: String,
    start_ns: String,
    end_ns: String,
    status: u16,
) {
    let endpoint = match std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => return,
    };

    let stripped = endpoint
        .trim()
        .trim_start_matches("http://")
        .trim_end_matches('/');
    let (host_port, base_path) = match stripped.find('/') {
        Some(idx) => (&stripped[..idx], &stripped[idx..]),
        None => (stripped, ""),
    };
    let host_port = host_port.to_string();
    let path = format!("{}/v1/traces", base_path);

    let mut span = json!({
        "traceId": ctx.trace_id,
        "spanId": ctx.span_id,
        "name": name,
        "kind": 2,
        "startTimeUnixNano": start_ns,
        "endTimeUnixNano": end_ns,
        "attributes": [
            {"key": "http.status_code", "value": {"intValue": status.to_string()}},
            {"key": "zkpool.request_id", "value": {"stringValue": ctx.request_id}}
        ],
        "status": { "code": if status >= 500 { 2 } else { 1 } }
    });
    if let Some(ref parent) = ctx.parent_span_id {
        span["parentSpanId"] = json!(parent);
    }

    let body = json!({
        "resourceSpans": [{
            "resource": {
                "attributes": [{"key": "service.name", "value": {"stringValue": "zkpool-prover"}}]
            },
            "scopeSpans": [{
                "scope": {"name": "zkpool-prover", "version": env!("CARGO_PKG_VERSION")},
                "spans": [span]
            }]
        }]
    })
    .to_string();

    tokio::spawn(async move {
        if let Ok(Ok(mut stream)) = tokio::time::timeout(
            std::time::Duration::from_millis(1000),
            TcpStream::connect(&host_port),
        )
        .await
        {
            let req = format!(
                "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                path,
                host_port,
                body.len(),
                body
            );
            let _ = stream.write_all(req.as_bytes()).await;
            let mut buf = [0u8; 64];
            let _ = stream.read(&mut buf).await;
        }
    });
}

pub async fn trace_middleware(mut req: Request, next: Next) -> Response {
    let ctx = TraceContext::from_headers(req.headers());
    let method = req.method().to_string();
    let path = req.uri().path().to_string();
    let start_ns = now_unix_nano();
    let start_instant = std::time::Instant::now();

    req.extensions_mut().insert(ctx.clone());

    let span = tracing::info_span!(
        "http_request",
        service = "prover",
        request_id = %ctx.request_id,
        trace_id = %ctx.trace_id,
        span_id = %ctx.span_id,
        method = %method,
        path = %path
    );

    let mut response = next.run(req).instrument(span).await;
    let status = response.status().as_u16();
    let elapsed = start_instant.elapsed().as_secs_f64();

    if path == "/prove" {
        record_prove(status < 500, elapsed);
    }
    if path != "/metrics" {
        export_span_http(
            &ctx,
            format!("{} {}", method, path),
            start_ns,
            now_unix_nano(),
            status,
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
