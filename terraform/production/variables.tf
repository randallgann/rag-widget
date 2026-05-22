# Input Variables for Production Environment
# Override defaults via terraform.tfvars or -var flags

# ==================== VULTR CONFIGURATION ====================

variable "vultr_api_key" {
  description = "Vultr API key for managing VKE cluster and registry"
  type        = string
  sensitive   = true
}

variable "vultr_region" {
  description = "Vultr region (ord = Chicago, lowest latency to GCP us-central1)"
  type        = string
  default     = "ord"
}

variable "cluster_name" {
  description = "VKE cluster label"
  type        = string
  default     = "rag-widget-prod"
}

variable "k8s_version" {
  description = "Kubernetes version for VKE cluster (must be a currently-offered VKE version; query GET /v2/kubernetes/versions)"
  type        = string
  default     = "v1.34.5+1"
}

variable "node_plan" {
  description = "Vultr compute plan for worker nodes (vc2-4c-8gb = 4 vCPU, 8GB RAM)"
  type        = string
  default     = "vc2-4c-8gb"
}

variable "min_node_count" {
  description = "Minimum number of nodes in the autoscaling pool"
  type        = number
  default     = 2
}

variable "max_node_count" {
  description = "Maximum number of nodes in the autoscaling pool"
  type        = number
  default     = 5
}

# ==================== GCP CONFIGURATION ====================

variable "gcp_project_id" {
  description = "GCP project ID for Pub/Sub, GCS, and Secret Manager"
  type        = string
  default     = "rag-widget"
}

variable "gcp_region" {
  description = "GCP region for Pub/Sub and GCS resources"
  type        = string
  default     = "us-central1"
}

variable "environment" {
  description = "Environment name for labeling resources"
  type        = string
  default     = "production"
}
