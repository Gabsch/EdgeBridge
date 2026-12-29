#!/usr/bin/env bash
# Build the original seven modules outside the checkout and preserve their
# local baseline. The optional Orders rehearsal uses a separate SDK build.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
export WORKERD="${WORKERD:-$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
unset MONO_ONLY
if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && $2 != --orders ) ]]; then
  echo 'Usage: bash deploy/cloudflare/rehearse.sh NEW_DIRECTORY [--orders]' >&2
  exit 1
fi
mkdir -- "$1"
out="$(cd "$1" && pwd)"
mkdir "$out/runtime" "$out/reference"
cp "$repo"/runtime/*.{cs,csproj,targets,js,mjs,sh} "$repo/runtime/global.json" "$out/runtime/"
cp "$kit"/*.mjs "$kit/wrangler.json" "$out/reference/"
cd "$out"
bash runtime/run.sh
node --test reference/*.test.mjs
wrangler=()
if [[ -n "${WRANGLER:-}" ]]; then wrangler+=(--wrangler); fi
node reference/preflight.mjs runtime "${wrangler[@]}"
node reference/verify.mjs reference/dist/pair.json > verified-local.json
orders=()
if [[ "${2:-}" == --orders ]]; then
  bash "$kit/orders.sh" "$out/consumer"
  orders+=("$out/consumer/edgebridge")
fi
node reference/stage.mjs "$out/private" "${orders[@]}"
