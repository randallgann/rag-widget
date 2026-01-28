# SIT Environment Terraform Configuration
# Main resource definitions for GKE cluster and supporting infrastructure
#
# Usage:
#   1. Run bootstrap-terraform-state.sh first (one-time)
#   2. terraform init
#   3. terraform plan
#   4. terraform apply

# Provider Configuration
provider "google" {
  project = var.project_id
  region  = var.region
}

# Enable Required APIs
resource "google_project_service" "required_apis" {
  for_each = toset([
    "compute.googleapis.com",
    "container.googleapis.com",
    "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com",
    "pubsub.googleapis.com",
  ])
  service                    = each.value
  disable_on_destroy         = false
  disable_dependent_services = false
}

# ==================== NETWORKING ====================

# VPC Network
resource "google_compute_network" "sit_vpc" {
  name                    = "${var.cluster_name}-vpc"
  auto_create_subnetworks = false

  depends_on = [google_project_service.required_apis]
}

# Subnet with secondary ranges for GKE
resource "google_compute_subnetwork" "sit_subnet" {
  name          = "${var.cluster_name}-subnet"
  ip_cidr_range = var.subnet_cidr
  region        = var.region
  network       = google_compute_network.sit_vpc.id

  private_ip_google_access = true

  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = var.pods_cidr
  }

  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = var.services_cidr
  }
}

# Cloud Router for NAT
resource "google_compute_router" "sit_router" {
  name    = "${var.cluster_name}-router"
  region  = var.region
  network = google_compute_network.sit_vpc.id
}

# Cloud NAT for private nodes to access internet
resource "google_compute_router_nat" "sit_nat" {
  name                               = "${var.cluster_name}-nat"
  router                             = google_compute_router.sit_router.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}

# Firewall: Allow internal communication
resource "google_compute_firewall" "allow_internal" {
  name    = "${var.cluster_name}-allow-internal"
  network = google_compute_network.sit_vpc.name

  allow {
    protocol = "tcp"
    ports    = ["0-65535"]
  }

  allow {
    protocol = "udp"
    ports    = ["0-65535"]
  }

  allow {
    protocol = "icmp"
  }

  source_ranges = ["10.100.0.0/16"]
}

# ==================== IAM ====================

# Service account for GKE nodes
resource "google_service_account" "gke_node_sa" {
  account_id   = "${var.cluster_name}-node-sa"
  display_name = "SIT GKE Node Service Account"
}

# Node service account roles
resource "google_project_iam_member" "gke_node_roles" {
  for_each = toset([
    "roles/logging.logWriter",
    "roles/monitoring.metricWriter",
    "roles/monitoring.viewer",
    "roles/stackdriver.resourceMetadata.writer",
    "roles/artifactregistry.reader",
    "roles/storage.objectViewer",
  ])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.gke_node_sa.email}"
}

# Workload service account (for pods)
resource "google_service_account" "workload_sa" {
  account_id   = "${var.cluster_name}-workload-sa"
  display_name = "SIT Workload Service Account"
}

# Workload service account roles
resource "google_project_iam_member" "workload_roles" {
  for_each = toset([
    "roles/pubsub.publisher",
    "roles/pubsub.subscriber",
    "roles/pubsub.viewer",
    "roles/storage.objectAdmin",
    "roles/secretmanager.secretAccessor",
  ])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.workload_sa.email}"
}

# Workload Identity binding
resource "google_service_account_iam_member" "workload_identity" {
  service_account_id = google_service_account.workload_sa.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[rag-widget-sit/default]"
}

# ==================== GKE CLUSTER ====================

# GKE Cluster (Zonal for free tier)
resource "google_container_cluster" "sit_cluster" {
  name     = var.cluster_name
  location = var.zone

  # Use separately managed node pool
  remove_default_node_pool = true
  initial_node_count       = 1

  # CRITICAL: Must be false to allow terraform destroy
  deletion_protection = false

  # Networking
  network         = google_compute_network.sit_vpc.self_link
  subnetwork      = google_compute_subnetwork.sit_subnet.self_link
  networking_mode = "VPC_NATIVE"

  # Release channel
  release_channel {
    channel = "REGULAR"
  }

  # Workload Identity
  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  # IP allocation
  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  # Private cluster (nodes have internal IPs only)
  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
    master_ipv4_cidr_block  = var.master_cidr
  }

  # Master authorized networks
  master_authorized_networks_config {
    cidr_blocks {
      cidr_block   = "0.0.0.0/0"
      display_name = "all"
    }
  }

  # Cluster autoscaling
  cluster_autoscaling {
    enabled             = true
    autoscaling_profile = "OPTIMIZE_UTILIZATION"

    resource_limits {
      resource_type = "cpu"
      minimum       = 2
      maximum       = 32
    }
    resource_limits {
      resource_type = "memory"
      minimum       = 4
      maximum       = 128
    }
  }

  # Addons
  addons_config {
    http_load_balancing {
      disabled = false
    }
    horizontal_pod_autoscaling {
      disabled = false
    }
    network_policy_config {
      disabled = !var.enable_network_policy
    }
  }

  # Network policy
  dynamic "network_policy" {
    for_each = var.enable_network_policy ? [1] : []
    content {
      enabled  = true
      provider = "CALICO"
    }
  }

  # Resource labels for cost tracking
  resource_labels = {
    environment = var.environment
    managed-by  = "terraform"
    project     = "rag-widget"
  }

  depends_on = [
    google_project_service.required_apis,
    google_compute_subnetwork.sit_subnet,
  ]
}

