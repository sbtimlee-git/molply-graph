#!/usr/bin/env bash
# Build the serverless (Pyodide) version and publish it to the gh-pages branch.
# Usage: ./scripts/deploy-pages.sh   (from the repo root)
set -euo pipefail
cd "$(dirname "$0")/../frontend"

REPO_URL=$(git -C .. remote get-url origin)
REPO_NAME=$(basename -s .git "$REPO_URL")

VITE_ENGINE=ts VITE_BASE="/${REPO_NAME}/" npm run build
touch dist/.nojekyll

TMP=$(mktemp -d)
cp -r dist/. "$TMP"
cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-deploy}" -c user.email="${GIT_AUTHOR_EMAIL:-deploy@localhost}" \
  commit -qm "Deploy $(date -u +%Y-%m-%dT%H:%MZ)"
git push -fq "$REPO_URL" gh-pages
rm -rf "$TMP"
echo "Deployed to gh-pages"
