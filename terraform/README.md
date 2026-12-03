# LiveTranslate Terraform

This stack provisions the GCP infrastructure for the live translation backend on Cloud Run. DNS records can either be managed by Terraform in Cloud DNS or handled manually outside Terraform.

For a one-page component list and flow diagram, see [COMPONENTS.md](COMPONENTS.md).

## What it creates

- One Artifact Registry Docker repository for backend images
- One Cloud Run service for the Node backend
- One service account for the backend with access to Secret Manager, Logging, and Monitoring
- Two Cloud Storage buckets for the admin and receiver frontends
- One global HTTPS load balancer with Cloud CDN for the static frontends
- One global HTTPS load balancer for the Cloud Run backend API
- DNS records for:
  - `receiver.media.vishwavani.org` -> frontend load balancer IP
  - `admin.media.vishwavani.org` -> frontend load balancer IP
  - `api.media.vishwavani.org` -> backend load balancer IP

## Inputs you need before apply

1. Optional: a Cloud DNS managed zone that already serves `media.vishwavani.org` if you want Terraform to manage DNS records
2. A container image for the backend in Artifact Registry
3. Two Secret Manager secrets:
   - one holding `GEMINI_API_KEY`
   - one holding `ADMIN_TOKEN`
4. Permission to create two Cloud Storage buckets and one global HTTPS load balancer for the frontends

If your DNS is already managed manually, set `manage_dns_records = false` and create the DNS records yourself from the Terraform outputs.

## Backend image build

Build and push the backend container image from your local Docker daemon. A helper script is included:

```bash
terraform/scripts/package_backend.sh asia-south1 your-gcp-project-id
```

You can also pass repository, image name, and tag explicitly:

```bash
terraform/scripts/package_backend.sh asia-south1 your-gcp-project-id livetranslate livetranslate-server 2026-08-14
```

The script configures Docker auth for Artifact Registry, builds the image locally, and pushes it. It prints the full Artifact Registry image URL. Set that value as `container_image` in your tfvars.

The backend image is built from `server/Dockerfile` and runs `node src/server.js` on port 8080.

## Cloud Run behavior

Terraform configures Cloud Run to:

- inject `GEMINI_API_KEY` and `ADMIN_TOKEN` from Secret Manager
- set `PORT`, `TARGET_LANGUAGES`, and `ECHO_TARGET_LANGUAGE` as runtime env vars
- keep the service warm with `min instances = 1`
- keep launch behavior single-instance with `max instances = 1`
- expose revision-based rollout and rollback through Cloud Run

## Apply

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```

## Suggested release flow

```bash
terraform/scripts/package_backend.sh asia-south1 your-gcp-project-id
cd terraform
terraform plan -var-file=terraform.tfvars
terraform apply -var-file=terraform.tfvars
cd ..
terraform/scripts/deploy_frontends.sh
```

## Local deployment commands

Build and deploy both static frontends to Cloud Storage:

```bash
terraform/scripts/deploy_frontends.sh
```

Build, push, and deploy a backend image revision to Cloud Run through Terraform:

```bash
terraform/scripts/deploy_backend.sh asia-south1 your-gcp-project-id
```

Run the full local release flow:

```bash
terraform/scripts/release_all.sh asia-south1 your-gcp-project-id
```

## Frontend hosting setup

1. Apply Terraform once to create the frontend buckets, CDN, load balancer, and optionally DNS records.
2. If `manage_dns_records = false`, manually point `admin.media.vishwavani.org` and `receiver.media.vishwavani.org` at the frontend load balancer IP from `terraform output -raw frontend_load_balancer_ip`.
3. Wait for the managed certificate on the frontend HTTPS load balancer to become active.
4. Run `terraform/scripts/deploy_frontends.sh` to upload the built admin and receiver apps.
5. Re-run the script after every frontend change.

The deploy script syncs the Vite `dist/` folders to the two buckets and applies long-lived cache headers to hashed assets plus short-lived cache headers to `index.html`.

## API custom domain setup

1. Leave `enable_api_load_balancer = true` in `terraform.tfvars`.
2. Apply Terraform to create the backend HTTPS load balancer and, if enabled, the Cloud DNS A record for `api.media.vishwavani.org`.
3. Verify with:

```bash
curl -I https://api.media.vishwavani.org/healthz
```

Then verify:

```bash
curl -I "$(terraform output -raw api_url)/healthz"
```

And verify the frontend IP when needed:

```bash
terraform output -raw frontend_load_balancer_ip
```

## Notes

- Default Cloud Run sizing is `2 vCPU`, `2Gi` memory, `min instances = 1`, `max instances = 1`, and `concurrency = 500` for the current single-instance design.
- The admin and receiver frontends are served from separate Cloud Storage buckets behind one shared HTTPS load balancer and CDN.
- The current backend is still stateful in-process, so do not raise `cloud_run_max_instances` above `1` until shared state and multi-instance fan-out are implemented.
- The deployment flow in this repo is local and operator-driven; no hosted CI system is required.