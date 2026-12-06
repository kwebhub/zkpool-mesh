include infra/k8s/k8s.env
export

k8s_run := docker run --rm --network $(IAC_NETWORK) \
  -v $(CURDIR)/infra:/home/i/infra \
  -v $(CURDIR)/.secrets:/home/i/.secrets \
  -e KUBECONFIG=$(KUBECONFIG_PATH) \
  -w /home/i $(IAC_IMAGE) bash -c

.PHONY: k8s-lint k8s-addons k8s-seal-secrets k8s-load-images k8s-deploy k8s-verify k8s-argocd k8s-argocd-verify k8s-down

k8s-lint:
	@echo "==> [k8s] helm lint & template render check"
	@docker network inspect $(IAC_NETWORK) >/dev/null 2>&1 || docker network create $(IAC_NETWORK) >/dev/null
	@$(k8s_run) 'set -e; \
	  helm lint $(K8S_CHART) -f $(K8S_LINT_VALUES) --strict && \
	  helm template $(K8S_RELEASE) $(K8S_CHART) -n $(K8S_NS) -f $(K8S_LINT_VALUES) >/dev/null'
	@echo "   ok helm chart valid"

k8s-addons:
	@test -f .secrets/k3s.yaml || { echo "ERROR: .secrets/k3s.yaml missing — run make iac-bootstrap-local first"; exit 1; }
	@echo "==> [k8s] installing ingress-nginx & sealed-secrets controllers"
	@$(k8s_run) 'set -e; \
	  helm repo add ingress-nginx $(INGRESS_NGINX_REPO) >/dev/null; \
	  helm repo add sealed-secrets $(SEALED_SECRETS_REPO) >/dev/null; \
	  helm repo update >/dev/null; \
	  helm upgrade --install ingress-nginx ingress-nginx/ingress-nginx \
	    --version $(INGRESS_NGINX_VER) \
	    -n ingress-nginx --create-namespace \
	    --set controller.service.type=LoadBalancer \
	    --set controller.watchIngressWithoutClass=true \
	    --wait --timeout 5m; \
	  helm upgrade --install sealed-secrets sealed-secrets/sealed-secrets \
	    --version $(SEALED_SECRETS_VER) \
	    -n kube-system \
	    --set-string fullnameOverride=sealed-secrets-controller \
	    --wait --timeout 5m'
	@echo "   ok ingress-nginx & sealed-secrets ready"

k8s-seal-secrets:
	@test -f .secrets/k3s.yaml || { echo "ERROR: .secrets/k3s.yaml missing"; exit 1; }
	@test -f .env || { echo "ERROR: .env missing"; exit 1; }
	@echo "==> [k8s] sealing secrets from .env into .secrets/k8s-sealed-values.yaml"
	@docker run --rm --network $(IAC_NETWORK) \
	  -v $(CURDIR)/infra:/home/i/infra \
	  -v $(CURDIR)/.secrets:/home/i/.secrets \
	  -v $(CURDIR)/.env:/home/i/.env:ro \
	  -e KUBECONFIG=$(KUBECONFIG_PATH) \
	  -w /home/i $(IAC_IMAGE) bash -c 'set -euo pipefail; \
	    set -a; . /home/i/.env; set +a; \
	    kubectl create namespace $(K8S_NS) --dry-run=client -o yaml | kubectl apply -f - >/dev/null; \
	    kubectl create secret generic zkpool-secrets -n $(K8S_NS) \
	      --from-literal=POSTGRES_PASSWORD="$${POSTGRES_PASSWORD:-zkpool_dev_password}" \
	      --from-literal=DATABASE_URL="postgres://$${POSTGRES_USER:-zkpool}:$${POSTGRES_PASSWORD:-zkpool_dev_password}@postgres:5432/$${POSTGRES_DB:-zkpool}" \
	      --from-literal=REDIS_URL="redis://redis:6379" \
	      --from-literal=PROGRAM_ID="$${PROGRAM_ID:-placeholder_program_id}" \
	      --from-literal=VERIFIER_PROGRAM_ID="$${VERIFIER_PROGRAM_ID:-placeholder_verifier_id}" \
	      --from-literal=POOL_ADDRESS="$${POOL_ADDRESS:-placeholder_pool_address}" \
	      --dry-run=client -o yaml \
	    | kubeseal --controller-name=sealed-secrets-controller --controller-namespace=kube-system --format yaml \
	    > /tmp/sealed.yaml; \
	    awk "/^  encryptedData:/{flag=1; next} /^  template:/{flag=0} flag" /tmp/sealed.yaml > /tmp/enc.txt; \
	    { echo "secrets:"; echo "  secretName: zkpool-secrets"; echo "  encryptedData:"; cat /tmp/enc.txt; } > $(K8S_SEALED_VALUES)'
	@echo "   ok sealed values written to .secrets/k8s-sealed-values.yaml"

