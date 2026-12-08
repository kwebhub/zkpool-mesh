# zkpool-mesh

> **Demo / educational project.** Not production software. Solana Devnet only.
> ZK pool for SOL transfers with microservices, K3s, and DevSecOps — a reference
> implementation for [zkpool-tutorial](https://github.io).

A private pool for SOL transfers on Solana using ZK proofs (Groth16 on BN254).
A user deposits SOL into a shared vault, receives a deposit note, and later
withdraws SOL to any address without revealing the link between deposit and
withdrawal.

## What it does

1. **Deposit.** SOL goes into a shared vault. A commitment is added to a Merkle
   tree. The user keeps a note (secrets).
2. **Withdraw.** The user proves in zero knowledge that they know the secrets of
   *some* deposit, and receives SOL at any address. The verifier program checks
   the proof on-chain.
3. **No link.** The verifier never learns *which* deposit was used. The only
   public information is the nullifier hash, which marks the deposit as spent.

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│ FRONTEND (Vue 3 + Vite + Pinia + TS + Pug + SCSS) — :8080        │
│   zkpool-web (nginx:alpine, proxies /api/* -> gateway:4000)      │
└──────────────────────────────────────────────────────────────────┘
                             ↓ HTTP
┌──────────────────────────────────────────────────────────────────┐
│ API GATEWAY (Node.js zero-dependency) — :4000                    │
│   zkpool-gateway (/api/health, /api/v1/*, rate-limit, CORS)      │
└──────────────────────────────────────────────────────────────────┘
                 ↓ HTTP                    ↓ HTTP
┌───────────────────────────────────┐ ┌────────────────────────────┐
│ BACKEND (Rust + axum) — :4001     │ │ MERKLE (Node.js) — :4003   │
│   zkpool-mesh                     │ │   zkpool-merkle            │
│   /api/health  /api/commitments   │ │   Poseidon2 via noir_js    │
│   /api/root    /api/proof         │ └────────────────────────────┘
│   /api/withdraw  /metrics         │
└───────────────────────────────────┘
        ↓               ↓                  ↓ HTTP
┌──────────────┐ ┌──────────────┐ ┌────────────────────────────────┐
│ POSTGRES 16  │ │ REDIS 7      │ │ PROVER (Rust + Sunspot) — :4002│
│  :5432       │ │  :6379       │ │   zkpool-mesh                  │
│  zkpool-     │ │  zkpool-     │ └────────────────────────────────┘
│  postgres    │ │  redis       │
└──────────────┘ └──────────────┘
┌──────────────────────────────────────────────────────────────────┐
│ MONITORING & OBSERVABILITY (Metrics, Logs, Traces, SLO, Alerts)  │
│ • Prometheus   :9090   zkpool-prometheus (+ SLO recording rules) │
│ • Alertmanager :9093   zkpool-alertmanager (multi-burn-rate)     │
│ • Loki         :3100   zkpool-loki + zkpool-promtail             │
│ • Tempo        :3200   zkpool-tempo (OTLP :4317/:4318, W3C trace)│
│ • Grafana      :3000   zkpool-grafana (Overview & SLO dashboards)│
└──────────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────┐
│ SOLANA (local validator)                                         │
│ • zkpool-validator — :8899 / :9900 (solana-test-validator)       │
│ • Verifier program — checks Groth16 proofs                       │
│ • zk_pool program  — deposit / withdraw                          │
│ • Pool PDA + Vault PDA                                           │
└──────────────────────────────────────────────────────────────────┘
```

**Five principles:**
1. Single source of truth (`spec.json`).
2. Contract checks at every boundary.
3. No magic numbers.
4. LiteSVM E2E test before devnet.
5. Checkpoints with SHA-256.

## Build architecture (boot → cache → images)

**Images and containers:**

| Image | Dockerfile | Container | Services |
|---|---|---|---|
| `zkpool-base` | `Dockerfile.base` | `zkpool-mesh` | backend, anchor, circuits, scripts |
| `zkpool-node-base` | `Dockerfile.node-base` | `zkpool-merkle`, `zkpool-gateway` | merkle, gateway |
| `zkpool-frontend` | `Dockerfile.frontend` | `zkpool-web` | frontend |
| `zkpool-test` | `Dockerfile.test` | `zkpool-validator` | solana-test-validator |
| `zkpool-iac` | `Dockerfile.iac` | ephemeral | OpenTofu, tflint, Ansible, ansible-lint, kubectl, helm, kubeseal, trivy, gitleaks, syft, cosign |
| `zkpool-k3s-node` | `Dockerfile.k3s-node` | `zkpool-k3s-node` | local systemd K3s test node |
| `zkpool-runtime` | `Dockerfile.runtime` | K3s pods | self-contained Rust runtime (backend, prover, nargo, sunspot, circuits) |
| `zkpool-node-runtime` | `Dockerfile.node-runtime` | K3s pods | self-contained Node.js runtime (merkle, gateway) |

**Cache flow:**

1. `boot_pnpm` → `cache/pnpm/` → `Dockerfile.node-base` → `zkpool-node-base` (`zkpool-merkle`, `zkpool-gateway`)
2. `boot_nginx` → `cache/images/nginx_alpine.tar` → `Dockerfile.frontend` → `zkpool-frontend` (`zkpool-web`)
3. `boot_solana_dev` → `cache/solana-dev/`, `cache/cargo-bin/`, `cache/anchor/anchor`, `cache/go/`, `cache/sunspot/`, `cache/nargo/`:
   - `Dockerfile.test` → `zkpool-test` (`zkpool-validator`)
   - `Dockerfile.base` → `zkpool-base` (`zkpool-mesh`)
4. `boot_images` → `cache/images/*.tar` → local Docker Compose stack (`postgres`, `redis`, `prometheus`, `grafana`)

**`scripts/boot.sh`** — one-time cache warm-up:
- Reads versions from `.env`: `ANCHOR_VERSION`, `NODE_VERSION`, `PNPM_VERSION`, `GO_VERSION`, `CARGO_DENY_VERSION` (empty → latest).
- Functions: `boot_go`, `boot_solana_dev`, `boot_sunspot`, `boot_nargo`, `boot_pnpm`, `boot_images`, `boot_wallet`.
- Builder: `debian:13` + `python3`, `jq`, `libclang-dev`, `protobuf-compiler`, user `i` (UID 1000), `HOME=/home/i`.
- `boot_wallet`: creates wallet, log to `.secrets/keygen.log` (no stdout leak), balance printed, airdrop **not** performed.
- Network is used only inside `boot.sh`. Base images and per-part images build offline from `cache/`.

## Quick start

> **Note:** `VERIFIER_PROGRAM_ID` in `.env` must match `onchain/programs/zk_pool/src/constants.rs`.
> `make chain` updates both automatically on every run.

### Prerequisites

- Docker (with Compose v2)
- Git
- ~10 GB free disk space for `cache/` and Docker images

### First-time setup

```bash
# 1. Clone and configure env
git clone git@github.com:kwebhub/zkpool-mesh.git
cd zkpool-mesh
cp .env.example .env

# 2. Warm cache + create wallet
make boot

# 3. Build images
make build-images

# 4. Start infra (postgres, redis, validator, observability stack)
make up

# 5. Apply DB migrations
make migrations

# 6. Deploy on-chain: verifier + zk_pool + pool-init
make chain

# 7. Build + start services (gateway, backend, prover, merkle, frontend)
make stack

# 8. E2E: deposit → withdraw
make e2e
```

### Daily use

```bash
make up        # start infra + services
make status    # containers + health + Postgres/Redis counts
make logs      # tail gateway/merkle/prover/backend/frontend logs
make obs-check # verify Loki, Tempo, Alertmanager, SLO rules & trace_id correlation
make down      # stop all
make reset     # clean re-deploy of contracts & DB state on running stack
make wipe      # remove containers, volumes, images (cache/ preserved)
```

### Full cycle & tests

```bash
make redeploy        # wipe → boot → chain → infra → stack → e2e
make e2e             # deposit (1 note) → withdraw
make e2e-split       # split deposit (3 notes) → withdraw each
make test-contracts  # API Gateway contract & Merkle integration tests
make test-web        # Playwright E2E frontend tests
```

Logs are saved to /tmp/e2e-deposit.log, /tmp/e2e-withdraw.log, /tmp/e2e-split.log.

## Infrastructure as Code (OCI ARM + K3s)

```bash
make iac-build           # build zkpool-iac and zkpool-k3s-node images
make iac-lint            # tofu fmt/validate, tflint and ansible-lint
make iac-node-up         # start local systemd K3s test node
make iac-bootstrap-local # bootstrap K3s via Ansible on local test node
make iac-verify          # verify K3s node, system pods & .secrets/k3s.yaml
make iac-node-down       # remove local K3s test node
```

## Kubernetes Deployment (Helm + Ingress + Sealed Secrets)

```bash
make k8s-lint         # helm lint --strict & template render check
make k8s-addons       # install ingress-nginx & sealed-secrets controllers
make k8s-seal-secrets # encrypt .env secrets with kubeseal
make k8s-load-images  # build self-contained runtime images & load into K3s
make k8s-deploy       # deploy Helm release zkpool-mesh
make k8s-verify       # verify pods, services, Ingress & SealedSecret routes
make k8s-down         # uninstall Helm release
```

## DevSecOps & GitOps (CodeQL, Trivy, Gitleaks, Syft, Cosign, Argo CD)

```sh
make sec-secrets      # Gitleaks secret scan across working tree and Git history
make sec-deps         # cargo-deny + Trivy lockfile vulnerability scan
make sec-iac          # Trivy IaC misconfiguration scan (Docker, Terraform, K8s)
make sec-images       # Trivy vulnerability scan across runtime container images
make sec-sbom         # Syft SBOM generation (CycloneDX + SPDX)
make sec-sign         # Sign SBOM artifacts with Cosign
make sec-verify       # Verify Cosign signatures
make sec-all          # Full local DevSecOps verification pipeline
make k8s-argocd       # Install Argo CD & apply GitOps AppProject/Application
make k8s-argocd-verify # Verify Argo CD control plane and Application CR
```

## K3s vs K8s Layering

- k3s (infra/ansible/roles/k3s/, make iac-bootstrap-*): host-level provisioning and distribution setup (systemd unit, disabled built-in Traefik, kubeconfig extraction).
- k8s (infra/k8s/, infra/mk/k8s.mk, make k8s-*): cluster-level controllers (ingress-nginx, sealed-secrets) and portable Kubernetes workloads packaged as a Helm chart (zkpool-mesh), keeping application manifests independent of the underlying Kubernetes distribution.

## Repository layout

```
zkpool-mesh/
├── circuits/         Noir circuits (poseidon, hash2, hashes, withdrawal)
├── onchain/          Anchor program zk_pool (Rust 1.89.0)
├── tests/            LiteSVM integration tests (Rust 1.98.1, standalone)
├── services/
│   ├── gateway/      Node.js zero-dependency API Gateway (:4000) & contract tests
│   ├── backend/      Rust + axum (indexer, DB, cache, HTTP API)
│   ├── merkle/       Node.js + Fastify (Poseidon2 via noir_js)
│   └── prover/       Rust + axum (nargo + sunspot pipeline)
├── web/              Vue 3 + TS + Pug + SCSS + Playwright E2E tests
├── scripts/          boot.sh, Rust CLIs (validate-spec, sync-circuits, e2e-*, pool-init)
├── infra/
│   ├── terraform/    OpenTofu OCI Always Free ARM (VM.Standard.A1.Flex, VCN, reserved IP)
│   ├── ansible/      K3s bootstrap roles (base_os, k3s) & inventories
│   ├── k8s/          Helm chart (zkpool-mesh), Argo CD manifests, Ingress, Sealed Secrets & k8s.env
│   ├── docker/       Dockerfiles & Nginx templates
│   ├── mk/           Modular Makefiles (infra, chain, stack, test, diag, iac, k8s, sec)
│   ├── grafana/      Grafana dashboards (Overview & SLO) & provisioning
│   ├── observability/ Loki, Promtail, Tempo, Alertmanager & Prometheus SLO rules
│   ├── prometheus.yml Prometheus scrape targets & rule references
│   └── compose.yml   Local Docker Compose stack
├── cache/            gitignored, filled by boot.sh (not removed by make wipe)
├── solana/           gitignored, wallet + CLI config
├── .secrets/         gitignored, deploy logs, keygen.log, k3s.yaml, k8s-sealed-values.yaml
├── .checkpoints/     gitignored, SHA-256 manifests per stage
├── .github/          Workflows, issue templates, dependabot
├── .gitleaks.toml    Gitleaks secret scan rules & allowlist
├── trivy.yaml        Trivy severity, scanner & skip-dir config
└── .trivyignore      Documented Trivy exceptions
```

## Make targets

| Target | Description |
|---|---|
| `boot` | Warm `cache/` + create wallet |
| `build-images` | Build base, node-base, test, frontend images |
| `up` / `down` | Start / stop compose |
| `migrations` | Apply SQL migrations |
| `infra` | `build-images` + `up` + `migrations` |
| `chain` | Deploy verifier + zk_pool + pool-init |
| `chain-close` | Close old programs from `cache/old-programs.txt` |
| `sync-ids` | Verify `PROGRAM_ID` / `VERIFIER_PROGRAM_ID` match `.env` |
| `validate-spec` | Validate `circuits/withdrawal/spec.json` |
| `sync` / `sync-check` | Copy ACIR to merkle/web / check only |
| `check` | Verify `.ccs`/`.pk` exist (from `make chain`) |
| `deps` | `pnpm install` in merkle, web and gateway |
| `mesh` | `cargo build` backend/prover + `pnpm build` web |
| `e2e-build` | Build e2e binaries |
| `services` | Restart gateway/merkle/backend/prover + health checks |
| `stack` | `validate-spec` + `sync` + `check` + `deps` + `mesh` + `e2e-build` + `services` |
| `e2e` / `e2e-split` | Deposit → withdraw (1 note / 3 notes) |
| `reset` | Clean re-deploy of contracts & DB state on running stack |
| `redeploy` | Full cycle |
| `wipe` | Remove containers/volumes/images (`cache/` preserved) |
| `status` / `logs` / `verify` | Diagnostics |
| `obs-check` | Verify Loki, Tempo, Alertmanager, SLO rules & `trace_id` correlation |
| `test-contracts` | Run API Gateway contract & Merkle integration tests |
| `test-web` | Run Playwright E2E frontend tests |
| `iac-build` | Build `zkpool-iac` and `zkpool-k3s-node` images |
| `iac-lint` | Run `tofu fmt`/`validate`, `tflint` and `ansible-lint` |
| `iac-node-up` / `iac-node-down` | Start / stop local systemd K3s test node |
| `iac-bootstrap-local` / `iac-verify` | Bootstrap K3s via Ansible and verify cluster |
| `iac-plan` / `iac-apply` / `iac-bootstrap-oci` | Provision OCI Always Free ARM and bootstrap K3s |
| `k8s-lint` | Lint Helm chart (`helm lint --strict` & `helm template`) |
| `k8s-addons` | Install `ingress-nginx` and `sealed-secrets` controllers into K3s |
| `k8s-seal-secrets` | Encrypt `.env` secrets with `kubeseal` into `.secrets/k8s-sealed-values.yaml` |
| `k8s-load-images` | Build self-contained runtime images and import into K3s `containerd` |
| `k8s-deploy` / `k8s-verify` / `k8s-down` | Deploy, smoke-check Ingress routes, or uninstall Helm release |
| `k8s-argocd` / `k8s-argocd-verify` | Install Argo CD, apply GitOps manifests, and verify control plane |
| `sec-secrets` / `sec-deps` / `sec-iac` | Run Gitleaks, `cargo-deny`, and Trivy FS/IaC scans |
| `sec-images` / `sec-sbom` | Scan runtime images with Trivy and generate CycloneDX/SPDX SBOMs via Syft |
| `sec-sign` / `sec-verify` / `sec-all` | Sign/verify SBOMs with Cosign and run full DevSecOps gate |

## Documentation

- `README.md` (this file).
- `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `LICENSE`.

## License

MIT — see [`LICENSE`](LICENSE).
