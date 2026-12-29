#!/usr/bin/env bash
# Separate SDK roots keep the ordinary checkout free of native workloads.
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$kit/../.." && pwd)
cd "$repo"
if [[ $# != 1 || ! $1 =~ ^(stock|relink|aot)$ ]]; then
  echo "Usage: bash $0 stock|relink|aot" >&2
  exit 2
fi
mode=$1
export WORKERD="${WORKERD:-$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export DOTNET_PROCESSOR_COUNT=4 EMCC_CORES=4 BINARYEN_CORES=4 DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER=1
native=false
aot=false
if [[ $mode != stock ]]; then
  native=true
  export DOTNET_ROOT="${NATIVE_SDK:?Set NATIVE_SDK to an absolute SDK root with wasm-tools installed}"
  export PATH="$DOTNET_ROOT:$PATH"
fi
if [[ $mode == aot ]]; then aot=true; fi
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# Include only committed source. Map randomized build paths out of generated code.
git archive HEAD global.json runtime/main.js runtime/InProcessWasm.targets samples/{Worker,Kestrel,SharedApi} \
  src/{EdgeBridge.AspNetCore,EdgeBridge.Runtime.Mono} | tar -xf - -C "$scratch"
cd "$scratch"
sdk=$(dotnet --version)
[[ $sdk == 10.0.405 ]]
git -C "$repo" rev-parse HEAD
node --version
"$WORKERD" --version
if [[ $native == true ]]; then
  cp "$kit/NativeTasks.targets" runtime/
  sed -i '/<\/Project>/i\  <Import Project="NativeTasks.targets" />' runtime/InProcessWasm.targets
fi
build=(-m:1 -c Release -p:UseSharedCompilation=false -p:DebugType=None -p:DebugSymbols=false -p:PathMap="$scratch=/_")
flags=(-p:WasmBuildNative="$native" -p:RunAOTCompilation="$aot")
dotnet restore samples/Worker -p:InProcessWasm=false -p:Configuration=Release -m:1 "${flags[@]}"
time dotnet publish samples/Worker "${build[@]}" "${flags[@]}" -p:InProcessWasm=true --no-restore -p:WasmEmitSymbolMap=false
dotnet build samples/Kestrel "${build[@]}"
cd samples/Worker
node "$kit/pack.mjs" "$mode" "$sdk"
node "$repo/runtime/verify-modules.mjs" dist/server dist/manifest.json
"$WORKERD" test identity.capnp
cp "$repo/tests/compatibility/"{corpus.json,*.mjs} .
node setup.mjs
node compare.mjs
node cancel.mjs
node "$repo/tests/request-isolation/run.mjs"
