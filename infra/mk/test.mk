test-circuits:
	@echo "==> [test] noir circuits (poseidon, hash2, hashes, withdrawal)"
	@$(mesh_run) 'set -e; for c in poseidon hash2 hashes withdrawal; do echo "--- $$c ---"; (cd /home/i/circuits/$$c && nargo test); done'

test-rust:
	@echo "==> [test] rust crates (validate-spec, sync-circuits, backend, prover)"
	@docker run --rm --network $(COMPOSE_NETWORK) $(CHAIN_VOLUMES) -v $(CURDIR)/services:/home/i/services -w /home/i $(BASE_IMAGE) bash -c 'set -e; for m in scripts/validate-spec/Cargo.toml scripts/sync-circuits/Cargo.toml services/backend/Cargo.toml services/prover/Cargo.toml; do echo "--- $$m ---"; cargo test --manifest-path /home/i/$$m; done'

test-onchain:
	@echo "==> [test] onchain workspace"
	@$(mesh_run) 'set -e; cd /home/i/onchain && cargo test'

test-merkle:
	@echo "==> [test] merkle service"
	@docker run --rm -v $(CURDIR)/services/merkle:/home/i/services/merkle -v $(CURDIR)/circuits:/home/i/circuits -w /home/i/services/merkle $(NODE_BASE_IMAGE) bash -c 'pnpm test'

test-contracts:
	@echo "==> [test] api gateway & microservice contracts"
	@docker run --rm -v $(CURDIR)/services:/home/i/services -v $(CURDIR)/circuits:/home/i/circuits:ro -w /home/i/services/gateway $(NODE_BASE_IMAGE) bash -c 'node --test test/*.test.js'

test-web:
	@echo "==> [test] web playwright e2e"
	@pnpm --dir web test:e2e

test: test-circuits test-rust test-onchain test-merkle test-contracts
	@echo "==> [test] all unit, circuit & contract tests passed"
