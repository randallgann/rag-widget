# Outputs for SIT Environment
# These values are used by deployment scripts and for reference

output "cluster_name" {
  description = "GKE cluster name"
  value       = google_container_cluster.sit_cluster.name
}

output "cluster_endpoint" {
  description = "GKE cluster endpoint"
  value       = google_container_cluster.sit_cluster.endpoint
  sensitive   = true
}

output "cluster_ca_certificate" {
  description = "GKE cluster CA certificate"
  value       = google_container_cluster.sit_cluster.master_auth[0].cluster_ca_certificate
  sensitive   = true
}

output "cluster_location" {
  description = "GKE cluster location (zone)"
  value       = google_container_cluster.sit_cluster.location
}

output "get_credentials_command" {
  description = "Command to configure kubectl for this cluster"
  value       = "gcloud container clusters get-credentials ${google_container_cluster.sit_cluster.name} --zone ${var.zone} --project ${var.project_id}"
}

output "artifact_registry_url" {
  description = "Artifact Registry URL for pushing images"
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.sit_images.repository_id}"
}

output "workload_service_account" {
  description = "Service account email for workload identity"
  value       = google_service_account.workload_sa.email
}

output "node_service_account" {
  description = "Service account email for GKE nodes"
  value       = google_service_account.gke_node_sa.email
}

# Network outputs
output "vpc_name" {
  description = "VPC network name"
  value       = google_compute_network.sit_vpc.name
}

output "subnet_name" {
  description = "Subnet name"
  value       = google_compute_subnetwork.sit_subnet.name
}

# Storage outputs
output "uploads_bucket" {
  description = "GCS bucket for uploads"
  value       = google_storage_bucket.sit_uploads.name
}

output "transcriptions_bucket" {
  description = "GCS bucket for transcriptions"
  value       = google_storage_bucket.sit_transcriptions.name
}

output "audio_chunks_bucket" {
  description = "GCS bucket for audio chunks"
  value       = google_storage_bucket.sit_audio_chunks.name
}

# Pub/Sub outputs
output "pubsub_topics" {
  description = "Map of Pub/Sub topic names"
  value = {
    video_requests  = google_pubsub_topic.sit_topics["video-processing-requests-sit"].name
    video_progress  = google_pubsub_topic.sit_topics["video-processing-progress-sit"].name
    video_results   = google_pubsub_topic.sit_topics["video-processing-results-sit"].name
    upload_requests = google_pubsub_topic.sit_topics["upload-processing-requests-sit"].name
    url_requests    = google_pubsub_topic.sit_topics["url-processing-requests-sit"].name
  }
}

output "pubsub_subscriptions" {
  description = "Map of Pub/Sub subscription names"
  value = {
    video_requests  = google_pubsub_subscription.sit_subscriptions["video-processing-requests-sit-sub"].name
    video_progress  = google_pubsub_subscription.sit_subscriptions["video-processing-progress-sit-sub"].name
    video_results   = google_pubsub_subscription.sit_subscriptions["video-processing-results-sit-sub"].name
    upload_requests = google_pubsub_subscription.sit_subscriptions["upload-processing-requests-sit-sub"].name
    url_requests    = google_pubsub_subscription.sit_subscriptions["url-processing-requests-sit-sub"].name
  }
}

# Summary output for quick reference
output "summary" {
  description = "Quick reference summary"
  value       = <<-EOT

    SIT Environment Summary
    =======================
    Cluster: ${google_container_cluster.sit_cluster.name}
    Zone: ${var.zone}

    Get kubectl credentials:
      gcloud container clusters get-credentials ${google_container_cluster.sit_cluster.name} --zone ${var.zone} --project ${var.project_id}

    Push images to:
      ${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.sit_images.repository_id}

    Workload Identity SA:
      ${google_service_account.workload_sa.email}
  EOT
}
