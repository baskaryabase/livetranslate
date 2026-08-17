#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SERVER_DIR="$ROOT_DIR/server"
DEFAULT_TAG="$(date +%Y%m%d-%H%M%S)"

usage() {
  cat <<'EOF'
Usage: package_backend.sh REGION PROJECT_ID [REPOSITORY_ID] [IMAGE_NAME] [IMAGE_TAG]

Builds and pushes the backend container image with Cloud Build.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ $# -lt 2 ]]; then
  usage >&2
  exit 1
fi

if ! command -v gcloud >/dev/null 2>&1; then
  echo "gcloud is required to build and push the container image." >&2
  exit 1
fi

REGION="$1"
PROJECT_ID="$2"
REPOSITORY_ID="${3:-livetranslate}"
IMAGE_NAME="${4:-livetranslate-server}"
IMAGE_TAG="${5:-$DEFAULT_TAG}"
IMAGE_URL="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPOSITORY_ID}/${IMAGE_NAME}:${IMAGE_TAG}"

echo "Building image: $IMAGE_URL"
gcloud builds submit "$SERVER_DIR" --tag "$IMAGE_URL" --project "$PROJECT_ID"
echo "Image pushed: $IMAGE_URL"