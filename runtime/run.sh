#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${DOTNET_ROOT:?Set DOTNET_ROOT to your SDK directory}"
export PATH="$DOTNET_ROOT:$PATH"
opts=(-c Release -r browser-wasm --no-restore -p:UseSharedCompilation=false)
if [[ "${IN_PROCESS_WASM:-0}" == 1 ]]; then opts+=(-p:InProcessWasm=true); fi
if [[ "${MONO_ONLY:-0}" == 1 ]]; then opts+=(-p:MonoOnly=true); fi
dotnet --version
node -v
"${WORKERD:-workerd}" --version
dotnet restore MonoLab.csproj -r browser-wasm -p:Configuration=Release
dotnet publish MonoLab.csproj "${opts[@]}"
bash check.sh
