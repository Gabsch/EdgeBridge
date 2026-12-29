#!/usr/bin/env bash
# Create a fresh SDK Orders consumer without publishing any packages or Workers.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
mkdir -p "${1:?pass an empty output directory}"
out="$(cd "$1" && pwd)"
test -z "$(ls -A "$out")"
source "$repo/experiments/consumer.sh"
mkdir -p sdk samples
cp -R "$root/sdk/orders" sdk/
cp -R "$root/samples/SharedApi" "$root/samples/Kestrel" samples/
sed -i "s/0.4.0-alpha.1/$version/" sdk/orders/Orders.csproj
dotnet build samples/Kestrel -c Release
dotnet publish sdk/orders -c Release -p:PublishProfile=Cloudflare
cmp samples/Kestrel/bin/Release/net10.0/SharedApi.dll sdk/orders/bin/Release/net10.0/SharedApi.dll
publish=sdk/orders/bin/Release/net10.0/publish
node "$repo/tests/sdk/smoke.mjs" "$publish/edgebridge" orders >&3 2>&1
cp -R "$publish/edgebridge" "$publish/edgebridge-notices" "$out/"
