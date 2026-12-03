# LiveTranslate infrastructure at a glance

A one-page map of what Terraform creates in GCP project `vvlivetranslateproject` (region `asia-south1`) and how a request flows through it. For setup and deploy steps, see [README.md](README.md).

## Flow diagram

```mermaid
flowchart LR
    subgraph Users
        A[Admin / speaker<br/>browser]
        R[Listener<br/>browser]
        OP[Operator laptop<br/>scripts/*.sh]
    end

    subgraph DNS["Cloud DNS · media.vishwavani.org"]
        D1[admin.media...]
        D2[receiver.media...]
        D3[api.media...]
    end

    subgraph FE["Frontend HTTPS load balancer + CDN"]
        FIP[Global IP<br/>livetranslate-frontend-ip]
        FCERT[Managed SSL cert<br/>admin + receiver]
        FMAP[URL map<br/>host-based routing,<br/>404 → index.html]
        BB1[Backend bucket<br/>admin · CDN]
        BB2[Backend bucket<br/>receiver · CDN]
    end

    subgraph GCS["Cloud Storage"]
        S1[(admin bucket)]
        S2[(receiver bucket)]
    end

    subgraph BE["API HTTPS load balancer"]
        BIP[Global IP<br/>livetranslate-backend-ip]
        BCERT[Managed SSL cert<br/>api]
        BMAP[URL map]
        BSVC[Backend service]
        NEG[Serverless NEG]
    end

    subgraph RUN["Cloud Run"]
        CR[livetranslate-backend<br/>Node · 2 vCPU / 2Gi<br/>min=max=1 instance]
        SA[Service account<br/>livetranslate-backend]
    end

    SM[(Secret Manager<br/>GEMINI_API_KEY<br/>ADMIN_TOKEN)]
    AR[(Artifact Registry<br/>livetranslate images)]
    GEM[[Gemini Live API]]

    A --> D1 --> FIP
    R --> D2 --> FIP
    FIP --> FCERT --> FMAP
    FMAP -->|admin host| BB1 --> S1
    FMAP -->|receiver host| BB2 --> S2

    A -. "wss /ws/admin<br/>mic audio in" .-> D3
    R -. "wss /ws/receive?lang=xx<br/>translated audio + captions" .-> D3
    D3 --> BIP --> BCERT --> BMAP --> BSVC --> NEG --> CR

    CR -->|runs as| SA
    SA -->|reads| SM
    CR <-->|one session per language| GEM
    AR -->|container image| CR

    OP -->|docker push| AR
    OP -->|gsutil rsync dist/| S1
    OP -->|gsutil rsync dist/| S2
    OP -->|terraform apply| CR
```

**In short:** the browser loads the static admin or receiver app from Cloud Storage through the frontend load balancer and CDN. The app then opens a WebSocket to `api.media.vishwavani.org`, which passes through the API load balancer to the single Cloud Run instance. The admin streams microphone audio in, Cloud Run sends it to one Gemini session per target language, and each listener receives translated audio and captions for the language they picked.

## Components

| # | Component | Terraform resource(s) | What it does |
|---|-----------|-----------------------|--------------|
| 1 | **Artifact Registry** | `google_artifact_registry_repository.backend` | Docker repo `livetranslate` that holds the backend image (`livetranslate-server:<tag>`). |
| 2 | **Cloud Run service** | `google_cloud_run_v2_service.backend` | Runs the Node backend (`server/`) on port 8080. Always one warm instance, CPU always on, 1-hour request timeout for long-lived WebSockets. |
| 3 | **Public invoker** | `google_cloud_run_v2_service_iam_member.public_invoker` | Lets anyone call the service (`allUsers` → `roles/run.invoker`). The admin WebSocket is protected by `ADMIN_TOKEN` instead. |
| 4 | **Service account** | `google_service_account.backend` + `google_project_iam_member.service_account_roles` | Identity the backend runs as, with roles to read secrets, write logs and write metrics. |
| 5 | **Secrets** *(not created by Terraform)* | referenced by ID in Cloud Run env | `livetranslate-gemini-api-key` and `livetranslate-admin-token` in Secret Manager, injected as env vars. |
| 6 | **API load balancer** | `google_compute_region_network_endpoint_group`, `google_compute_backend_service`, `google_compute_url_map`, `google_compute_target_https_proxy`, `google_compute_global_forwarding_rule`, `google_compute_global_address`, `google_compute_managed_ssl_certificate` (all `.backend`) | Global HTTPS entry point for `api.media.vishwavani.org`. Terminates TLS and forwards to Cloud Run through a serverless NEG. |
| 7 | **Frontend buckets** | `google_storage_bucket.admin_frontend`, `.receiver_frontend` + public `objectViewer` IAM | Hold the built Vite apps (`admin-app/dist`, `receiver-app/dist`). |
| 8 | **Frontend load balancer + CDN** | `google_compute_backend_bucket` ×2, `google_compute_url_map.frontend`, `google_compute_target_https_proxy.frontend`, `google_compute_global_forwarding_rule.frontend_https`, `google_compute_global_address.frontend`, `google_compute_managed_ssl_certificate.frontend` | One HTTPS load balancer for both frontends. Routes by host name, caches through Cloud CDN, and serves `index.html` on 404 so single-page-app routes work. |
| 9 | **DNS zone** | `google_dns_managed_zone.media` (adopted with an `import` block, `prevent_destroy` on) | Public zone `media-vishwavani` for `media.vishwavani.org.`. Its name servers (output `dns_zone_name_servers`) must be delegated from the parent `vishwavani.org` zone, which lives outside this repo. |
| 10 | **DNS records** | `google_dns_record_set.api_a`, `.admin_a`, `.receiver_a` | A records that point `api.` at the API load balancer IP, and `admin.` and `receiver.` at the frontend load balancer IP. |

## Key settings (from `terraform.tfvars`)

| Setting | Value |
|---------|-------|
| Project / region | `vvlivetranslateproject` / `asia-south1` |
| Backend image | `asia-south1-docker.pkg.dev/vvlivetranslateproject/livetranslate/livetranslate-server:2026-09-19-lang-labels` |
| Target languages | `ta, te, kn, hi, ml, mr, or, ne, bn, en` |
| Cloud Run sizing | 2 vCPU, 2Gi, concurrency 500, min = max = 1 instance |
| DNS zone + records managed by Terraform | yes (`manage_dns_records = true`) |

## Things to know

- **Single instance by design.** The backend keeps rooms and Gemini sessions in memory, so `cloud_run_max_instances` must stay at `1` until shared state is added.
- **State is local.** `terraform.tfstate` lives only on the operator's machine and is gitignored. Losing it means Terraform no longer knows what it manages. Consider a GCS backend.
- **Not managed by Terraform:** the Secret Manager secrets, the NS delegation in the parent `vishwavani.org` zone, enabled GCP APIs, billing, and the files inside the frontend buckets (uploaded by `scripts/deploy_frontends.sh`).
