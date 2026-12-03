locals {
  api_fqdn      = "${var.api_subdomain}.${trimsuffix(var.domain_name, ".")}."
  receiver_fqdn = "${var.receiver_subdomain}.${trimsuffix(var.domain_name, ".")}."
  admin_fqdn    = "${var.admin_subdomain}.${trimsuffix(var.domain_name, ".")}."
  app_env = {
    TARGET_LANGUAGES     = join(",", var.target_languages)
    ECHO_TARGET_LANGUAGE = var.echo_target_language ? "true" : "false"
  }
}

# Public zone for media.vishwavani.org. It was created by hand in the console,
# so it is adopted with the import block below rather than created fresh.
# The parent vishwavani.org zone (hosted outside this project) must delegate
# NS records to the name servers in the dns_zone_name_servers output.
resource "google_dns_managed_zone" "media" {
  count       = var.manage_dns_records ? 1 : 0
  name        = var.managed_zone_name
  dns_name    = var.domain_name
  description = "Public zone for media.vishwavani.org (LiveTranslate)"
  visibility  = "public"
  labels      = {}

  lifecycle {
    # Deleting the zone would take every hostname offline and change its
    # name servers, breaking delegation from the parent domain.
    prevent_destroy = true
  }
}

import {
  for_each = var.manage_dns_records ? toset([0]) : toset([])
  to       = google_dns_managed_zone.media[each.value]
  id       = "projects/${var.project_id}/managedZones/${var.managed_zone_name}"
}

check "receiver_frontend_dns_mode" {
  assert {
    condition     = !(var.receiver_frontend_bucket_name != "" && var.receiver_frontend_bucket_name == var.admin_frontend_bucket_name)
    error_message = "Admin and receiver frontend bucket names must be distinct when both are set explicitly."
  }
}

check "admin_frontend_dns_mode" {
  assert {
    condition     = !(var.enable_frontend_load_balancer && var.frontend_tls_domains_count < 2)
    error_message = "Frontend load balancer requires both admin and receiver TLS hostnames."
  }
}

check "api_domain_mapping_dns_mode" {
  assert {
    condition     = !(var.enable_api_load_balancer && var.api_tls_domains_count < 1)
    error_message = "API load balancer requires at least one TLS hostname."
  }
}

resource "google_artifact_registry_repository" "backend" {
  location      = var.region
  repository_id = var.artifact_registry_repository_id
  description   = "Container images for ${var.name_prefix}"
  format        = "DOCKER"
}

resource "google_storage_bucket" "admin_frontend" {
  name                        = var.admin_frontend_bucket_name != "" ? var.admin_frontend_bucket_name : "${var.project_id}-${var.name_prefix}-admin"
  location                    = var.frontend_bucket_location
  project                     = var.project_id
  force_destroy               = var.frontend_bucket_force_destroy
  uniform_bucket_level_access = true
  public_access_prevention    = "inherited"

  website {
    main_page_suffix = "index.html"
    not_found_page   = "index.html"
  }

  labels = var.labels
}

resource "google_storage_bucket" "receiver_frontend" {
  name                        = var.receiver_frontend_bucket_name != "" ? var.receiver_frontend_bucket_name : "${var.project_id}-${var.name_prefix}-receiver"
  location                    = var.frontend_bucket_location
  project                     = var.project_id
  force_destroy               = var.frontend_bucket_force_destroy
  uniform_bucket_level_access = true
  public_access_prevention    = "inherited"

  website {
    main_page_suffix = "index.html"
    not_found_page   = "index.html"
  }

  labels = var.labels
}

resource "google_storage_bucket_iam_member" "admin_frontend_public" {
  bucket = google_storage_bucket.admin_frontend.name
  role   = "roles/storage.objectViewer"
  member = "allUsers"
}

resource "google_storage_bucket_iam_member" "receiver_frontend_public" {
  bucket = google_storage_bucket.receiver_frontend.name
  role   = "roles/storage.objectViewer"
  member = "allUsers"
}

