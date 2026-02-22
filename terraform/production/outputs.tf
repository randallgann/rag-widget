# Outputs for Production Environment
# These values are used by deployment scripts and for reference

# ==================== VULTR CLUSTER ====================

output "cluster_id" {
  description = "VKE cluster ID"
  value       = vultr_kubernetes.prod_cluster.id
}

output "cluster_endpoint" {
  description = "VKE cluster API endpoint"
  value       = vultr_kubernetes.prod_cluster.endpoint
  sensitive   = true
}

output "kubeconfig" {
  description = "Base64-encoded kubeconfig for the VKE cluster"
  value       = vultr_kubernetes.prod_cluster.kube_config
  sensitive   = true
}

output "cluster_status" {
  description = "VKE cluster status"
  value       = vultr_kubernetes.prod_cluster.status
}

# ==================== VULTR REGISTRY ====================

output "container_registry_urn" {
  description = "Vultr Container Registry URN"
  value       = vultr_container_registry.prod_registry.urn
}

output "container_registry_name" {
  description = "Vultr Container Registry name"
  value       = vultr_container_registry.prod_registry.name
}

output "container_registry_root_user" {
  description = "Registry root user for docker login"
  value       = vultr_container_registry.prod_registry.root_user
  sensitive   = true
}

# ==================== GCP IAM ====================

output "gcp_service_account" {
  description = "GCP service account email for Pub/Sub and GCS"
  value       = google_service_account.pubsub_publisher.email
}

# ==================== STORAGE ====================

output "gcs_buckets" {
  description = "Map of GCS bucket names"
  value = {
    uploads        = google_storage_bucket.prod_uploads.name
    transcriptions = google_storage_bucket.prod_transcriptions.name
    audio_chunks   = google_storage_bucket.prod_audio_chunks.name
  }
}

# ==================== PUB/SUB ====================

output "pubsub_topics" {
  description = "Map of Pub/Sub topic names"
  value = {
    video_requests  = google_pubsub_topic.prod_topics["video-processing-requests-prod"].name
    video_progress  = google_pubsub_topic.prod_topics["video-processing-progress-prod"].name
    video_results   = google_pubsub_topic.prod_topics["video-processing-results-prod"].name
    upload_requests = google_pubsub_topic.prod_topics["upload-processing-requests-prod"].name
    url_requests    = google_pubsub_topic.prod_topics["url-processing-requests-prod"].name
  }
}

output "pubsub_subscriptions" {
  description = "Map of Pub/Sub subscription names"
  value = {
    video_requests  = google_pubsub_subscription.prod_subscriptions["video-processing-requests-prod-sub"].name
    video_progress  = google_pubsub_subscription.prod_subscriptions["video-processing-progress-prod-sub"].name
    video_results   = google_pubsub_subscription.prod_subscriptions["video-processing-results-prod-sub"].name
    upload_requests = google_pubsub_subscription.prod_subscriptions["upload-processing-requests-prod-sub"].name
    url_requests    = google_pubsub_subscription.prod_subscriptions["url-processing-requests-prod-sub"].name
  }
}

# ==================== CONVENIENCE ====================

output "configure_kubectl_command" {
  description = "Command to configure kubectl from Terraform output"
  value       = "terraform output -raw kubeconfig | base64 -d > ~/.kube/vke-prod-config && export KUBECONFIG=~/.kube/vke-prod-config"
}

output "summary" {
  description = "Quick reference summary"
  value       = <<-EOT

    Production Environment Summary (Vultr VKE + GCP)
    ==================================================
    Cluster: ${vultr_kubernetes.prod_cluster.label}
    Region:  ${var.vultr_region} (Chicago)
    Status:  ${vultr_kubernetes.prod_cluster.status}

    Registry: ${vultr_container_registry.prod_registry.name}

    Configure kubectl:
      terraform output -raw kubeconfig | base64 -d > ~/.kube/vke-prod-config
      export KUBECONFIG=~/.kube/vke-prod-config

    GCP Service Account:
      ${google_service_account.pubsub_publisher.email}

    GCS Buckets:
      Uploads:        ${google_storage_bucket.prod_uploads.name}
      Transcriptions: ${google_storage_bucket.prod_transcriptions.name}
      Audio Chunks:   ${google_storage_bucket.prod_audio_chunks.name}
  EOT
}
