# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Repository skeleton: `circuits/`, `onchain/`, `tests/`, `services/{backend,merkle,prover}/`, `web/`, `scripts/`, `infra/`, `.github/`.
- Root files: `Makefile`, `LICENSE` (MIT), `.editorconfig`, `.env.example`, `deny.toml`, `CHANGELOG.md`.
- `.gitignore` covering Rust, Node.js, Vue/Vite, Anchor, Solana wallet, secrets, checkpoints, and derived ACIR copies.
- DevSecOps pipeline (`.github/workflows/devsecops.yml`, `.github/dependabot.yml`, `infra/mk/sec.mk`): CodeQL SAST, Gitleaks (`.gitleaks.toml`), `cargo-deny` (`deny.toml`), Trivy FS/IaC/image scans (`trivy.yaml`, `.trivyignore`), Syft CycloneDX/SPDX SBOMs, and Cosign signing.
- Argo CD GitOps manifests (`infra/k8s/argocd/project.yaml`, `infra/k8s/argocd/application.yaml`) and `k8s-argocd` / `k8s-argocd-verify` Make targets.

[Unreleased]: https://github.com/kwebhub/zkpool-mesh/commits/main
