#!/usr/bin/env bash
# Requires the .NET 10 SDK, Node.js, and a workerd binary. No HTTP listener.
set -euo pipefail
cd "$(dirname "$0")"
worker="${WORKERD:-workerd}"
"$worker" --version
dotnet --version
node --version
opts=(-p:Configuration=Release -p:RuntimeIdentifier=browser-wasm -p:DisableBuildCompression=true -m:1)
if [[ "${IN_PROCESS_WASM:-0}" == 1 ]]; then
    opts+=(-p:InProcessWasm=true -p:UseSharedCompilation=false)
fi
dotnet restore AspNetProbe.csproj -r browser-wasm -p:Configuration=Release -m:1
dotnet publish AspNetProbe.csproj --no-restore "${opts[@]}"
dotnet run --project Bundler -c Release -p:UseSharedCompilation=false -- "$PWD"
node prepare.mjs
"$worker" test test.capnp