resource "google_compute_backend_bucket" "admin_frontend" {
  count       = var.enable_frontend_load_balancer ? 1 : 0
  name        = "${var.name_prefix}-admin-frontend"
  bucket_name = google_storage_bucket.admin_frontend.name
  enable_cdn  = true
}

resource "google_compute_backend_bucket" "receiver_frontend" {
  count       = var.enable_frontend_load_balancer ? 1 : 0
  name        = "${var.name_prefix}-receiver-frontend"
  bucket_name = google_storage_bucket.receiver_frontend.name
  enable_cdn  = true
}

resource "google_compute_global_address" "frontend" {
  count = var.enable_frontend_load_balancer ? 1 : 0
  name  = "${var.name_prefix}-frontend-ip"
}

resource "google_compute_managed_ssl_certificate" "frontend" {
  count = var.enable_frontend_load_balancer ? 1 : 0
  name  = "${var.name_prefix}-frontend-cert"

  managed {
    domains = [trimsuffix(local.admin_fqdn, "."), trimsuffix(local.receiver_fqdn, ".")]
  }
}

resource "google_compute_url_map" "frontend" {
  count           = var.enable_frontend_load_balancer ? 1 : 0
  name            = "${var.name_prefix}-frontend-map"
  default_service = google_compute_backend_bucket.receiver_frontend[0].id

  # Backend buckets ignore the bucket website config, so "/" and SPA deep links
  # resolve to missing objects. Serve index.html for those instead.
  default_custom_error_response_policy {
    error_response_rule {
      match_response_codes   = ["404"]
      path                   = "/index.html"
      override_response_code = 200
    }
    error_service = google_compute_backend_bucket.receiver_frontend[0].id
  }

  host_rule {
    hosts        = [trimsuffix(local.admin_fqdn, ".")]
    path_matcher = "admin"
  }

  host_rule {
    hosts        = [trimsuffix(local.receiver_fqdn, ".")]
    path_matcher = "receiver"
  }

  path_matcher {
    name            = "admin"
    default_service = google_compute_backend_bucket.admin_frontend[0].id

    default_custom_error_response_policy {
      error_response_rule {
        match_response_codes   = ["404"]
        path                   = "/index.html"
        override_response_code = 200
      }
      error_service = google_compute_backend_bucket.admin_frontend[0].id
    }
  }

  path_matcher {
    name            = "receiver"
    default_service = google_compute_backend_bucket.receiver_frontend[0].id

    default_custom_error_response_policy {
      error_response_rule {
        match_response_codes   = ["404"]
        path                   = "/index.html"
        override_response_code = 200
      }
      error_service = google_compute_backend_bucket.receiver_frontend[0].id
    }
  }
}

resource "google_compute_target_https_proxy" "frontend" {
  count            = var.enable_frontend_load_balancer ? 1 : 0
  name             = "${var.name_prefix}-frontend-https-proxy"
  url_map          = google_compute_url_map.frontend[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.frontend[0].id]
}

resource "google_compute_global_forwarding_rule" "frontend_https" {
  count                 = var.enable_frontend_load_balancer ? 1 : 0
  name                  = "${var.name_prefix}-frontend-https"
  ip_address            = google_compute_global_address.frontend[0].address
  ip_protocol           = "TCP"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  port_range            = "443"
  target                = google_compute_target_https_proxy.frontend[0].id
}

resource "google_service_account" "backend" {
  account_id   = substr(replace("${var.name_prefix}-backend", "_", "-"), 0, 28)
  display_name = "${var.name_prefix} backend runtime"
}

resource "google_project_iam_member" "service_account_roles" {
  for_each = toset(var.service_account_roles)

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.backend.email}"
}

