#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: release_all.sh REGION PROJECT_ID [REPOSITORY_ID] [IMAGE_NAME] [IMAGE_TAG]" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
TERRAFORM_DIR="$ROOT_DIR/terraform"

"$TERRAFORM_DIR/scripts/deploy_frontends.sh"
"$TERRAFORM_DIR/scripts/deploy_backend.sh" "$@"