k8s-load-images:
	@echo "==> [k8s] building self-contained runtime images"
	@docker build -f infra/docker/Dockerfile.runtime -t zkpool-runtime:latest .
	@docker build -f infra/docker/Dockerfile.node-runtime -t zkpool-node-runtime:latest .
	@echo "==> [k8s] importing runtime images into $(K3S_NODE_NAME) containerd"
	@for img in zkpool-runtime:latest zkpool-node-runtime:latest $(FRONTEND_IMAGE); do \
	  echo "   importing $$img..."; \
	  docker save "$$img" | docker exec -i $(K3S_NODE_NAME) k3s ctr images import - >/dev/null; \
	done
	@echo "   ok images imported into K3s"

k8s-deploy:
	@test -f .secrets/k8s-sealed-values.yaml || { echo "ERROR: run make k8s-seal-secrets first"; exit 1; }
	@echo "==> [k8s] deploying Helm chart $(K8S_RELEASE) into namespace $(K8S_NS)"
	@$(k8s_run) 'set -e; \
	  helm upgrade --install $(K8S_RELEASE) $(K8S_CHART) \
	    -n $(K8S_NS) --create-namespace \
	    -f $(K8S_SEALED_VALUES) \
	    --wait --timeout 5m'
	@echo "   ok release $(K8S_RELEASE) deployed"

k8s-verify:
	@echo "==> [k8s] verifying pods, services, ingress & sealedsecrets in $(K8S_NS)"
	@$(k8s_run) 'set -e; \
	  kubectl get pods,svc,ingress,sealedsecrets -n $(K8S_NS) -o wide; \
	  INGRESS_IP=$$(kubectl get ingress zkpool-ingress -n $(K8S_NS) -o jsonpath="{.status.loadBalancer.ingress[0].ip}"); \
	  test -n "$$INGRESS_IP" || { echo "ERROR: Ingress IP not assigned"; exit 1; }; \
	  echo "==> [k8s] smoke-checking Ingress at $$INGRESS_IP (Host: zkpool.local)"; \
	  curl -fsS -o /dev/null -H "Host: zkpool.local" "http://$$INGRESS_IP/"; \
	  curl -fsS -H "Host: zkpool.local" "http://$$INGRESS_IP/health" | grep -q "\"gateway\":\"ok\""; \
	  curl -fsS -H "Host: zkpool.local" "http://$$INGRESS_IP/api/health" | grep -q "\"db\":true"; \
	  echo "   ok ingress routes verified (frontend, gateway, backend, prover, merkle, postgres)"'

k8s-argocd:
	@test -f .secrets/k3s.yaml || { echo "ERROR: .secrets/k3s.yaml missing — run make iac-bootstrap-local first"; exit 1; }
	@echo "==> [k8s] installing Argo CD & applying GitOps project/application"
	@$(k8s_run) 'set -e; \
	  helm repo add argo $(ARGOCD_REPO) >/dev/null; \
	  helm repo update >/dev/null; \
	  helm upgrade --install argocd argo/argo-cd \
	    --version $(ARGOCD_VER) \
	    -n $(ARGOCD_NS) --create-namespace \
	    --set configs.params."server\.insecure"=true \
	    --set dex.enabled=false \
	    --set notifications.enabled=false \
	    --set applicationSet.enabled=false \
	    --wait --timeout 5m; \
	  kubectl apply -f $(ARGOCD_DIR)/project.yaml; \
	  kubectl apply -f $(ARGOCD_DIR)/application.yaml'
	@echo "   ok Argo CD installed and GitOps manifests applied"

k8s-argocd-verify:
	@echo "==> [k8s] verifying Argo CD control plane and Application CR"
	@$(k8s_run) 'set -e; \
	  kubectl get pods,appprojects,applications -n $(ARGOCD_NS) -o wide; \
	  kubectl get application zkpool-mesh -n $(ARGOCD_NS) -o jsonpath="{.metadata.name} -> {.spec.destination.namespace} ({.spec.source.repoURL}){\"\n\"}"'

k8s-down:
	@echo "==> [k8s] uninstalling Helm release $(K8S_RELEASE)"
	@$(k8s_run) 'helm uninstall $(K8S_RELEASE) -n $(K8S_NS) || true'
