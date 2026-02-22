# Terraform and Provider Version Constraints
# Production Environment for RAG Widget (Vultr VKE + GCP Services)

terraform {
  required_version = ">= 1.5"

  required_providers {
    vultr = {
      source  = "vultr/vultr"
      version = "~> 2.27"
    }
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }

  backend "gcs" {
    bucket = "rag-widget-terraform-state"
    prefix = "production/vultr-cluster"
  }
}
