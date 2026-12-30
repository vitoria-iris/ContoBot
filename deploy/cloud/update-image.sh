#!/usr/bin/env bash
# Points ContoBot's cloud at a promoted image and waits until it answers with that version
# (docs/adr/doug-0242-stable-and-continuous.md). Run by .github/workflows/publish-image.yml after the owner approves.
#
#   deploy/cloud/update-image.sh <commit>
#
# GUARA_API_KEY (secret), GUARA_PROJECT_ID, GUARA_SERVICE_ID, CLOUD_URL (https://…, no trailing slash).
# The host pulls a tag only once, so the image is always `sha-<commit>`, never `latest`. It keeps the running version
# until the new one is healthy. Nothing here touches the database: the new version migrates it as it starts.
set -euo pipefail
commit=${1:?commit}
: "${GUARA_API_KEY:?}" "${GUARA_PROJECT_ID:?}" "${GUARA_SERVICE_ID:?}" "${CLOUD_URL:?}"
image="${APP_IMAGE:-ghcr.io/vitoria-iris/contobot}:sha-$commit"
service="${GUARA_API:-https://api.guaracloud.com/api/v1}/projects/$GUARA_PROJECT_ID/services/$GUARA_SERVICE_ID"
every=${POLL_SECONDS:-10}
tries=${POLL_TRIES:-120}
case $commit in *[!0-9a-f]* | '') echo "::error::Not a commit: $commit"; exit 1 ;; esac
[ "${#commit}" = 40 ] || { echo "::error::The whole commit is needed, 40 characters."; exit 1; }

# The key goes in through a file descriptor, never in the arguments, which other processes can read.
guara() { curl -sS --fail-with-body --max-time 60 -H @<(printf 'X-API-Key: %s\n' "$GUARA_API_KEY") -H "Content-Type: application/json" "$@"; }
newest() { guara "$service/deployments?limit=1" | jq -r '.data[0].id // empty'; }
running() { curl -sS --fail --max-time 20 "$CLOUD_URL/api/health" 2>/dev/null | jq -r '.version // empty' 2>/dev/null || true; }
# "2026.12.28-8e9853f": the version ends in the start of its commit.
answers() { local short="${1##*-}"; [ "${#short}" -ge 7 ] && [[ $commit == "$short"* ]]; }

before=$(running)
echo "The cloud runs ${before:-an unknown version}."
if answers "$before"; then echo "::notice::The cloud already runs $before."; exit 0; fi

last=$(newest)
guara -X PATCH "$service/image" -d "$(jq -nc --arg image "$image" '{image_reference: $image}')" >/dev/null
echo "Asked for $image."

deployment=
for ((i = 0; i < tries; i++)); do
  # A read that fails is tried again: the deployment goes on without us.
  if [ -z "$deployment" ]; then
    now=$(newest || true)
    if [ -n "$now" ] && [ "$now" != "$last" ]; then deployment=$now; fi
  fi
  if [ -n "$deployment" ]; then
    status=$(guara "$service/deployments/$deployment" | jq -r '.data.status // empty' || true)
    echo "${status:-no answer}"
    case $status in
      healthy) break ;;
      failed | rolled_back | superseded)
        echo "::error::The deployment ended as $status. The cloud stays on ${before:-the version it had}."
        exit 1 ;;
    esac
  fi
  sleep "$every"
done
[ "${status:-}" = healthy ] || { echo "::error::The deployment didn't finish in time. Look at it on the host."; exit 1; }

for ((i = 0; i < 12; i++)); do
  after=$(running)
  if answers "$after"; then echo "::notice::The cloud runs $after."; exit 0; fi
  sleep "$every"
done
echo "::error::The deployment is healthy, but $CLOUD_URL answers with ${after:-nothing}."
exit 1