resource "google_cloud_run_v2_service" "backend" {
  name                = "${var.name_prefix}-backend"
  location            = var.region
  ingress             = var.cloud_run_ingress
  deletion_protection = false

  template {
    service_account                  = google_service_account.backend.email
    timeout                          = "${var.cloud_run_timeout_seconds}s"
    max_instance_request_concurrency = var.cloud_run_concurrency

    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    containers {
      image = var.container_image

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }
        cpu_idle = false
      }

      ports {
        container_port = var.backend_port
      }

      dynamic "env" {
        for_each = local.app_env
        content {
          name  = env.key
          value = env.value
        }
      }

      env {
        name = "GEMINI_API_KEY"
        value_source {
          secret_key_ref {
            secret  = var.gemini_api_key_secret_id
            version = var.gemini_api_key_secret_version
          }
        }
      }

      env {
        name = "ADMIN_TOKEN"
        value_source {
          secret_key_ref {
            secret  = var.admin_token_secret_id
            version = var.admin_token_secret_version
          }
        }
      }
    }
  }
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  count    = var.allow_unauthenticated ? 1 : 0
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.backend.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_compute_region_network_endpoint_group" "backend" {
  count                 = var.enable_api_load_balancer ? 1 : 0
  name                  = "${var.name_prefix}-backend-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.backend.name
  }
}

resource "google_compute_backend_service" "backend" {
  count                 = var.enable_api_load_balancer ? 1 : 0
  name                  = "${var.name_prefix}-backend-service"
  project               = var.project_id
  protocol              = "HTTP"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  # timeout_sec is rejected for serverless NEG backends; the Cloud Run service
  # timeout (var.cloud_run_timeout_seconds) governs long-lived requests instead.

  backend {
    group = google_compute_region_network_endpoint_group.backend[0].id
  }
}

resource "google_compute_global_address" "backend" {
  count = var.enable_api_load_balancer ? 1 : 0
  name  = "${var.name_prefix}-backend-ip"
}

resource "google_compute_managed_ssl_certificate" "backend" {
  count = var.enable_api_load_balancer ? 1 : 0
  name  = "${var.name_prefix}-backend-cert"

  managed {
    domains = [trimsuffix(local.api_fqdn, ".")]
  }
}

resource "google_compute_url_map" "backend" {
  count           = var.enable_api_load_balancer ? 1 : 0
  name            = "${var.name_prefix}-backend-map"
  default_service = google_compute_backend_service.backend[0].id
}

resource "google_compute_target_https_proxy" "backend" {
  count            = var.enable_api_load_balancer ? 1 : 0
  name             = "${var.name_prefix}-backend-https-proxy"
  url_map          = google_compute_url_map.backend[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.backend[0].id]
}

resource "google_compute_global_forwarding_rule" "backend_https" {
  count                 = var.enable_api_load_balancer ? 1 : 0
  name                  = "${var.name_prefix}-backend-https"
  ip_address            = google_compute_global_address.backend[0].address
  ip_protocol           = "TCP"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  port_range            = "443"
  target                = google_compute_target_https_proxy.backend[0].id
}

resource "google_dns_record_set" "api_a" {
  count = var.manage_dns_records && var.enable_api_load_balancer ? 1 : 0

  name         = local.api_fqdn
  managed_zone = google_dns_managed_zone.media[0].name
  type         = "A"
  ttl          = 300
  rrdatas      = [google_compute_global_address.backend[0].address]
}

resource "google_dns_record_set" "receiver_a" {
  count        = var.manage_dns_records && var.enable_frontend_load_balancer ? 1 : 0
  name         = local.receiver_fqdn
  managed_zone = google_dns_managed_zone.media[0].name
  type         = "A"
  ttl          = 300
  rrdatas      = [google_compute_global_address.frontend[0].address]
}

resource "google_dns_record_set" "admin_a" {
  count        = var.manage_dns_records && var.enable_frontend_load_balancer ? 1 : 0
  name         = local.admin_fqdn
  managed_zone = google_dns_managed_zone.media[0].name
  type         = "A"
  ttl          = 300
  rrdatas      = [google_compute_global_address.frontend[0].address]
}