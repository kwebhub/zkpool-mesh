# ============================================================
# DevSecOps: Gitleaks, Trivy, cargo-deny, Syft, Cosign
# ============================================================

TRIVY_CACHE_DIR    := $(CURDIR)/cache/trivy
SEC_OUT_DIR        := $(CURDIR)/.secrets/devsecops
COSIGN_KEY_PRIV    := $(SEC_OUT_DIR)/cosign.key
COSIGN_KEY_PUB     := $(SEC_OUT_DIR)/cosign.pub
DOCKER_GID         := $(shell stat -c '%g' /var/run/docker.sock 2>/dev/null || echo 0)
RUNTIME_IMAGE      ?= zkpool-runtime:latest
NODE_RUNTIME_IMAGE ?= zkpool-node-runtime:latest

SEC_IMAGES := \
	$(RUNTIME_IMAGE) \
	$(NODE_RUNTIME_IMAGE) \
	$(FRONTEND_IMAGE)

.PHONY: sec-secrets sec-deps sec-iac sec-images sec-sbom sec-keygen sec-sign sec-verify sec-all

sec-secrets:
	@echo "==> [sec] Gitleaks secret scan"
	docker run --rm \
		-v "$(CURDIR):/repo:ro" \
		-w /repo \
		$(IAC_IMAGE) bash -c "gitleaks detect --source /repo --config /repo/.gitleaks.toml --redact --verbose"

sec-deps:
	@echo "==> [sec] cargo-deny (Rust workspaces)"
	docker run --rm \
		-v "$(CURDIR):/home/i/repo" \
		-w /home/i/repo \
		$(BASE_IMAGE) bash -c 'set -e; \
			for dir in onchain services/backend services/prover scripts/common tests; do \
				echo "  -> cargo deny: $$dir"; \
				cargo deny --config /home/i/repo/deny.toml --manifest-path "$$dir/Cargo.toml" check; \
			done'
	@echo "==> [sec] Trivy dependency & lockfile scan"
	@mkdir -p "$(TRIVY_CACHE_DIR)"
	docker run --rm \
		-v "$(CURDIR):/repo:ro" \
		-v "$(TRIVY_CACHE_DIR):/tmp/trivy-cache" \
		-w /repo \
		$(IAC_IMAGE) bash -c "trivy fs --quiet --cache-dir /tmp/trivy-cache --config /repo/trivy.yaml --ignorefile /repo/.trivyignore --scanners vuln /repo"

sec-iac:
	@echo "==> [sec] Trivy IaC misconfiguration scan"
	@mkdir -p "$(TRIVY_CACHE_DIR)"
	docker run --rm \
		-v "$(CURDIR):/repo:ro" \
		-v "$(TRIVY_CACHE_DIR):/tmp/trivy-cache" \
		-w /repo \
		$(IAC_IMAGE) bash -c "trivy fs --quiet --cache-dir /tmp/trivy-cache --config /repo/trivy.yaml --ignorefile /repo/.trivyignore --scanners misconfig /repo"

sec-images:
	@echo "==> [sec] Trivy container image scan"
	@mkdir -p "$(TRIVY_CACHE_DIR)"
	@set -e; for img in $(SEC_IMAGES); do \
		echo "  -> trivy image: $$img"; \
		docker run --rm \
			--group-add $(DOCKER_GID) \
			-v /var/run/docker.sock:/var/run/docker.sock:ro \
			-v "$(CURDIR):/repo:ro" \
			-v "$(TRIVY_CACHE_DIR):/tmp/trivy-cache" \
			$(IAC_IMAGE) bash -c "trivy image --quiet --ignore-unfixed --cache-dir /tmp/trivy-cache --config /repo/trivy.yaml --ignorefile /repo/.trivyignore --scanners vuln $$img"; \
	done

sec-sbom:
	@echo "==> [sec] Syft SBOM generation (CycloneDX + SPDX)"
	@mkdir -p "$(SEC_OUT_DIR)/sbom"
	@set -e; for img in $(SEC_IMAGES); do \
		safe=$$(echo "$$img" | tr '/:' '__'); \
		echo "  -> syft: $$img"; \
		docker run --rm \
			--group-add $(DOCKER_GID) \
			-v /var/run/docker.sock:/var/run/docker.sock:ro \
			-v "$(SEC_OUT_DIR)/sbom:/out" \
			$(IAC_IMAGE) bash -c "syft docker:$$img -o cyclonedx-json=/out/$${safe}.cdx.json -o spdx-json=/out/$${safe}.spdx.json"; \
	done

sec-keygen:
	@mkdir -p "$(SEC_OUT_DIR)"
	@if [ ! -f "$(COSIGN_KEY_PRIV)" ]; then \
		echo "==> [sec] Generating local Cosign ECDSA keypair"; \
		docker run --rm \
			-e COSIGN_PASSWORD="" \
			-v "$(SEC_OUT_DIR):/out" \
			-w /out \
			$(IAC_IMAGE) bash -c "cosign generate-key-pair"; \
	fi
	@if [ ! -f "$(SEC_OUT_DIR)/signing-config.json" ]; then \
		printf '{"mediaType":"application/vnd.dev.sigstore.signingconfig.v0.2+json"}\n' > "$(SEC_OUT_DIR)/signing-config.json"; \
	fi

sec-sign: sec-keygen sec-sbom
	@echo "==> [sec] Signing SBOM & image manifests with Cosign"
	@set -e; for img in $(SEC_IMAGES); do \
		safe=$$(echo "$$img" | tr '/:' '__'); \
		docker inspect "$$img" --format '{{json .RepoDigests}} {{.Id}}' > "$(SEC_OUT_DIR)/sbom/$${safe}.manifest.txt"; \
		docker run --rm \
			-e COSIGN_PASSWORD="" \
			-v "$(SEC_OUT_DIR):/out" \
			-w /out \
			$(IAC_IMAGE) bash -c "cosign sign-blob --yes --signing-config /out/signing-config.json --key /out/cosign.key --bundle /out/sbom/$${safe}.cdx.sigstore.json /out/sbom/$${safe}.cdx.json"; \
	done

sec-verify:
	@echo "==> [sec] Verifying Cosign signatures"
	@set -e; for img in $(SEC_IMAGES); do \
		safe=$$(echo "$$img" | tr '/:' '__'); \
		docker run --rm \
			-v "$(SEC_OUT_DIR):/out:ro" \
			-w /out \
			$(IAC_IMAGE) bash -c "cosign verify-blob --insecure-ignore-tlog --key /out/cosign.pub --bundle /out/sbom/$${safe}.cdx.sigstore.json /out/sbom/$${safe}.cdx.json"; \
	done

sec-all: sec-secrets sec-deps sec-iac sec-images sec-sign sec-verify

