#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
ADMIN_DIR="$ROOT_DIR/admin-app"
RECEIVER_DIR="$ROOT_DIR/receiver-app"
TERRAFORM_DIR="$ROOT_DIR/terraform"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "$1 is required." >&2
    exit 1
  fi
}

require_cmd npm
require_cmd gsutil
require_cmd terraform

pushd "$TERRAFORM_DIR" >/dev/null
ADMIN_BUCKET="$(terraform output -raw admin_frontend_bucket_name)"
RECEIVER_BUCKET="$(terraform output -raw receiver_frontend_bucket_name)"
API_URL="$(terraform output -raw api_url)"
popd >/dev/null

# The apps fall back to window.location.hostname, which is the static bucket host
# once deployed. Pin them to the API hostname at build time.
LB_API_HOST="${API_URL#*://}"

export VITE_API_HOST="$LB_API_HOST"
echo "Building frontends against API host: $VITE_API_HOST (load balancer host: $LB_API_HOST)"

pushd "$ADMIN_DIR" >/dev/null
npm install
npm run build
popd >/dev/null

pushd "$RECEIVER_DIR" >/dev/null
npm install
npm run build
popd >/dev/null

gsutil -m rsync -r -d "$ADMIN_DIR/dist" "gs://$ADMIN_BUCKET"
gsutil -m rsync -r -d "$RECEIVER_DIR/dist" "gs://$RECEIVER_BUCKET"

gsutil -m setmeta -h "Cache-Control:public,max-age=31536000,immutable" "gs://$ADMIN_BUCKET/assets/**" || true
gsutil -m setmeta -h "Cache-Control:public,max-age=0,must-revalidate" "gs://$ADMIN_BUCKET/index.html" || true
gsutil -m setmeta -h "Cache-Control:public,max-age=31536000,immutable" "gs://$RECEIVER_BUCKET/assets/**" || true
gsutil -m setmeta -h "Cache-Control:public,max-age=0,must-revalidate" "gs://$RECEIVER_BUCKET/index.html" || true