#!/usr/bin/env bash
# Runs as check.sh inside the disposable lab build, immediately after publish.
set -euo pipefail
root="${EDGEBRIDGE_ROOT:?}"
mode=integrated
if [[ "${MONO_ONLY:-0}" == 1 ]]; then mode=mono; fi
export PUBLISHED_FRAMEWORK="$PWD/bin/Release/net10.0/publish/wwwroot/_framework"
node "$root/src/EdgeBridge.Sdk/pack.mjs" "$PUBLISHED_FRAMEWORK" "$(dotnet --version)" "$mode" sdk-check
node verify-modules.mjs sdk-check/server sdk-check/manifest.json
if [[ "$mode" == integrated ]]; then node --test "$root"/tests/sdk/*.test.mjs; fi
node "$root/tests/loader-modes/run.mjs" sdk-check "$mode"
if [[ "$mode" == mono ]]; then node "$root/experiments/loader-retry/check.mjs" sdk-check; fi
# Build and test the original seven modules for comparison using the same inputs.
bash "$root/runtime/check.sh"
