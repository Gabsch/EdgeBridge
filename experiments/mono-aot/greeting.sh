#!/usr/bin/env bash
# Laboratory variant of the stock template for comparison with the JS benchmark.
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$kit/../.." && pwd)
native="${NATIVE_SDK:?Set NATIVE_SDK to an absolute SDK root with wasm-tools installed}"
if [[ $# != 1 || -z $1 ]]; then echo "Usage: bash $0 NEW_DIRECTORY" >&2; exit 2; fi
mkdir -- "$1"
out=$(cd "$1" && pwd -P)
# Suppress source paths in the scratch SDK package as well as the application.
export DebugType=None DebugSymbols=false
source "$repo/experiments/consumer.sh"
trap 'echo "Failed at $LINENO" >&3; tail -n 8 "$scratch/build.log" >&3' ERR
export DOTNET_ROOT="$native" PATH="$native:$PATH" DOTNET_PROCESSOR_COUNT=4 EMCC_CORES=4 BINARYEN_CORES=4
dotnet new edgebridge -n CornerStore -o hello --edgebridgeVersion "$version"
dotnet restore hello/Worker -p:InProcessWasm=false -p:Configuration=Release -m:1
package="$NUGET_PACKAGES/edgebridge.sdk/$version"
# The SDK vetoes application-specific runtimes. Check the real veto first.
if dotnet build hello/Worker --no-restore -m:1 -c Release -p:WasmBuildNative=true > veto.log 2>&1; then
  echo 'Expected EB005' >&3
  exit 1
fi
grep -q 'error EB005:' veto.log
# Only edit a fresh private NuGet cache created by experiments/consumer.sh.
[[ $NUGET_PACKAGES == "$scratch/fresh packages" ]]
cp "$kit/NativeTasks.targets" "$package/tools/"
sed -i '/<\/Project>/i\  <Import Project="NativeTasks.targets" />' "$package/tools/InProcessWasm.targets"
python3 - "$package/build/EdgeBridge.Sdk.targets" <<'PY'
from pathlib import Path
import sys
targets = Path(sys.argv[1])
text = targets.read_text()
veto = " or '$(WasmBuildNative)' == 'true' or '$(RunAOTCompilation)' == 'true'"
if text.count(veto) != 1:
    raise SystemExit("SDK guard changed")
targets.write_text(text.replace(veto, ''))
PY
publish=(-c Release -m:1 -p:DebugType=None -p:DebugSymbols=false -p:PathMap="$scratch=/_" -p:WasmEmitSymbolMap=false -p:WasmBuildNative=true)
cp -r hello relink
TIMEFORMAT='aot-publish-seconds=%R'
time dotnet publish hello/Worker "${publish[@]}" -p:RunAOTCompilation=true
TIMEFORMAT='relink-publish-seconds=%R'
time dotnet publish relink/Worker "${publish[@]}" -p:RunAOTCompilation=false
for mode in aot relink; do
  project=hello
  [[ $mode == relink ]] && project=relink
  (
    cd "$project/Worker"
    node "$kit/pack.mjs" "hello-$mode" "$(dotnet --version)" >&3
    node "$repo/runtime/verify-modules.mjs" dist/server dist/manifest.json >&3
    "$WORKERD" test identity.capnp
    cp -R dist "$out/$mode"
  )
done
grep -- '-publish-seconds=' "$scratch/build.log" >&3
