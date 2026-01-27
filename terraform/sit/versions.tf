# Terraform and Provider Version Constraints
# SIT Environment for RAG Widget

terraform {
  required_version = ">= 1.5"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.25"
    }
  }

  backend "gcs" {
    bucket = "rag-widget-terraform-state"
    prefix = "sit/gke-cluster"
  }
}
