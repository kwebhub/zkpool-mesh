//! Fastify app builder for the Merkle service.

import Fastify from "fastify";
import cors from "@fastify/cors";
import crypto from "node:crypto";
import { poseidon2Hash } from "./poseidon.js";
import { computeRoot, computeProof, TREE_DEPTH } from "./merkle.js";
import { computeHashes } from "./hashes.js";

const HEX64_RE = /^[0-9a-f]{64}$/;
const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;
const HISTOGRAM_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

function isHex64(s) {
  return typeof s === "string" && HEX64_RE.test(s);
}

function parseOrCreateTrace(headers = {}) {
  const raw = headers.traceparent || "";
  const m = typeof raw === "string" ? TRACEPARENT_RE.exec(raw.trim()) : null;
  if (m && m[2] !== "0".repeat(32) && m[3] !== "0".repeat(16)) {
    return {
      version: m[1].toLowerCase(),
      traceId: m[2].toLowerCase(),
      parentSpanId: m[3].toLowerCase(),
      spanId: crypto.randomBytes(8).toString("hex"),
      traceFlags: m[4].toLowerCase(),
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

function exportMerkleSpan({ traceCtx, name, startNs, endNs, statusCode, route, requestId }) {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return;
  const url = endpoint.replace(/\/$/, "") + "/v1/traces";
  const span = {
    traceId: traceCtx.traceId,
    spanId: traceCtx.spanId,
    name,
    kind: 2,
    startTimeUnixNano: startNs,
    endTimeUnixNano: endNs,
    attributes: [
      { key: "http.route", value: { stringValue: route } },
      { key: "http.status_code", value: { intValue: String(statusCode) } },
      { key: "zkpool.request_id", value: { stringValue: requestId } },
    ],
    status: { code: statusCode >= 500 ? 2 : 1 },
  };
  if (traceCtx.parentSpanId) {
    span.parentSpanId = traceCtx.parentSpanId;
  }
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: "zkpool-merkle" } }],
          },
          scopeSpans: [{ scope: { name: "zkpool-merkle", version: "1.0.0" }, spans: [span] }],
        },
      ],
    }),
    signal: AbortSignal.timeout(1500),
  }).catch(() => { });
}

