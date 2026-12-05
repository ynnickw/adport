#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
suffix=$(openssl rand -hex 6)
name="adport-container-ci-$suffix"
image="adport-cloud-ci:$suffix"
cleanup() {
  docker stop "$name" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Public fixture inputs only. This verifies the standalone image, not a real provider.
docker build --file apps/cloud/Dockerfile --target runtime --tag "$image" \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:58321 \
  --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=fixture-public-publishable-key-000000000 .

source_url="https://github.com/ynnickw/adport/tree/$(git rev-parse HEAD)"
docker run --detach --rm --name "$name" -p 127.0.0.1::3000 \
  -e ADPORT_CLOUD_BASE_URL=https://self-managed.example.test \
  -e ADPORT_SOURCE_URL="$source_url" \
  -e NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:58321 \
  -e NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=fixture-public-publishable-key-000000000 \
  -e SUPABASE_SECRET_KEY=fixture-private-local-key-000000000 \
  -e SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:58322/postgres \
  -e ADPORT_CLOUD_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -e ADPORT_API_KEY_PEPPER="$(openssl rand -hex 32)" \
  -e ADPORT_MCP_OAUTH_SIGNING_KEY="$(openssl rand -base64 32)" "$image" >/dev/null
port=$(docker port "$name" 3000/tcp | sed 's/.*://')
base="http://127.0.0.1:$port"
for i in $(seq 1 30); do
  if curl --silent --connect-timeout 2 --max-time 3 -o /dev/null "$base/source"; then break; fi
  sleep 1
done
test "$(docker inspect -f '{{.Config.User}}' "$name")" = node
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/source")" = 307
curl -s -D - -o /dev/null "$base/source" | tr -d '\r' | grep -iFx "location: $source_url"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/v1/accounts")" = 401
curl -s -D - -o /dev/null "$base/api/v1/accounts" | tr -d '\r' | grep -iFx 'Link: </source>; rel="source"'
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/billing/reconcile")" = 404
echo "Container smoke passed: non-root runtime, corresponding source, anonymous API rejection and no hosted billing."
