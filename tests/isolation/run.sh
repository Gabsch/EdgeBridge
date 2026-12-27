#!/usr/bin/env bash
# Runs entirely against local service bindings, with no network listener.
set -euo pipefail
: "${1:?Usage: bash tests/isolation/run.sh /absolute/path/to/integrated-runtime}"
: "${WORKERD:?Set WORKERD to the absolute path of your workerd executable}"
[[ "$WORKERD" = /* && -x "$WORKERD" ]] || { echo "Invalid WORKERD" >&2; exit 2; }
source_dir="$(cd "$1" && pwd)"
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
run_suite() {
  local build="$1" kind="$2"
  local dest="$tmp/$kind"
  mkdir "$dest"
  node prepare.mjs "$build" "$dest" "$kind"
  for mode in default compat; do
    echo "Isolation ($kind, $mode)"
    timeout --kill-after=2s 25s "$WORKERD" test "$dest/$mode.capnp"
  done
}
if [[ "${ISOLATION_DIRECT_CONTROL:-0}" == 1 && "${ISOLATION_MANAGED:-1}" != 1 ]]; then
  echo 'The direct control needs the instrumented build' >&2
  exit 2
fi
run_suite "$source_dir" baseline
if [[ "${ISOLATION_MANAGED:-1}" == 1 ]]; then
  : "${DOTNET_ROOT:?Set DOTNET_ROOT for the instrumented managed test or use ISOLATION_MANAGED=0 for baseline only}"
  export PATH="$DOTNET_ROOT:$PATH"
  export MONO_ONLY=0
  validator="$PWD/../../src/EdgeBridge.Sdk/validate.mjs"
  mkdir "$tmp/app"
  node managed.mjs "$source_dir" "$tmp/app"
  (
    cd "$tmp/app"
    opts=(-c Release -r browser-wasm --no-restore -p:UseSharedCompilation=false)
    if [[ "${IN_PROCESS_WASM:-0}" == 1 ]]; then opts+=(-p:InProcessWasm=true); fi
    dotnet restore MonoLab.csproj -r browser-wasm -p:Configuration=Release
    dotnet publish MonoLab.csproj "${opts[@]}"
    node "$validator" bin/Release/net10.0/publish/wwwroot/_framework "$(dotnet --version)"
    node pack.mjs
  )
  run_suite "$tmp/app" managed
  if [[ "${ISOLATION_DIRECT_CONTROL:-0}" == 1 ]]; then
    mkdir "$tmp/direct"
    node prepare.mjs "$tmp/app" "$tmp/direct" direct
    for mode in default compat; do
      log="$tmp/$mode.log"
      rc=0
      timeout --kill-after=2s 25s "$WORKERD" test "$tmp/direct/$mode.capnp" >"$log" 2>&1 || rc=$?
      if [[ "$rc" != 1 ]] || ! grep -Fq 'Resumption SuccessB in pump SuccessA, direct' "$log" ||
          ! grep -Fq 'Host body read failed for SuccessB on direct path: Cannot perform I/O on behalf of a different request' "$log" ||
          ! grep -Fq 'SuccessB HTTP 500' "$log" || ! grep -Fq '[ FAIL ] runner' "$log"; then
        cat "$log" >&2
        echo "Unexpected direct-control outcome ($mode, exit $rc)" >&2
        exit 1
      fi
      echo "Direct control ($mode) reproduced the expected rejection"
      grep -E '^Resumption |^Host body read failed' "$log"
    done
  fi
fi
