import http from "node:http";
import crypto from "node:crypto";
import {
  parseOrCreateTraceContext,
  formatTraceparent,
  childSpanContext,
  nowUnixNano,
  exportSpan,
} from "./telemetry.js";

const HISTOGRAM_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 30, 65];

function getEnvConfig() {
  return {
    upstreams: {
      backend:
        process.env.GATEWAY_BACKEND_URL ||
        process.env.BACKEND_URL ||
        "http://127.0.0.1:4001",
      prover:
        process.env.GATEWAY_PROVER_URL ||
        process.env.PROVER_URL ||
        "http://127.0.0.1:4002",
      merkle:
        process.env.GATEWAY_MERKLE_URL ||
        process.env.MERKLE_URL ||
        "http://127.0.0.1:4003",
    },
    timeouts: {
      backend: Number(process.env.GATEWAY_BACKEND_TIMEOUT_MS || 65000),
      prover: Number(process.env.GATEWAY_PROVER_TIMEOUT_MS || 65000),
      merkle: Number(process.env.GATEWAY_MERKLE_TIMEOUT_MS || 10000),
      health: Number(process.env.GATEWAY_HEALTH_TIMEOUT_MS || 2000),
    },
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Request-Id, traceparent"
  );
  res.setHeader("Access-Control-Expose-Headers", "X-Request-Id, X-Upstream-Service, traceparent");
}

function resolveRoute(pathname, timeouts) {
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return {
      service: "backend",
      targetPath: pathname,
      timeoutMs: timeouts.backend,
    };
  }
  if (pathname === "/merkle" || pathname.startsWith("/merkle/")) {
    const stripped = pathname.slice("/merkle".length) || "/";
    return {
      service: "merkle",
      targetPath: stripped,
      timeoutMs: timeouts.merkle,
    };
  }
  if (pathname === "/prover" || pathname.startsWith("/prover/")) {
    const stripped = pathname.slice("/prover".length) || "/";
    return {
      service: "prover",
      targetPath: stripped,
      timeoutMs: timeouts.prover,
    };
  }
  return null;
}

