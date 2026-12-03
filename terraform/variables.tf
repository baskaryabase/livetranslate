variable "project_id" {
  description = "GCP project ID that owns Cloud Run and DNS resources."
  type        = string
}

variable "region" {
  description = "GCP region for Cloud Run and Artifact Registry resources."
  type        = string
}

variable "zone" {
  description = "GCP zone retained for provider compatibility and optional future zonal resources."
  type        = string
}

variable "name_prefix" {
  description = "Prefix used for resource naming."
  type        = string
  default     = "livetranslate"
}

variable "backend_port" {
  description = "Internal port the Node backend listens on."
  type        = number
  default     = 8080
}

variable "managed_zone_name" {
  description = "Cloud DNS managed zone name for media.vishwavani.org. Terraform manages it and imports the existing zone on first apply."
  type        = string
}

variable "manage_dns_records" {
  description = "Whether Terraform manages the Cloud DNS zone and its A records. Disable this when DNS is managed manually outside Terraform."
  type        = bool
  default     = false
}

variable "domain_name" {
  description = "DNS name of the existing managed zone."
  type        = string
  default     = "media.vishwavani.org."
}

variable "api_subdomain" {
  description = "Backend API hostname under the managed zone."
  type        = string
  default     = "api"
}

variable "receiver_subdomain" {
  description = "Receiver frontend hostname under the managed zone."
  type        = string
  default     = "receiver"
}

variable "admin_subdomain" {
  description = "Admin frontend hostname under the managed zone."
  type        = string
  default     = "admin"
}

variable "enable_frontend_load_balancer" {
  description = "Whether to provision GCS-backed frontend buckets behind a global HTTPS load balancer and CDN."
  type        = bool
  default     = true
}

variable "frontend_bucket_location" {
  description = "Location for frontend static asset buckets."
  type        = string
  default     = "ASIA-SOUTH1"
}

variable "frontend_bucket_force_destroy" {
  description = "Whether frontend buckets can be destroyed with objects still present."
  type        = bool
  default     = false
}

variable "admin_frontend_bucket_name" {
  description = "Optional explicit bucket name for the admin frontend."
  type        = string
  default     = ""
}

variable "receiver_frontend_bucket_name" {
  description = "Optional explicit bucket name for the receiver frontend."
  type        = string
  default     = ""
}

variable "frontend_tls_domains_count" {
  description = "Guard value for frontend TLS domain provisioning. Leave at 2 when using both admin and receiver hostnames."
  type        = number
  default     = 2
}

variable "artifact_registry_repository_id" {
  description = "Artifact Registry repository ID that stores backend container images."
  type        = string
  default     = "livetranslate"
}

variable "container_image" {
  description = "Full Artifact Registry image reference to deploy on Cloud Run."
  type        = string
}

variable "gemini_api_key_secret_id" {
  description = "Secret Manager secret ID that stores the Gemini API key."
  type        = string
}

variable "gemini_api_key_secret_version" {
  description = "Secret Manager version for GEMINI_API_KEY."
  type        = string
  default     = "latest"
}

variable "admin_token_secret_id" {
  description = "Secret Manager secret ID that stores the admin token."
  type        = string
}

variable "admin_token_secret_version" {
  description = "Secret Manager version for ADMIN_TOKEN."
  type        = string
  default     = "latest"
}

variable "target_languages" {
  description = "BCP-47 target languages for the backend."
  type        = list(string)
  default     = ["ta", "te", "kn", "hi", "en"]
}

variable "echo_target_language" {
  description = "Whether the backend should echo the target language name in prompts."
  type        = bool
  default     = true
}

variable "labels" {
  description = "Labels applied to supported resources."
  type        = map(string)
  default = {
    app = "livetranslate"
  }
}

variable "service_account_roles" {
  description = "Project roles granted to the backend service account."
  type        = list(string)
  default = [
    "roles/logging.logWriter",
    "roles/monitoring.metricWriter",
    "roles/secretmanager.secretAccessor",
  ]
}

variable "cloud_run_ingress" {
  description = "Ingress policy for the Cloud Run service."
  type        = string
  default     = "INGRESS_TRAFFIC_ALL"
}

variable "cloud_run_min_instances" {
  description = "Minimum serving instances for the backend Cloud Run service."
  type        = number
  default     = 1
}

variable "cloud_run_max_instances" {
  description = "Maximum serving instances for the backend Cloud Run service."
  type        = number
  default     = 1
}

variable "cloud_run_timeout_seconds" {
  description = "Request timeout for Cloud Run in seconds."
  type        = number
  default     = 3600
}

variable "cloud_run_concurrency" {
  description = "Maximum concurrent requests per Cloud Run instance."
  type        = number
  default     = 500
}

variable "cloud_run_cpu" {
  description = "CPU limit for the backend Cloud Run container."
  type        = string
  default     = "2"
}

variable "cloud_run_memory" {
  description = "Memory limit for the backend Cloud Run container."
  type        = string
  default     = "2Gi"
}

variable "allow_unauthenticated" {
  description = "Whether to grant public invoker access to the Cloud Run service."
  type        = bool
  default     = true
}

variable "enable_api_load_balancer" {
  description = "Whether to provision a global HTTPS load balancer in front of the Cloud Run backend service."
  type        = bool
  default     = true
}

variable "api_tls_domains_count" {
  description = "Guard value for API TLS hostname provisioning. Leave at 1 when using the api hostname."
  type        = number
  default     = 1
}