# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com),
and this project adheres to [Semantic Versioning](https://semver.org).

## [Unreleased]

## - 2026-12-09

### Added

- **ZK Circuits (`circuits/`):** Noir Poseidon2 circuits (`hash2`, `hashes`, `withdrawal` with Merkle depth 20 and 3-way note split), `spec.json` contract, `scripts/validate-spec` CLI validator (17 rules), `scripts/sync-circuits`, and Sunspot Groth16 setup/verifier generation.
- **On-chain Solana Program (`onchain/`):** Anchor `zk_pool` program (`initialize`, `deposit`, `deposit_split`, `withdraw`), pool/vault/nullifier PDAs, CPI verification via `gnark-solana` Groth16 verifier, `scripts/pool-init`, and CLI E2E runners (`e2e-deposit`, `e2e-deposit-split`, `e2e-withdraw`).
- **Off-chain Services (`services/`):**
  - `merkle` (Node.js + Fastify + Redis): incremental depth-20 Poseidon2 Merkle tree (`@noir-lang/noir_js`).
  - `backend` (Rust + axum + PostgreSQL): Solana event indexer, commitment/root persistence, proof lookup, and rate-limited withdrawal proxy.
  - `prover` (Rust + axum): witness execution via `nargo` and 388-byte Groth16 proof generation via `sunspot`.
  - `gateway` (Node.js zero-dependency): unified API gateway (`:4000`), request validation, `X-Request-Id` / W3C `traceparent` propagation, and contract/integration test suite.
- **Frontend & E2E (`web/`):** Vue 3 + Vite + Pinia + TypeScript + Pug + SCSS SPA with `@solana/kit`, lazy WASM Poseidon2/hashes, Phantom wallet compatibility, and Playwright E2E test suite (`make test-web`).
- **Build & Local Stack (`scripts/`, `infra/`):** Modular `scripts/boot.sh` with offline Cargo/pnpm/image caching, `scripts/switch-network.sh` (`localnet` / `devnet`), Docker Compose stack, and modular Makefiles (`infra/mk/*.mk`).
- **Infrastructure as Code (`infra/terraform/`, `infra/ansible/`):** OpenTofu provisioning for Oracle Cloud Always Free ARM (`VM.Standard.A1.Flex`, VCN, reserved IP) and Ansible roles (`base_os`, `k3s`) for single-node K3s bootstrap with local systemd test harness.
- **Kubernetes Deployment (`infra/k8s/`):** Self-contained runtime container images (`Dockerfile.runtime`, `Dockerfile.node-runtime`), Helm chart (`zkpool-mesh`), `ingress-nginx` routing, and Bitnami `sealed-secrets`.
- **DevSecOps & GitOps (`.github/workflows/devsecops.yml`, `infra/mk/sec.mk`, `infra/k8s/argocd/`):** CodeQL SAST, Gitleaks secret scanning, `cargo-deny`, Trivy FS/IaC/image scans, Syft CycloneDX/SPDX SBOM generation, Cosign signing/verification, Dependabot, and Argo CD GitOps manifests.
- **Observability & SLOs (`infra/observability/`, `infra/grafana/`):** Structured JSON logging with Loki/Promtail, distributed OTLP tracing with Tempo, W3C trace context correlation (`Loki <-> Tempo`), four SLO definitions with multi-window multi-burn-rate Alertmanager rules, and Grafana Overview & SLO dashboards.

[Unreleased]: https://kwebhub.github.io
: https://kwebhub.github.io
