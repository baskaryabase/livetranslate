#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: deploy_backend.sh REGION PROJECT_ID [REPOSITORY_ID] [IMAGE_NAME] [IMAGE_TAG]" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
TERRAFORM_DIR="$ROOT_DIR/terraform"

"$TERRAFORM_DIR/scripts/package_backend.sh" "$@"

REGION="$1"
PROJECT_ID="$2"
REPOSITORY_ID="${3:-livetranslate}"
IMAGE_NAME="${4:-livetranslate-server}"
IMAGE_TAG="${5:-$(date +%Y%m%d-%H%M%S)}"
IMAGE_URL="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPOSITORY_ID}/${IMAGE_NAME}:${IMAGE_TAG}"

pushd "$TERRAFORM_DIR" >/dev/null
terraform apply -var-file=terraform.tfvars -var="container_image=$IMAGE_URL"
popd >/dev/null