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
dotnet restore MonoProbe.csproj -r browser-wasm -p:Configuration=Release -m:1
dotnet publish MonoProbe.csproj --no-restore "${opts[@]}"
# The stock SDK emits publish/wwwroot, while Workers' default hook expects AppBundle.
dotnet msbuild MonoProbe.csproj -t:WorkersPublishBundle "${opts[@]}" \
    "-p:WorkersPublishDirectory=$PWD/bin/Release/net10.0/publish/wwwroot" \
    "-p:WorkersAssemblyPath=$PWD/bin/Release/net10.0/MonoProbe.dll"
node prepare.mjs
"$worker" test test.capnp