async function checkUpstreamHealth(name, baseUrl, path, timeoutMs, requestId, traceparent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const resp = await fetch(baseUrl + path, {
      method: "GET",
      headers: {
        "X-Request-Id": requestId,
        traceparent,
      },
      signal: controller.signal,
    });
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    let body = null;
    try {
      body = await resp.json();
    } catch {
      body = null;
    }
    return {
      service: name,
      ok: resp.ok,
      status: resp.status,
      latency_ms: latencyMs,
      details: body,
    };
  } catch (err) {
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    return {
      service: name,
      ok: false,
      status: 502,
      latency_ms: latencyMs,
      error: err.name === "AbortError" ? "timeout" : err.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function buildServer(options = {}) {
  const envCfg = getEnvConfig();
  const upstreams = {
    ...envCfg.upstreams,
    ...(options.upstreams || {}),
  };
  const timeouts = {
    ...envCfg.timeouts,
    ...(options.timeouts || {}),
  };
  const logger = options.logger ?? true;

  const metrics = {
    requestsTotal: new Map(),
    upstreamErrorsTotal: new Map(),
    durationHistograms: new Map(),
  };

  function incMetric(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
  }

  function observeDuration(service, method, route, durationSec) {
    const key = [service, method, route].join("|");
    let entry = metrics.durationHistograms.get(key);
    if (!entry) {
      entry = {
        buckets: new Array(HISTOGRAM_BUCKETS.length).fill(0),
        sum: 0,
        count: 0,
      };
      metrics.durationHistograms.set(key, entry);
    }
    entry.sum += durationSec;
    entry.count += 1;
    for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
      if (durationSec <= HISTOGRAM_BUCKETS[i]) {
        entry.buckets[i] += 1;
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqStartNs = nowUnixNano();
    const reqStartPerf = performance.now();
    const requestId = req.headers["x-request-id"] || crypto.randomUUID();
    const traceCtx = parseOrCreateTraceContext(req.headers);
    const traceparent = formatTraceparent(traceCtx);

    res.setHeader("X-Request-Id", requestId);
    res.setHeader("traceparent", traceparent);
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const pathname = parsedUrl.pathname;
    const search = parsedUrl.search;

    if (req.method === "GET" && pathname === "/health") {
      const [backend, prover, merkle] = await Promise.all([
        checkUpstreamHealth("backend", upstreams.backend, "/api/health", timeouts.health, requestId, traceparent),
        checkUpstreamHealth("prover", upstreams.prover, "/health", timeouts.health, requestId, traceparent),
        checkUpstreamHealth("merkle", upstreams.merkle, "/health", timeouts.health, requestId, traceparent),
      ]);
      const allHealthy = backend.ok && prover.ok && merkle.ok;
      const status = allHealthy ? 200 : 503;
      const durationSec = (performance.now() - reqStartPerf) / 1000;
      incMetric(metrics.requestsTotal, "gateway|GET|/health|" + status);
      observeDuration("gateway", "GET", "/health", durationSec);
      return sendJson(res, status, {
        status: allHealthy ? "ok" : "degraded",
        gateway: "ok",
        upstreams: {
          backend,
          prover,
          merkle,
        },
      });
    }

    if (req.method === "GET" && pathname === "/metrics") {
      const lines = [
        "# HELP gateway_requests_total Total HTTP requests routed by the API gateway",
        "# TYPE gateway_requests_total counter",
      ];
      for (const [key, val] of metrics.requestsTotal.entries()) {
        const [service, method, route, status] = key.split("|");
        lines.push(
          'gateway_requests_total{service="' + service + '",method="' + method + '",route="' + route + '",status="' + status + '"} ' + val
        );
      }
      lines.push(
        "# HELP gateway_upstream_errors_total Total upstream proxy errors",
        "# TYPE gateway_upstream_errors_total counter"
      );
      for (const [service, val] of metrics.upstreamErrorsTotal.entries()) {
        lines.push('gateway_upstream_errors_total{service="' + service + '"} ' + val);
      }
      lines.push(
        "# HELP gateway_http_request_duration_seconds HTTP request latency in seconds",
        "# TYPE gateway_http_request_duration_seconds histogram"
      );
      for (const [key, entry] of metrics.durationHistograms.entries()) {
        const [service, method, route] = key.split("|");
        const baseLabels = 'service="' + service + '",method="' + method + '",route="' + route + '"';
        for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
          lines.push(
            "gateway_http_request_duration_seconds_bucket{" + baseLabels + ',le="' + HISTOGRAM_BUCKETS[i] + '"} ' + entry.buckets[i]
          );
        }
        lines.push(
          "gateway_http_request_duration_seconds_bucket{" + baseLabels + ',le="+Inf"} ' + entry.count
        );
        lines.push("gateway_http_request_duration_seconds_sum{" + baseLabels + "} " + entry.sum.toFixed(6));
        lines.push("gateway_http_request_duration_seconds_count{" + baseLabels + "} " + entry.count);
      }

      const body = lines.join("\n") + "\n";
      res.writeHead(200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    const route = resolveRoute(pathname, timeouts);
    if (!route) {
      const durationSec = (performance.now() - reqStartPerf) / 1000;
      incMetric(metrics.requestsTotal, "gateway|" + req.method + "|unknown|404");
      observeDuration("gateway", req.method, "unknown", durationSec);
      return sendJson(res, 404, {
        error: "route not found",
        path: pathname,
      });
    }

    res.setHeader("X-Upstream-Service", route.service);
    const upstreamBase = upstreams[route.service];
    const targetUrl = upstreamBase + route.targetPath + search;
    const upstreamSpan = childSpanContext(traceCtx);
    const upstreamTraceparent = formatTraceparent(upstreamSpan);

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    const remoteIp = req.socket.remoteAddress || "127.0.0.1";
    const existingForwardedFor = req.headers["x-forwarded-for"];
    const forwardedFor = existingForwardedFor
      ? existingForwardedFor + ", " + remoteIp
      : remoteIp;

    const forwardHeaders = {
      "X-Request-Id": requestId,
      traceparent: upstreamTraceparent,
      "X-Forwarded-For": forwardedFor,
      "X-Forwarded-Proto": req.headers["x-forwarded-proto"] || "http",
    };
    if (req.headers["content-type"]) {
      forwardHeaders["Content-Type"] = req.headers["content-type"];
    }
    if (req.headers.accept) {
      forwardHeaders["Accept"] = req.headers.accept;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), route.timeoutMs);
    const upstreamStartNs = nowUnixNano();
    try {
      const upstreamResp = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : rawBody,
        signal: controller.signal,
      });
      const respBuffer = Buffer.from(await upstreamResp.arrayBuffer());
      const contentType =
        upstreamResp.headers.get("content-type") || "application/json; charset=utf-8";
      const endNs = nowUnixNano();
      const durationSec = (performance.now() - reqStartPerf) / 1000;
      incMetric(
        metrics.requestsTotal,
        [route.service, req.method, route.targetPath, upstreamResp.status].join("|")
      );
      observeDuration(route.service, req.method, route.targetPath, durationSec);
      const isError = upstreamResp.status >= 500;
      exportSpan({
        serviceName: "zkpool-gateway",
        traceId: traceCtx.traceId,
        spanId: upstreamSpan.spanId,
        parentSpanId: traceCtx.spanId,
        name: "proxy " + route.service + " " + req.method + " " + route.targetPath,
        kind: 3,
        startTimeUnixNano: upstreamStartNs,
        endTimeUnixNano: endNs,
        attributes: {
          "http.method": req.method,
          "http.url": targetUrl,
          "http.status_code": upstreamResp.status,
          "peer.service": route.service,
          "zkpool.request_id": requestId,
        },
        statusCode: isError ? 2 : 1,
      });
      exportSpan({
        serviceName: "zkpool-gateway",
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: traceCtx.parentSpanId,
        name: req.method + " " + pathname,
        kind: 2,
        startTimeUnixNano: reqStartNs,
        endTimeUnixNano: endNs,
        attributes: {
          "http.method": req.method,
          "http.target": pathname,
          "http.status_code": upstreamResp.status,
          "zkpool.upstream": route.service,
          "zkpool.request_id": requestId,
        },
        statusCode: isError ? 2 : 1,
      });
      if (logger) {
        console.log(
          JSON.stringify({
            level: "info",
            service: "gateway",
            request_id: requestId,
            trace_id: traceCtx.traceId,
            span_id: traceCtx.spanId,
            method: req.method,
            path: pathname,
            upstream: route.service,
            target: route.targetPath + search,
            status: upstreamResp.status,
            duration_ms: Math.round(durationSec * 10000) / 10,
          })
        );
      }
      res.writeHead(upstreamResp.status, {
        "Content-Type": contentType,
        "Content-Length": respBuffer.length,
        "X-Request-Id": requestId,
        traceparent,
        "X-Upstream-Service": route.service,
      });
      res.end(respBuffer);
    } catch (err) {
      const isTimeout = err.name === "AbortError";
      const statusCode = isTimeout ? 504 : 502;
      const endNs = nowUnixNano();
      const durationSec = (performance.now() - reqStartPerf) / 1000;
      incMetric(metrics.upstreamErrorsTotal, route.service);
      incMetric(
        metrics.requestsTotal,
        [route.service, req.method, route.targetPath, statusCode].join("|")
      );
      observeDuration(route.service, req.method, route.targetPath, durationSec);
      exportSpan({
        serviceName: "zkpool-gateway",
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: traceCtx.parentSpanId,
        name: req.method + " " + pathname,
        kind: 2,
        startTimeUnixNano: reqStartNs,
        endTimeUnixNano: endNs,
        attributes: {
          "http.method": req.method,
          "http.target": pathname,
          "http.status_code": statusCode,
          "zkpool.upstream": route.service,
          "zkpool.request_id": requestId,
        },
        statusCode: 2,
        statusMessage: err.message,
      });
      if (logger) {
        console.error(
          JSON.stringify({
            level: "error",
            service: "gateway",
            request_id: requestId,
            trace_id: traceCtx.traceId,
            span_id: traceCtx.spanId,
            method: req.method,
            path: pathname,
            upstream: route.service,
            status: statusCode,
            duration_ms: Math.round(durationSec * 10000) / 10,
            error: err.message,
          })
        );
      }
      sendJson(
        res,
        statusCode,
        {
          error: isTimeout
            ? "upstream " + route.service + " gateway timeout"
            : "upstream " + route.service + " unreachable",
          service: route.service,
          request_id: requestId,
          trace_id: traceCtx.traceId,
        },
        { "X-Upstream-Service": route.service, traceparent }
      );
    } finally {
      clearTimeout(timer);
    }
  });
  return server;
}
