output "vcn_id" {
  description = "OCI VCN OCID"
  value       = oci_core_vcn.main.id
}

output "subnet_id" {
  description = "OCI Public Subnet OCID"
  value       = oci_core_subnet.public.id
}

output "instance_id" {
  description = "OCI Compute Instance OCID"
  value       = oci_core_instance.k3s_server.id
}

output "private_ip" {
  description = "Private IP address of the K3s node"
  value       = oci_core_instance.k3s_server.private_ip
}

output "public_ip" {
  description = "Reserved Public IP address of the K3s node"
  value       = oci_core_public_ip.k3s_reserved.ip_address
}

output "ssh_command" {
  description = "SSH command to connect to the K3s node"
  value       = "ssh ubuntu@${oci_core_public_ip.k3s_reserved.ip_address}"
}

resource "local_file" "ansible_inventory" {
  filename        = "${path.module}/../ansible/inventory/oci.ini"
  file_permission = "0644"
  content         = <<-EOT
    [k3s_server]
    zkpool-k3s ansible_host=${oci_core_public_ip.k3s_reserved.ip_address} ansible_user=ubuntu private_ip=${oci_core_instance.k3s_server.private_ip}
  EOT
}
