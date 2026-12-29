#!/usr/bin/env bash
# Synthetic loopback only. Generate the credentials after both builds.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
dotnet new edgebridge -n DocumentCheck -o app --edgebridgeVersion "$version"
cp "$kit/Documents.cs" "$kit/../bound-auth/Probe.cs" app/App/
cp "$kit/Kestrel.cs" app/Kestrel/Program.cs
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
if [[ "${CHECK_REPORT:-0}" == 1 ]]; then
  sed -i '/<TargetFramework>/a\    <EdgeBridgeCompatibilityReport>true</EdgeBridgeCompatibilityReport>' app/Worker/Worker.csproj
fi
cp "$kit/Worker.cs" app/Worker/Program.cs
args=()
if [[ "${DOCUMENT_PRESSURE:-0}" == 1 ]]; then
  cp "$kit/Pressure.cs" app/Worker/
  sed -i 's/Documents.Map/Pressure.Map/' app/Worker/Program.cs
  args+=(--pressure)
fi
dotnet build app/Kestrel -c Release
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cmp app/Kestrel/bin/Release/net10.0/DocumentCheck.Api.dll app/Worker/bin/Release/net10.0/DocumentCheck.Api.dll
mkdir authority
cp "$kit"/../authority/{Authority.cs,Authority.csproj} authority/
dotnet build authority -c Release
driver=verify.mjs
if [[ "${DOCUMENT_TRANSPORT_COMPARE:-0}" == 1 ]]; then driver=compare.mjs; fi
node "$kit/$driver" "${args[@]}" >&3 2>&1
if [[ "${CHECK_REPORT:-0}" == 1 ]]; then
  node "$repo/tests/compatibility-report/bundle.mjs" \
    app/Worker/bin/Release/net10.0/publish/edgebridge "$scratch/build.log" \
    "$(find app/Worker/obj -name edgebridge-compatibility.json)" >&3 2>&1
fi
