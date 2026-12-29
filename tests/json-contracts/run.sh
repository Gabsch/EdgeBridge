#!/usr/bin/env bash
# Build the same test application for Kestrel and the trimmed Worker.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$repo/experiments/consumer.sh"
dotnet new edgebridge -n ContractCheck -o app --edgebridgeVersion "$version"
cp "$kit/WeatherApi.cs" app/App/HelloApi.cs
sed -i 's/HelloApi/WeatherApi/g' app/{Kestrel,Worker}/Program.cs
opts=(-c Release -p:JsonSerializerIsReflectionEnabledByDefault=false)
dotnet build app/Kestrel "${opts[@]}"
dotnet publish app/Worker "${opts[@]}" -p:PublishProfile=Cloudflare -p:EdgeBridgeCompatibilityReport=true
api=bin/Release/net10.0/ContractCheck.Api.dll
bundle=app/Worker/bin/Release/net10.0/publish/edgebridge
cmp "app/Kestrel/$api" "app/Worker/$api"

# Use the freshly built inspector in the disposable SDK checkout.
mkdir -p "$root/tests/json-contracts"
cp "$kit/inspect.mjs" "$root/tests/json-contracts/"
node "$root/tests/json-contracts/inspect.mjs" "app/Kestrel/$api" "$bundle" \
  "$(find app/Worker/obj -name edgebridge-compatibility.json)" >&3 2>&1
node "$kit/verify.mjs" >&3 2>&1
