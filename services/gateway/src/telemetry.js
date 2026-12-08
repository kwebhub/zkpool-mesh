import crypto from "node:crypto";

const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

export function parseOrCreateTraceContext(headers = {}) {
  const raw = headers.traceparent || headers.Traceparent || "";
  const match = typeof raw === "string" ? TRACEPARENT_RE.exec(raw.trim()) : null;
  if (match && match[2] !== "0".repeat(32) && match[3] !== "0".repeat(16)) {
    return {
      version: match[1].toLowerCase(),
      traceId: match[2].toLowerCase(),
      parentSpanId: match[3].toLowerCase(),
      spanId: crypto.randomBytes(8).toString("hex"),
      traceFlags: match[4].toLowerCase(),
    };
  }
  return {
    version: "00",
    traceId: crypto.randomBytes(16).toString("hex"),
    parentSpanId: null,
    spanId: crypto.randomBytes(8).toString("hex"),
    traceFlags: "01",
  };
}

export function formatTraceparent(ctx, spanId = ctx.spanId) {
  return `${ctx.version}-${ctx.traceId}-${spanId}-${ctx.traceFlags}`;
}

export function childSpanContext(parentCtx) {
  const childId = crypto.randomBytes(8).toString("hex");
  return {
    ...parentCtx,
    parentSpanId: parentCtx.spanId,
    spanId: childId,
  };
}

export function nowUnixNano() {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

export function exportSpan({
  serviceName,
  traceId,
  spanId,
  parentSpanId,
  name,
  kind = 2,
  startTimeUnixNano,
  endTimeUnixNano,
  attributes = {},
  statusCode = 1,
  statusMessage = "",
}) {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return;

  const url = endpoint.replace(/\/$/, "") + "/v1/traces";
  const attrs = Object.entries(attributes)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([key, val]) => {
      if (typeof val === "number" && Number.isInteger(val)) {
        return { key, value: { intValue: String(val) } };
      }
      if (typeof val === "number") {
        return { key, value: { doubleValue: val } };
      }
      if (typeof val === "boolean") {
        return { key, value: { boolValue: val } };
      }
      return { key, value: { stringValue: String(val) } };
    });

  const span = {
    traceId,
    spanId,
    name,
    kind,
    startTimeUnixNano,
    endTimeUnixNano,
    attributes: attrs,
    status: statusMessage ? { code: statusCode, message: statusMessage } : { code: statusCode },
  };
  if (parentSpanId) {
    span.parentSpanId = parentSpanId;
  }

  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: serviceName } },
            { key: "deployment.environment", value: { stringValue: process.env.DEPLOYMENT_ENV || "local" } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "zkpool-telemetry", version: "1.0.0" },
            spans: [span],
          },
        ],
      },
    ],
  };

  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(1500),
  }).catch(() => { });
}
