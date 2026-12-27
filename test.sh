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
root="$PWD"
suite="${1:-baseline}"
[[ "$suite" == baseline || "$suite" == --foundation ]] || { echo 'Usage: bash test.sh [--foundation]' >&2; exit 2; }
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
    if [[ "$suite" == --foundation ]]; then
      export PUBLISHED_FRAMEWORK="$PWD/bin/Release/net10.0/publish/wwwroot/_framework"
      node "$root/src/EdgeBridge.Sdk/validate.mjs" "$PUBLISHED_FRAMEWORK" "$(dotnet --version)"
      if [[ "$mode" == integrated ]]; then
        node --test "$root"/tests/sdk/*.test.mjs
        node "$root/deploy/cloudflare/preflight.mjs" "$PWD"
        node "$root/deploy/cloudflare/verify.mjs" "$root/deploy/cloudflare/dist/pair.json"
        ISOLATION_DIRECT_CONTROL=1 ISOLATION_MANAGED=1 bash "$root/tests/isolation/run.sh" "$PWD"
      fi
    fi
  )
done
echo 'Both builds passed.'
