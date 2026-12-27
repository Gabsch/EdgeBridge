#!/usr/bin/env bash
# Run both build modes in disposable directories so stale outputs cannot leak across them.
set -euo pipefail
cd "$(dirname "$0")"
: "${DOTNET_ROOT:=$(dirname "$(readlink -f "$(command -v dotnet)")")}"
export DOTNET_ROOT
export IN_PROCESS_WASM="${IN_PROCESS_WASM:-1}"
export WORKERD="${WORKERD:-$PWD/.devtools/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
if [[ ! -x "$WORKERD" ]]; then
  echo 'Set WORKERD to the absolute path of workerd or install it following README.md.' >&2
  exit 1
fi
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
node evidence/check.mjs
cp -R controls/wasm "$temp/wasm"
node "$temp/wasm/build.mjs"
for mode in integrated mono; do
  mkdir "$temp/$mode"
  cp runtime/*.{cs,csproj,js,mjs,sh,targets} runtime/global.json "$temp/$mode/"
  (
    cd "$temp/$mode"
    export MONO_ONLY=0
    if [[ "$mode" == mono ]]; then export MONO_ONLY=1; fi
    echo "Testing $mode"
    bash run.sh
    node verify-modules.mjs
    node negative.mjs
    if [[ "$mode" == integrated ]]; then bash burst.sh; fi
  )
done
echo 'Both builds passed.'