export async function buildApp({ logger = true } = {}) {
  const app = Fastify({ logger: false });

  const requestsTotal = new Map();
  const durationHist = new Map();

  function recordMetric(route, status, durationSec) {
    const reqKey = [route, status].join("|");
    requestsTotal.set(reqKey, (requestsTotal.get(reqKey) || 0) + 1);

    let entry = durationHist.get(route);
    if (!entry) {
      entry = { buckets: new Array(HISTOGRAM_BUCKETS.length).fill(0), sum: 0, count: 0 };
      durationHist.set(route, entry);
    }
    entry.sum += durationSec;
    entry.count += 1;
    for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
      if (durationSec <= HISTOGRAM_BUCKETS[i]) {
        entry.buckets[i] += 1;
      }
    }
  }

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] || crypto.randomUUID();
    const traceCtx = parseOrCreateTrace(req.headers);
    const traceparent = [traceCtx.version, traceCtx.traceId, traceCtx.spanId, traceCtx.traceFlags].join("-");
    req.zkObs = {
      requestId,
      traceCtx,
      traceparent,
      startPerf: performance.now(),
      startNs: (BigInt(Date.now()) * 1_000_000n).toString(),
    };
    reply.header("X-Request-Id", requestId);
    reply.header("traceparent", traceparent);
  });

  app.addHook("onResponse", async (req, reply) => {
    const obs = req.zkObs;
    if (!obs) return;
    const route = req.routeOptions?.url || req.url;
    if (route === "/metrics") return;
    const durationSec = (performance.now() - obs.startPerf) / 1000;
    const endNs = (BigInt(Date.now()) * 1_000_000n).toString();
    recordMetric(route, reply.statusCode, durationSec);

    exportMerkleSpan({
      traceCtx: obs.traceCtx,
      name: req.method + " " + route,
      startNs: obs.startNs,
      endNs,
      statusCode: reply.statusCode,
      route,
      requestId: obs.requestId,
    });

    if (logger) {
      console.log(
        JSON.stringify({
          level: reply.statusCode >= 500 ? "error" : "info",
          service: "merkle",
          request_id: obs.requestId,
          trace_id: obs.traceCtx.traceId,
          span_id: obs.traceCtx.spanId,
          method: req.method,
          path: route,
          status: reply.statusCode,
          duration_ms: Math.round(durationSec * 10000) / 10,
        })
      );
    }
  });

  await app.register(cors, { origin: true });

  // --- GET /health ---
  app.get("/health", async () => ({ status: "ok" }));

  // --- GET /metrics ---
  app.get("/metrics", async (_req, reply) => {
    const lines = [
      "# HELP merkle_requests_total Total HTTP requests handled by merkle service",
      "# TYPE merkle_requests_total counter",
    ];
    for (const [key, val] of requestsTotal.entries()) {
      const [route, status] = key.split("|");
      lines.push('merkle_requests_total{route="' + route + '",status="' + status + '"} ' + val);
    }
    lines.push(
      "# HELP merkle_request_duration_seconds Merkle service request latency in seconds",
      "# TYPE merkle_request_duration_seconds histogram"
    );
    for (const [route, entry] of durationHist.entries()) {
      for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
        lines.push(
          'merkle_request_duration_seconds_bucket{route="' + route + '",le="' + HISTOGRAM_BUCKETS[i] + '"} ' + entry.buckets[i]
        );
      }
      lines.push('merkle_request_duration_seconds_bucket{route="' + route + '",le="+Inf"} ' + entry.count);
      lines.push('merkle_request_duration_seconds_sum{route="' + route + '"} ' + entry.sum.toFixed(6));
      lines.push('merkle_request_duration_seconds_count{route="' + route + '"} ' + entry.count);
    }
    return reply
      .header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
      .send(lines.join("\n") + "\n");
  });

  // --- POST /hash ---
  app.post("/hash", async (req, reply) => {
    const { left, right } = req.body ?? {};
    if (!isHex64(left) || !isHex64(right)) {
      return reply.code(400).send({
        error: "left and right must be 64-char bare hex strings (no 0x)",
      });
    }
    const hash = await poseidon2Hash(left, right);
    return { hash };
  });

  // --- POST /hashes ---
  app.post("/hashes", async (req, reply) => {
    const { nullifier, secret, amount } = req.body ?? {};
    if (!isHex64(nullifier) || !isHex64(secret) || !isHex64(amount)) {
      return reply.code(400).send({
        error: "nullifier, secret and amount must be 64-char bare hex strings (no 0x)",
      });
    }
    const result = await computeHashes(nullifier, secret, amount);
    return result;
  });

  // --- POST /root ---
  app.post("/root", async (req, reply) => {
    const { commitments } = req.body ?? {};
    if (!Array.isArray(commitments) || !commitments.every(isHex64)) {
      return reply.code(400).send({
        error: "commitments must be an array of 64-char bare hex strings (no 0x)",
      });
    }
    if (commitments.length > 2 ** TREE_DEPTH) {
      return reply.code(400).send({
        error: "too many commitments: " + commitments.length + " > 2^" + TREE_DEPTH,
      });
    }
    const root = await computeRoot(commitments);
    return { root };
  });

  // --- POST /proof ---
  app.post("/proof", async (req, reply) => {
    const { commitments, leaf_index } = req.body ?? {};
    if (!Array.isArray(commitments) || !commitments.every(isHex64)) {
      return reply.code(400).send({
        error: "commitments must be an array of 64-char bare hex strings (no 0x)",
      });
    }
    if (
      typeof leaf_index !== "number" ||
      !Number.isInteger(leaf_index) ||
      leaf_index < 0 ||
      leaf_index >= commitments.length
    ) {
      return reply.code(400).send({
        error: "leaf_index must be an integer in [0, " + commitments.length + ")",
      });
    }
    const { proof, isEven } = await computeProof(commitments, leaf_index);
    return { proof, is_even: isEven };
  });

  return app;
}
