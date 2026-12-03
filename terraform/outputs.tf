output "artifact_registry_repository" {
  description = "Artifact Registry repository for backend container images."
  value       = google_artifact_registry_repository.backend.name
}

output "api_url" {
  description = "Public backend service URL."
  value       = var.enable_api_load_balancer ? "https://${trimsuffix(local.api_fqdn, ".")}" : google_cloud_run_v2_service.backend.uri
}

output "receiver_url" {
  description = "Public receiver frontend URL."
  value       = "https://${trimsuffix(local.receiver_fqdn, ".")}"
}

output "admin_url" {
  description = "Public admin frontend URL."
  value       = "https://${trimsuffix(local.admin_fqdn, ".")}"
}

output "backend_service_name" {
  description = "Cloud Run service name."
  value       = google_cloud_run_v2_service.backend.name
}

output "backend_service_account" {
  description = "Service account attached to the backend service."
  value       = google_service_account.backend.email
}

output "admin_frontend_bucket_name" {
  description = "Cloud Storage bucket name for the admin frontend."
  value       = google_storage_bucket.admin_frontend.name
}

output "receiver_frontend_bucket_name" {
  description = "Cloud Storage bucket name for the receiver frontend."
  value       = google_storage_bucket.receiver_frontend.name
}

output "frontend_load_balancer_ip" {
  description = "Global IP address for the frontend HTTPS load balancer."
  value       = var.enable_frontend_load_balancer ? google_compute_global_address.frontend[0].address : null
}

output "backend_load_balancer_ip" {
  description = "Global IP address for the backend HTTPS load balancer."
  value       = var.enable_api_load_balancer ? google_compute_global_address.backend[0].address : null
}
output "dns_zone_name_servers" {
  description = "Cloud DNS name servers for media.vishwavani.org. The parent vishwavani.org zone must delegate NS records to these."
  value       = var.manage_dns_records ? google_dns_managed_zone.media[0].name_servers : null
}
