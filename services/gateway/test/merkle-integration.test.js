import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/app.js";
import { buildApp as buildMerkleApp } from "../../merkle/src/app.js";

const HEX64_RE = /^[0-9a-f]{64}$/;
const ZERO_HEX64 = "0".repeat(64);
const ONE_HEX64 = "0".repeat(63) + "1";

describe("Gateway <-> Real Merkle Service Contract", () => {
  let merkleApp;
  let merkleUrl;
  let gateway;
  let gatewayUrl;

  before(async () => {
    merkleApp = await buildMerkleApp({ logger: false });
    merkleUrl = await merkleApp.listen({ port: 0, host: "127.0.0.1" });

    gateway = buildServer({
      logger: false,
      upstreams: {
        backend: "http://127.0.0.1:1",
        prover: "http://127.0.0.1:1",
        merkle: merkleUrl,
      },
    });

    gatewayUrl = await new Promise((resolve) => {
      gateway.listen(0, "127.0.0.1", () => {
        const addr = gateway.address();
        resolve("http://127.0.0.1:" + addr.port);
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => gateway.close(() => resolve()));
    await merkleApp.close();
  });

  it("computes Poseidon2 root and proof through gateway -> merkle", async () => {
    const hashResp = await fetch(gatewayUrl + "/merkle/hash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ left: ZERO_HEX64, right: ONE_HEX64 }),
    });
    assert.equal(hashResp.status, 200);
    const { hash } = await hashResp.json();
    assert.match(hash, HEX64_RE);

    const rootResp = await fetch(gatewayUrl + "/merkle/root", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commitments: [hash] }),
    });
    assert.equal(rootResp.status, 200);
    const { root } = await rootResp.json();
    assert.match(root, HEX64_RE);

    const proofResp = await fetch(gatewayUrl + "/merkle/proof", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commitments: [hash], leaf_index: 0 }),
    });
    assert.equal(proofResp.status, 200);
    const proofBody = await proofResp.json();
    assert.equal(proofBody.proof.length, 20);
    assert.equal(proofBody.is_even.length, 20);
    assert.equal(proofBody.is_even[0], true);
  });
});
