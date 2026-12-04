data "oci_identity_availability_domains" "ads" {
  compartment_id = var.tenancy_ocid
}

data "oci_core_images" "ubuntu_arm" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = var.ubuntu_version
  shape                    = var.instance_shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"

  filter {
    name   = "display_name"
    values = ["^Canonical-Ubuntu-${var.ubuntu_version}-aarch64-.*$"]
    regex  = true
  }
}

resource "oci_core_instance" "k3s_server" {
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[0].name
  compartment_id      = var.compartment_ocid
  display_name        = "${var.project_name}-k3s-node"
  shape               = var.instance_shape

  shape_config {
    ocpus         = var.instance_ocpus
    memory_in_gbs = var.instance_memory_in_gbs
  }

  create_vnic_details {
    subnet_id                 = oci_core_subnet.public.id
    display_name              = "${var.project_name}-vnic"
    assign_public_ip          = false
    assign_private_dns_record = true
    hostname_label            = "zkpool-k3s"
  }

  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu_arm.images[0].id
    boot_volume_size_in_gbs = var.boot_volume_size_in_gbs
  }

  metadata = {
    ssh_authorized_keys = file(pathexpand(var.ssh_public_key_path))
  }

  preserve_boot_volume = false
}

data "oci_core_vnic_attachments" "k3s_server" {
  compartment_id = var.compartment_ocid
  instance_id    = oci_core_instance.k3s_server.id
}

data "oci_core_private_ips" "k3s_server" {
  vnic_id = data.oci_core_vnic_attachments.k3s_server.vnic_attachments[0].vnic_id
}

resource "oci_core_public_ip" "k3s_reserved" {
  compartment_id = var.compartment_ocid
  display_name   = "${var.project_name}-public-ip"
  lifetime       = "RESERVED"
  private_ip_id  = data.oci_core_private_ips.k3s_server.private_ips[0].id
}