# Spot Node Pool for cost savings
resource "google_container_node_pool" "spot_pool" {
  name     = "spot-pool"
  cluster  = google_container_cluster.sit_cluster.id
  location = var.zone

  # Autoscaling
  autoscaling {
    min_node_count  = var.min_node_count
    max_node_count  = var.max_node_count
    location_policy = "ANY"
  }

  # Management
  management {
    auto_repair  = true
    auto_upgrade = true
  }

  node_config {
    # Spot VMs for 60-91% cost savings
    spot         = var.enable_spot_vms
    machine_type = var.node_machine_type
    disk_size_gb = var.node_disk_size_gb
    disk_type    = "pd-standard"

    # Workload Identity
    workload_metadata_config {
      mode = "GKE_METADATA"
    }

    # Service account
    service_account = google_service_account.gke_node_sa.email
    oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]

    # Security
    shielded_instance_config {
      enable_secure_boot          = true
      enable_integrity_monitoring = true
    }

    # Labels
    labels = {
      environment = var.environment
      node-type   = var.enable_spot_vms ? "spot" : "on-demand"
    }

    # Taints for spot nodes (workloads must tolerate)
    dynamic "taint" {
      for_each = var.enable_spot_vms ? [1] : []
      content {
        key    = "cloud.google.com/gke-spot"
        value  = "true"
        effect = "NO_SCHEDULE"
      }
    }
  }
}

# ==================== GCP SERVICES ====================

# Artifact Registry for SIT images
resource "google_artifact_registry_repository" "sit_images" {
  location      = var.region
  repository_id = "sit-images"
  format        = "DOCKER"

  labels = {
    environment = var.environment
  }
}

# Pub/Sub Topics for SIT
resource "google_pubsub_topic" "sit_topics" {
  for_each = toset([
    "video-processing-requests-sit",
    "video-processing-progress-sit",
    "video-processing-results-sit",
    "upload-processing-requests-sit",
    "url-processing-requests-sit",
  ])

  name = each.value

  labels = {
    environment = var.environment
  }
}

# Pub/Sub Subscriptions for SIT
resource "google_pubsub_subscription" "sit_subscriptions" {
  for_each = {
    "video-processing-requests-sit-sub"  = "video-processing-requests-sit"
    "video-processing-progress-sit-sub"  = "video-processing-progress-sit"
    "video-processing-results-sit-sub"   = "video-processing-results-sit"
    "upload-processing-requests-sit-sub" = "upload-processing-requests-sit"
    "url-processing-requests-sit-sub"    = "url-processing-requests-sit"
  }

  name  = each.key
  topic = google_pubsub_topic.sit_topics[each.value].name

  ack_deadline_seconds = 600

  labels = {
    environment = var.environment
  }
}

# Cloud Storage buckets for SIT
resource "google_storage_bucket" "sit_uploads" {
  name          = "rag-widget-sit-uploads"
  location      = var.region
  force_destroy = true

  uniform_bucket_level_access = true

  # Auto-delete objects after 7 days (SIT is ephemeral)
  lifecycle_rule {
    condition {
      age = 7
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}

resource "google_storage_bucket" "sit_transcriptions" {
  name          = "rag-widget-sit-transcriptions"
  location      = var.region
  force_destroy = true

  uniform_bucket_level_access = true

  lifecycle_rule {
    condition {
      age = 7
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}

resource "google_storage_bucket" "sit_audio_chunks" {
  name          = "rag-widget-sit-audio-chunks"
  location      = var.region
  force_destroy = true

  uniform_bucket_level_access = true

  # Auto-delete audio chunks after 1 day
  lifecycle_rule {
    condition {
      age = 1
    }
    action {
      type = "Delete"
    }
  }

  labels = {
    environment = var.environment
  }
}
