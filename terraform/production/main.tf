# Production Environment Terraform Configuration
# Vultr VKE cluster for compute + GCP for Pub/Sub, GCS, Secret Manager
#
# Usage:
#   1. Export VULTR_API_KEY or pass via -var
#   2. terraform init
#   3. terraform plan -var="vultr_api_key=$VULTR_API_KEY"
#   4. terraform apply -var="vultr_api_key=$VULTR_API_KEY"

# ==================== PROVIDERS ====================

provider "vultr" {
  api_key = var.vultr_api_key
}

provider "google" {
  project = var.gcp_project_id
  region  = var.gcp_region
}

# ==================== VULTR RESOURCES ====================

# Private network for cluster nodes
resource "vultr_vpc" "prod_vpc" {
  description    = "Production VKE private network"
  region         = var.vultr_region
  v4_subnet      = "10.200.0.0"
  v4_subnet_mask = 24
}

# VKE Kubernetes cluster with autoscaling node pool
resource "vultr_kubernetes" "prod_cluster" {
  region  = var.vultr_region
  label   = var.cluster_name
  version = var.k8s_version

  node_pools {
    node_quantity = var.min_node_count
    plan          = var.node_plan
    label         = "prod-pool"
    auto_scaler   = true
    min_nodes     = var.min_node_count
    max_nodes     = var.max_node_count
  }
}

# Container registry (free tier, 10GB)
resource "vultr_container_registry" "prod_registry" {
  name   = "ragwidgetprod"
  region = var.vultr_region
  plan   = "start_up"
  public = false
}

# ==================== GCP SERVICES ====================
# Pub/Sub, GCS, IAM — production uses -prod suffix to isolate from dev

# Enable Required APIs
resource "google_project_service" "required_apis" {
  for_each = toset([
    "secretmanager.googleapis.com",
    "pubsub.googleapis.com",
    "storage.googleapis.com",
  ])
  service                    = each.value
  disable_on_destroy         = false
  disable_dependent_services = false
}

# ==================== IAM ====================

# Service account for Pub/Sub and GCS access (mounted as key file in pods)
resource "google_service_account" "pubsub_publisher" {
  account_id   = "pub-sub-publisher-prod"
  display_name = "Production Pub/Sub Publisher Service Account"
}

# Service account roles
resource "google_project_iam_member" "pubsub_roles" {
  for_each = toset([
    "roles/pubsub.publisher",
    "roles/pubsub.subscriber",
    "roles/pubsub.viewer",
    "roles/storage.objectAdmin",
    "roles/secretmanager.secretAccessor",
  ])

  project = var.gcp_project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.pubsub_publisher.email}"
}

# ==================== PUB/SUB ====================

# Pub/Sub Topics (production — -prod suffix to isolate from dev)
resource "google_pubsub_topic" "prod_topics" {
  for_each = toset([
    "video-processing-requests-prod",
    "video-processing-progress-prod",
    "video-processing-results-prod",
    "upload-processing-requests-prod",
    "url-processing-requests-prod",
  ])

  name = each.value

  labels = {
    environment = var.environment
  }
}

# Pub/Sub Subscriptions
resource "google_pubsub_subscription" "prod_subscriptions" {
  for_each = {
    "video-processing-requests-prod-sub"  = "video-processing-requests-prod"
    "video-processing-progress-prod-sub"  = "video-processing-progress-prod"
    "video-processing-results-prod-sub"   = "video-processing-results-prod"
    "upload-processing-requests-prod-sub" = "upload-processing-requests-prod"
    "url-processing-requests-prod-sub"    = "url-processing-requests-prod"
  }

  name  = each.key
  topic = google_pubsub_topic.prod_topics[each.value].name

  ack_deadline_seconds = 600

  labels = {
    environment = var.environment
  }
}

# ==================== CLOUD STORAGE ====================

resource "google_storage_bucket" "prod_uploads" {
  name          = "rag-widget-prod-uploads"
  location      = var.gcp_region
  force_destroy = false

  uniform_bucket_level_access = true

  # Production: 90-day retention
  lifecycle_rule {
    condition {
      age = 90
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}

resource "google_storage_bucket" "prod_transcriptions" {
  name          = "rag-widget-prod-transcriptions"
  location      = var.gcp_region
  force_destroy = false

  uniform_bucket_level_access = true

  lifecycle_rule {
    condition {
      age = 90
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}

resource "google_storage_bucket" "prod_audio_chunks" {
  name          = "rag-widget-prod-audio-chunks"
  location      = var.gcp_region
  force_destroy = false

  uniform_bucket_level_access = true

  # Audio chunks are temporary — auto-delete after 3 days
  lifecycle_rule {
    condition {
      age = 3
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}
