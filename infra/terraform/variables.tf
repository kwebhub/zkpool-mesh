variable "tenancy_ocid" {
  description = "OCI Tenancy OCID"
  type        = string
}

variable "user_ocid" {
  description = "OCI User OCID"
  type        = string
}

variable "fingerprint" {
  description = "OCI API key fingerprint"
  type        = string
}

variable "private_key_path" {
  description = "Path to OCI API private key (.pem)"
  type        = string
}

variable "region" {
  description = "OCI Home Region (e.g. eu-frankfurt-1, us-ashburn-1)"
  type        = string
  default     = "eu-frankfurt-1"
}

variable "compartment_ocid" {
  description = "Compartment OCID where resources will be created"
  type        = string
}

variable "project_name" {
  description = "Prefix for all created OCI resources"
  type        = string
  default     = "zkpool-mesh"
}

variable "vcn_cidr" {
  description = "CIDR block for VCN"
  type        = string
  default     = "10.0.0.0/16"
}

variable "subnet_cidr" {
  description = "CIDR block for public subnet"
  type        = string
  default     = "10.0.1.0/24"
}

variable "ssh_public_key_path" {
  description = "Path to SSH public key for the ARM instance"
  type        = string
  default     = "~/.ssh/id_ed25519.pub"
}

variable "admin_ssh_cidr" {
  description = "CIDR allowed to connect via SSH (port 22)"
  type        = string
  default     = "0.0.0.0/0"
}

variable "instance_shape" {
  description = "OCI Always Free ARM compute shape"
  type        = string
  default     = "VM.Standard.A1.Flex"
}

variable "instance_ocpus" {
  description = "Number of OCPUs (Always Free limit: up to 4)"
  type        = number
  default     = 4

  validation {
    condition     = var.instance_ocpus >= 1 && var.instance_ocpus <= 4
    error_message = "OCI Always Free A1.Flex supports 1 to 4 OCPUs."
  }
}

variable "instance_memory_in_gbs" {
  description = "RAM in GB (Always Free limit: up to 24 GB)"
  type        = number
  default     = 24

  validation {
    condition     = var.instance_memory_in_gbs >= 1 && var.instance_memory_in_gbs <= 24
    error_message = "OCI Always Free A1.Flex supports 1 to 24 GB RAM."
  }
}

variable "boot_volume_size_in_gbs" {
  description = "Boot volume size in GB (Always Free limit: up to 200 GB total)"
  type        = number
  default     = 100

  validation {
    condition     = var.boot_volume_size_in_gbs >= 50 && var.boot_volume_size_in_gbs <= 200
    error_message = "Boot volume must be between 50 and 200 GB."
  }
}

variable "ubuntu_version" {
  description = "Ubuntu minimal/standard version for aarch64 image lookup"
  type        = string
  default     = "24.04"
}
