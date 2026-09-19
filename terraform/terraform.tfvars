project_id               = "vvlivetranslateproject"
region                   = "asia-south1"
zone                     = "asia-south1-a"
managed_zone_name        = "media-vishwavani"
manage_dns_records       = true
container_image          = "asia-south1-docker.pkg.dev/vvlivetranslateproject/livetranslate/livetranslate-server:2026-09-19-lang-labels"
gemini_api_key_secret_id = "livetranslate-gemini-api-key"
admin_token_secret_id    = "livetranslate-admin-token"

target_languages = ["ta", "te", "kn", "hi", "ml", "mr", "or", "ne", "bn", "en"]

cloud_run_min_instances   = 1
cloud_run_max_instances   = 1
cloud_run_concurrency     = 500
cloud_run_cpu             = "2"
cloud_run_memory          = "2Gi"
cloud_run_timeout_seconds = 3600

enable_frontend_load_balancer = true
frontend_bucket_location      = "ASIA-SOUTH1"
enable_api_load_balancer      = true

# Optional explicit bucket names if you want to avoid Terraform-generated defaults.
# admin_frontend_bucket_name    = "vvlivetranslateproject-livetranslate-admin"
# receiver_frontend_bucket_name = "vvlivetranslateproject-livetranslate-receiver"

# Terraform will point api.media.vishwavani.org at the backend HTTPS load balancer IP.
