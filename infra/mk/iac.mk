IAC_IMAGE      := zkpool-iac:latest
K3S_NODE_IMAGE := zkpool-k3s-node:latest
K3S_NODE_NAME  := zkpool-k3s-node
IAC_NETWORK    := zkpool-iac-net

iac_run := docker run --rm --network $(IAC_NETWORK) \
  -v $(CURDIR)/infra:/home/i/infra \
  -v $(CURDIR)/.secrets:/home/i/.secrets \
  -w /home/i $(IAC_IMAGE) bash -c

iac_oci_run := docker run --rm \
  -v $(CURDIR)/infra:/home/i/infra \
  -v $(CURDIR)/.secrets:/home/i/.secrets \
  $(if $(wildcard $(HOME)/.oci),-v $(HOME)/.oci:/home/i/.oci:ro,) \
  $(if $(wildcard $(HOME)/.ssh),-v $(HOME)/.ssh:/home/i/.ssh:ro,) \
  -w /home/i $(IAC_IMAGE) bash -c

.PHONY: iac-build iac-lint-tf iac-lint-ansible iac-lint \
        iac-plan iac-apply iac-destroy \
        iac-node-up iac-node-down iac-bootstrap-local iac-bootstrap-oci iac-verify

iac-build:
	@echo "==> [iac] building $(IAC_IMAGE)"
	@docker build -f infra/docker/Dockerfile.iac -t $(IAC_IMAGE) .
	@echo "==> [iac] building $(K3S_NODE_IMAGE)"
	@docker build -f infra/docker/Dockerfile.k3s-node -t $(K3S_NODE_IMAGE) .

iac-lint-tf:
	@echo "==> [iac] tofu fmt, init -backend=false, validate & tflint"
	@docker network inspect $(IAC_NETWORK) >/dev/null 2>&1 || docker network create $(IAC_NETWORK) >/dev/null
	@$(iac_run) 'set -e; cd /home/i/infra/terraform && \
	  tofu fmt -check -recursive && \
	  tofu init -backend=false -input=false >/dev/null && \
	  tofu validate && \
	  tflint --config=/home/i/infra/terraform/.tflint.hcl'

iac-lint-ansible:
	@echo "==> [iac] ansible-lint & syntax-check"
	@docker network inspect $(IAC_NETWORK) >/dev/null 2>&1 || docker network create $(IAC_NETWORK) >/dev/null
	@$(iac_run) 'set -e; cd /home/i/infra/ansible && \
	  ansible-lint site.yml && \
	  ansible-playbook -i inventory/local.ini site.yml --syntax-check'

iac-lint: iac-lint-tf iac-lint-ansible

iac-plan:
	@test -f infra/terraform/terraform.tfvars || { echo "ERROR: copy infra/terraform/terraform.tfvars.example to infra/terraform/terraform.tfvars first"; exit 1; }
	@$(iac_oci_run) 'set -e; cd /home/i/infra/terraform && tofu init -input=false && tofu plan -out=oci.tfplan'

iac-apply:
	@test -f infra/terraform/oci.tfplan || { echo "ERROR: run make iac-plan first"; exit 1; }
	@$(iac_oci_run) 'set -e; cd /home/i/infra/terraform && tofu apply oci.tfplan && rm -f oci.tfplan'

iac-destroy:
	@test -f infra/terraform/terraform.tfvars || { echo "ERROR: infra/terraform/terraform.tfvars missing"; exit 1; }
	@$(iac_oci_run) 'set -e; cd /home/i/infra/terraform && tofu destroy'

iac-node-up:
	@echo "==> [iac] preparing SSH keypair in .secrets/iac_ed25519"
	@mkdir -p .secrets
	@test -f .secrets/iac_ed25519 || ssh-keygen -t ed25519 -N "" -f .secrets/iac_ed25519 >/dev/null
	@docker network inspect $(IAC_NETWORK) >/dev/null 2>&1 || docker network create $(IAC_NETWORK) >/dev/null
	@docker rm -f $(K3S_NODE_NAME) >/dev/null 2>&1 || true
	@echo "==> [iac] starting privileged systemd test node $(K3S_NODE_NAME)"
	@docker run -d --name $(K3S_NODE_NAME) --hostname $(K3S_NODE_NAME) \
	  --network $(IAC_NETWORK) \
	  --privileged \
	  --cgroupns=host \
	  -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
	  --tmpfs /run --tmpfs /run/lock \
	  $(K3S_NODE_IMAGE) >/dev/null
	@sleep 2
	@docker cp .secrets/iac_ed25519.pub $(K3S_NODE_NAME):/home/ubuntu/.ssh/authorized_keys
	@docker exec $(K3S_NODE_NAME) bash -c 'chown ubuntu:ubuntu /home/ubuntu/.ssh/authorized_keys && chmod 600 /home/ubuntu/.ssh/authorized_keys && systemctl enable --now ssh'
	@echo "   ok $(K3S_NODE_NAME) ready for SSH"

iac-node-down:
	@echo "==> [iac] stopping test node $(K3S_NODE_NAME)"
	@docker rm -f $(K3S_NODE_NAME) >/dev/null 2>&1 || true
	@docker network rm $(IAC_NETWORK) >/dev/null 2>&1 || true

iac-bootstrap-local:
	@echo "==> [iac] running Ansible K3s bootstrap against $(K3S_NODE_NAME)"
	@$(iac_run) 'cd /home/i/infra/ansible && ansible-playbook -i inventory/local.ini site.yml'

iac-bootstrap-oci:
	@echo "==> [iac] running Ansible K3s bootstrap against OCI instance"
	@$(iac_oci_run) 'cd /home/i/infra/ansible && ansible-playbook -i inventory/oci.ini site.yml'

iac-verify:
	@echo "==> [iac] verifying K3s cluster on $(K3S_NODE_NAME)"
	@docker exec $(K3S_NODE_NAME) k3s kubectl get nodes -o wide
	@docker exec $(K3S_NODE_NAME) k3s kubectl get pods -A
	@test -f .secrets/k3s.yaml && echo "   ok .secrets/k3s.yaml present"
