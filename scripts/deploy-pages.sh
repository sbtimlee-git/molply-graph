#!/usr/bin/env bash
# Build the pure TypeScript instant app and publish to GitHub Pages (gh-pages branch).
# Usage:
#   ./scripts/deploy-pages.sh        # deploys to /dev/ (default, safe staging)
#   ./scripts/deploy-pages.sh dev    # deploys to /dev/ without touching production root
#   ./scripts/deploy-pages.sh prod   # deploys to production root while preserving /dev/
set -euo pipefail

TARGET="${1:-dev}"
if [[ "$TARGET" != "dev" && "$TARGET" != "prod" ]]; then
  echo "Usage: $0 [dev|prod]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FRONTEND_DIR="$SCRIPT_DIR/../frontend"
cd "$FRONTEND_DIR"

REPO_URL=$(git -C .. remote get-url origin)
REPO_NAME=$(basename -s .git "$REPO_URL")

if [[ "$TARGET" == "dev" ]]; then
  VITE_ENGINE=ts VITE_EDITION=dev VITE_BASE="/${REPO_NAME}/dev/" npm run build
else
  VITE_ENGINE=ts VITE_EDITION=stable VITE_BASE="/${REPO_NAME}/" npm run build
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

if git ls-remote --exit-code --heads "$REPO_URL" gh-pages >/dev/null 2>&1; then
  git clone --quiet --depth 1 --branch gh-pages "$REPO_URL" "$TMP"
else
  mkdir -p "$TMP"
  git -C "$TMP" init -q -b gh-pages
fi

if [[ "$TARGET" == "dev" ]]; then
  rm -rf "$TMP/dev"
  mkdir -p "$TMP/dev"
  cp -r dist/. "$TMP/dev/"
  touch "$TMP/.nojekyll"
  COMMIT_MSG="Deploy dev ($(date -u +%Y-%m-%dT%H:%MZ))"
else
  # Preserve existing dev/ folder while replacing production root files
  DEV_BACKUP=""
  if [[ -d "$TMP/dev" ]]; then
    DEV_BACKUP=$(mktemp -d)
    cp -r "$TMP/dev/." "$DEV_BACKUP/"
  fi
  find "$TMP" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
  cp -r dist/. "$TMP/"
  if [[ -n "$DEV_BACKUP" ]]; then
    mkdir -p "$TMP/dev"
    cp -r "$DEV_BACKUP/." "$TMP/dev/"
    rm -rf "$DEV_BACKUP"
  fi
  touch "$TMP/.nojekyll"
  COMMIT_MSG="Deploy prod ($(date -u +%Y-%m-%dT%H:%MZ))"
fi

cd "$TMP"
git add -A
if git diff --cached --quiet; then
  echo "No changes to deploy for target: $TARGET"
  exit 0
fi
git -c user.name="${GIT_AUTHOR_NAME:-deploy}" -c user.email="${GIT_AUTHOR_EMAIL:-deploy@localhost}" \
  commit -qm "$COMMIT_MSG"
git push -q "$REPO_URL" gh-pages

if [[ "$TARGET" == "dev" ]]; then
  echo "Deployed to gh-pages (/dev/) — production root untouched"
else
  echo "Deployed to gh-pages (production root) — /dev/ preserved"
fi
