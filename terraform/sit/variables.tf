# Input Variables for SIT Environment
# Override defaults via terraform.tfvars or -var flags

variable "project_id" {
  description = "GCP project ID"
  type        = string
  default     = "rag-widget"
}

variable "region" {
  description = "GCP region for resources"
  type        = string
  default     = "us-central1"
}

variable "zone" {
  description = "GCP zone for zonal GKE cluster (free tier)"
  type        = string
  default     = "us-central1-a"
}

variable "environment" {
  description = "Environment name for labeling resources"
  type        = string
  default     = "sit"
}

variable "cluster_name" {
  description = "GKE cluster name"
  type        = string
  default     = "rag-widget-sit"
}

variable "auto_teardown_hours" {
  description = "Hours before auto-teardown (0 to disable)"
  type        = number
  default     = 24
}

# Node pool configuration
variable "node_machine_type" {
  description = "Machine type for GKE nodes"
  type        = string
  default     = "e2-standard-4"
}

variable "node_disk_size_gb" {
  description = "Disk size in GB for each node"
  type        = number
  default     = 100
}

variable "min_node_count" {
  description = "Minimum number of nodes in the pool"
  type        = number
  default     = 1
}

variable "max_node_count" {
  description = "Maximum number of nodes in the pool"
  type        = number
  default     = 5
}

# Network configuration
variable "subnet_cidr" {
  description = "CIDR range for the main subnet"
  type        = string
  default     = "10.100.0.0/18"
}

variable "pods_cidr" {
  description = "Secondary CIDR range for pods"
  type        = string
  default     = "10.100.64.0/18"
}

variable "services_cidr" {
  description = "Secondary CIDR range for services"
  type        = string
  default     = "10.100.128.0/20"
}

variable "master_cidr" {
  description = "CIDR range for GKE master"
  type        = string
  default     = "172.16.0.0/28"
}

# Feature flags
variable "enable_spot_vms" {
  description = "Use Spot VMs for cost savings"
  type        = bool
  default     = true
}

variable "enable_network_policy" {
  description = "Enable Calico network policy"
  type        = bool
  default     = true
}
