#!/usr/bin/env bash
# Build the sample and run both real servers in a clean, disposable directory.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
: "${DOTNET_ROOT:=$(dirname "$(readlink -f "$(command -v dotnet)")")}"
export DOTNET_ROOT
export PATH="$DOTNET_ROOT:$PATH"
export WORKERD="${WORKERD:-$root/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export MONO_ONLY=0
if [[ ! -x "$WORKERD" ]]; then
    echo 'Set WORKERD to the absolute path of the workerd executable.' >&2
    exit 1
fi

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/runtime"
cp runtime/global.json "$scratch/"
cp runtime/{main.js,InProcessWasm.targets} "$scratch/runtime/"
for project in samples/{SharedApi,Kestrel,Worker} src/EdgeBridge.AspNetCore; do
    mkdir -p "$scratch/$project"
    cp "$project"/*.{cs,csproj} "$scratch/$project/"
done

mkdir -p "$scratch/src/EdgeBridge.Runtime.Mono"
cp src/EdgeBridge.Runtime.Mono/RequestScheduler.cs "$scratch/src/EdgeBridge.Runtime.Mono/"
cd "$scratch"
dotnet --version
node --version
"$WORKERD" --version
dotnet build samples/Kestrel/Kestrel.csproj -c Release -p:UseSharedCompilation=false -m:1
cd samples/Worker
opts=(-c Release --no-restore -p:UseSharedCompilation=false -m:1)
if [[ "${IN_PROCESS_WASM:-1}" == 0 ]]; then opts+=(-p:InProcessWasm=false); fi
dotnet restore Worker.csproj -p:Configuration=Release -m:1
dotnet publish Worker.csproj "${opts[@]}"
node "$root/src/EdgeBridge.Sdk/validate.mjs" bin/Release/net10.0/publish/wwwroot/_framework "$(dotnet --version)"

# Reuse the pinned lab packer unchanged, then register only our test modules.
cp "$root/runtime/"{pack.mjs,page.mjs} "$root/samples/Worker/worker.mjs" .
cp "$root/tests/compatibility/"{corpus.json,*.mjs} .
node pack.mjs
node "$root/runtime/verify-modules.mjs"
cp "$root/src/EdgeBridge.Runtime.Mono/"*.mjs "$root/src/EdgeBridge.Cloudflare/"*.mjs dist/server/
node setup.mjs
node compare.mjs
node "$root/tests/request-isolation/run.mjs"
node "$root/tests/disconnect/run.mjs"
