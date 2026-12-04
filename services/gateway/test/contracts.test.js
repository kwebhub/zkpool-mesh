import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { buildServer } from "../src/app.js";

const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX_RE = /^[0-9a-f]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+=*$/;

const ZERO_HEX64 = "0".repeat(64);
const SAMPLE_COMMITMENT = "1a".repeat(32);

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve("http://127.0.0.1:" + addr.port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (chunks.length === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function jsonReply(res, status, data) {
  const raw = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

const Contracts = {
  assertBackendHealth(body) {
    assert.ok(body.status === "ok" || body.status === "degraded");
    assert.equal(typeof body.db, "boolean");
    assert.equal(typeof body.version, "string");
  },

  assertCommitmentsResponse(body) {
    assert.equal(typeof body.pool_address, "string");
    assert.equal(typeof body.count, "number");
    assert.ok(Array.isArray(body.commitments));
    assert.equal(body.count, body.commitments.length);
    for (const item of body.commitments) {
      assert.equal(typeof item.id, "number");
      assert.equal(typeof item.leaf_index, "number");
      assert.match(item.commitment, HEX64_RE);
      assert.equal(typeof item.pool_address, "string");
      assert.ok(item.tx_signature === null || typeof item.tx_signature === "string");
      assert.equal(typeof item.created_at, "string");
    }
  },

  assertRootResponse(body) {
    assert.equal(typeof body.pool_address, "string");
    assert.ok(body.root === null || HEX64_RE.test(body.root));
  },

  assertProofResponse(body) {
    assert.equal(typeof body.pool_address, "string");
    assert.equal(typeof body.leaf_index, "number");
    assert.ok(Array.isArray(body.proof));
    assert.equal(body.proof.length, 20);
    for (const h of body.proof) assert.match(h, HEX64_RE);
    assert.ok(Array.isArray(body.is_even));
    assert.equal(body.is_even.length, 20);
    for (const flag of body.is_even) assert.equal(typeof flag, "boolean");
  },

  assertWithdrawRequest(body) {
    const hex64Fields = [
      "root",
      "nullifier_hash",
      "recipient_binding",
      "nullifier",
      "secret",
      "note_secret",
    ];
    for (const f of hex64Fields) {
      assert.match(body[f], HEX64_RE, f + " must be 64-char bare hex");
    }
    for (const f of ["recipient", "amount", "total_amount"]) {
      assert.match(body[f], HEX_RE, f + " must be bare hex");
      assert.ok(body[f].length <= 64);
    }
    assert.ok(Array.isArray(body.merkle_proof) && body.merkle_proof.length === 20);
    assert.ok(Array.isArray(body.is_even) && body.is_even.length === 20);
    assert.ok(Array.isArray(body.splits) && (body.splits.length === 1 || body.splits.length === 3));
    assert.equal(typeof body.note_index, "number");
    assert.ok(body.note_index >= 0 && body.note_index < body.splits.length);
  },

  assertWithdrawResponse(body) {
    assert.equal(typeof body.proof, "string");
    assert.match(body.proof, BASE64_RE);
    assert.equal(typeof body.public_witness, "string");
    assert.match(body.public_witness, BASE64_RE);
  },

  assertProverResponse(body) {
    assert.equal(typeof body.proof, "string");
    assert.match(body.proof, HEX_RE);
    assert.equal(typeof body.public_witness, "string");
    assert.match(body.public_witness, HEX_RE);
  },
};

describe("API Gateway & Microservice Contracts", () => {
  let mockBackend;
  let mockMerkle;
  let mockProver;
  let gateway;
  let gatewayUrl;

  before(async () => {
    mockBackend = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/api/health") {
        return jsonReply(res, 200, { status: "ok", db: true, version: "0.1.0" });
      }
      if (req.method === "GET" && url.pathname === "/api/commitments") {
        const pool = url.searchParams.get("pool_address") || "defaultPool11111111111111111111111111111111";
        return jsonReply(res, 200, {
          pool_address: pool,
          count: 1,
          commitments: [
            {
              id: 1,
              leaf_index: 0,
              commitment: SAMPLE_COMMITMENT,
              pool_address: pool,
              tx_signature: "5KtPn1LGuxhFiwjxErkxTb3X...",
              created_at: "2026-12-03T10:00:00Z",
            },
          ],
        });
      }
      if (req.method === "GET" && url.pathname === "/api/root") {
        const pool = url.searchParams.get("pool_address") || "defaultPool11111111111111111111111111111111";
        return jsonReply(res, 200, { pool_address: pool, root: SAMPLE_COMMITMENT });
      }
      if (req.method === "GET" && url.pathname === "/api/proof") {
        const pool = url.searchParams.get("pool_address") || "defaultPool11111111111111111111111111111111";
        const leafIndex = Number(url.searchParams.get("leaf_index") ?? 0);
        return jsonReply(res, 200, {
          pool_address: pool,
          leaf_index: leafIndex,
          proof: Array(20).fill(ZERO_HEX64),
          is_even: Array(20).fill(true),
        });
      }
      if (req.method === "POST" && url.pathname === "/api/root-preview") {
        const body = await readJsonBody(req);
        if (!body || !Array.isArray(body.commitments)) {
          return jsonReply(res, 400, { error: "invalid commitments" });
        }
        return jsonReply(res, 200, { root: SAMPLE_COMMITMENT });
      }
      if (req.method === "POST" && url.pathname === "/api/withdraw") {
        const body = await readJsonBody(req);
        try {
          Contracts.assertWithdrawRequest(body);
        } catch (err) {
          return jsonReply(res, 400, { error: err.message });
        }
        return jsonReply(res, 200, {
          proof: Buffer.alloc(388, 1).toString("base64"),
          public_witness: Buffer.alloc(204, 2).toString("base64"),
        });
      }
      return jsonReply(res, 404, { error: "not found" });
    });

    mockMerkle = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") {
        return jsonReply(res, 200, { status: "ok" });
      }
      if (req.method === "POST" && url.pathname === "/root") {
        const body = await readJsonBody(req);
        if (!body || !Array.isArray(body.commitments) || !body.commitments.every((c) => HEX64_RE.test(c))) {
          return jsonReply(res, 400, { error: "commitments must be 64-char bare hex" });
        }
        return jsonReply(res, 200, { root: SAMPLE_COMMITMENT });
      }
      if (req.method === "POST" && url.pathname === "/proof") {
        const body = await readJsonBody(req);
        if (!body || !Array.isArray(body.commitments) || typeof body.leaf_index !== "number") {
          return jsonReply(res, 400, { error: "invalid proof request" });
        }
        return jsonReply(res, 200, {
          proof: Array(20).fill(ZERO_HEX64),
          is_even: Array(20).fill(false),
        });
      }
      return jsonReply(res, 404, { error: "not found" });
    });

    mockProver = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") {
        return jsonReply(res, 200, { status: "ok" });
      }
      if (req.method === "POST" && url.pathname === "/prove") {
        const body = await readJsonBody(req);
        try {
          Contracts.assertWithdrawRequest(body);
        } catch (err) {
          return jsonReply(res, 400, { error: err.message });
        }
        return jsonReply(res, 200, {
          proof: "aa".repeat(388),
          public_witness: "bb".repeat(204),
        });
      }
      return jsonReply(res, 404, { error: "not found" });
    });

    const [backendUrl, merkleUrl, proverUrl] = await Promise.all([
      listen(mockBackend),
      listen(mockMerkle),
      listen(mockProver),
    ]);

    gateway = buildServer({
      logger: false,
      upstreams: {
        backend: backendUrl,
        merkle: merkleUrl,
        prover: proverUrl,
      },
    });
    gatewayUrl = await listen(gateway);
  });

  after(async () => {
    await Promise.all([
      close(gateway),
      close(mockBackend),
      close(mockMerkle),
      close(mockProver),
    ]);
  });

  it("aggregates health across backend, prover, and merkle", async () => {
    const resp = await fetch(gatewayUrl + "/health");
    assert.equal(resp.status, 200);
    assert.ok(resp.headers.get("x-request-id"));
    const data = await resp.json();
    assert.equal(data.status, "ok");
    assert.equal(data.gateway, "ok");
    assert.equal(data.upstreams.backend.ok, true);
    assert.equal(data.upstreams.prover.ok, true);
    assert.equal(data.upstreams.merkle.ok, true);
  });

  it("enforces backend GET contracts via /api/* routes", async () => {
    const healthResp = await fetch(gatewayUrl + "/api/health");
    assert.equal(healthResp.status, 200);
    assert.equal(healthResp.headers.get("x-upstream-service"), "backend");
    Contracts.assertBackendHealth(await healthResp.json());

    const commitsResp = await fetch(gatewayUrl + "/api/commitments?pool_address=TestPool123");
    assert.equal(commitsResp.status, 200);
    const commits = await commitsResp.json();
    assert.equal(commits.pool_address, "TestPool123");
    Contracts.assertCommitmentsResponse(commits);

    const rootResp = await fetch(gatewayUrl + "/api/root?pool_address=TestPool123");
    assert.equal(rootResp.status, 200);
    Contracts.assertRootResponse(await rootResp.json());
    const proofResp = await fetch(gatewayUrl + "/api/proof?leaf_index=0&pool_address=TestPool123");
    assert.equal(proofResp.status, 200);
    Contracts.assertProofResponse(await proofResp.json());
  });
  it("enforces POST /api/withdraw contract (6 public + 7 private inputs -> base64 proof)", async () => {
    const validWithdraw = {
      root: SAMPLE_COMMITMENT,
      nullifier_hash: "2b".repeat(32),
      recipient: "3c".repeat(32),
      recipient_binding: "4d".repeat(32),
      amount: "0f4240",
      total_amount: "2dc6c0",
      nullifier: "5e".repeat(32),
      secret: "6f".repeat(32),
      note_secret: "7a".repeat(32),
      merkle_proof: Array(20).fill(ZERO_HEX64),
      is_even: Array(20).fill(true),
      splits: ["0f4240", "0f4240", "0f4240"],
      note_index: 1,
    };
    const resp = await fetch(gatewayUrl + "/api/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-Id": "contract-test-req-1" },
      body: JSON.stringify(validWithdraw),
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-request-id"), "contract-test-req-1");
    assert.equal(resp.headers.get("x-upstream-service"), "backend");
    const body = await resp.json();
    Contracts.assertWithdrawResponse(body);
  });
  it("routes /merkle/* and /prover/* with prefix stripping and validates contracts", async () => {
    const merkleRootResp = await fetch(gatewayUrl + "/merkle/root", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commitments: [SAMPLE_COMMITMENT] }),
    });
    assert.equal(merkleRootResp.status, 200);
    assert.equal(merkleRootResp.headers.get("x-upstream-service"), "merkle");
    const merkleRoot = await merkleRootResp.json();
    assert.match(merkleRoot.root, HEX64_RE);
    const proverResp = await fetch(gatewayUrl + "/prover/prove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        root: SAMPLE_COMMITMENT,
        nullifier_hash: "2b".repeat(32),
        recipient: "3c".repeat(32),
        recipient_binding: "4d".repeat(32),
        amount: "0f4240",
        total_amount: "0f4240",
        nullifier: "5e".repeat(32),
        secret: "6f".repeat(32),
        note_secret: "7a".repeat(32),
        merkle_proof: Array(20).fill(ZERO_HEX64),
        is_even: Array(20).fill(true),
        splits: ["0f4240"],
        note_index: 0,
      }),
    });
    assert.equal(proverResp.status, 200);
    assert.equal(proverResp.headers.get("x-upstream-service"), "prover");
    Contracts.assertProverResponse(await proverResp.json());
  });
  it("returns 503 on /health and 502 on route when an upstream is unreachable", async () => {
    const degradedGateway = buildServer({
      logger: false,
      upstreams: {
        backend: "http://127.0.0.1:1",
        merkle: "http://127.0.0.1:1",
        prover: "http://127.0.0.1:1",
      },
    });
    const url = await listen(degradedGateway);
    try {
      const healthResp = await fetch(url + "/health");
      assert.equal(healthResp.status, 503);
      const healthBody = await healthResp.json();
      assert.equal(healthBody.status, "degraded");
      const apiResp = await fetch(url + "/api/root");
      assert.equal(apiResp.status, 502);
      const apiBody = await apiResp.json();
      assert.equal(apiBody.service, "backend");
    } finally {
      await close(degradedGateway);
    }
  });
  it("returns 404 for unknown routes and exposes Prometheus /metrics", async () => {
    const notFound = await fetch(gatewayUrl + "/unknown/endpoint");
    assert.equal(notFound.status, 404);
    const metricsResp = await fetch(gatewayUrl + "/metrics");
    assert.equal(metricsResp.status, 200);
    const metricsText = await metricsResp.text();
    assert.match(metricsText, /gateway_requests_total/);
  });
});
