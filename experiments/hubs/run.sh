#!/usr/bin/env bash
# Explicit network opt-in, local browser and local servers only.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
stage=client
trap 'echo "Hub probe failed during $stage at line $LINENO" >&3' ERR
curl -fsS --proto '=https' --max-time 45 --retry 2 \
  https://registry.npmjs.org/@microsoft/signalr/-/signalr-10.0.11.tgz -o signalr.tgz
echo 'ae9efcfc7dccfc81b2f69edd4a0f879a8f0c51c0154c469561c4a5c201310b4c  signalr.tgz' | sha256sum --strict -c
tar -xzf signalr.tgz package/dist/browser/signalr.min.js package/package.json
echo '97e9b97e642a72e5a470917147a2bf79f86cad829a5c6786adb10614d248bb95  package/dist/browser/signalr.min.js' | sha256sum --strict -c

stage=build
dotnet new edgebridge -n HubCheck -o app --edgebridgeVersion "$version"
rm app/App/HelloApi.cs
cp "$kit/Hubs.cs" app/App/
cp "$kit/Kestrel.cs" app/Kestrel/Program.cs
sed -i '/<ItemGroup>/a\    <TrimmerRootAssembly Include="HubCheck.Api" />' app/Worker/Worker.csproj
dotnet build app/Kestrel -c Release
for variant in Stock Worker; do
  stage="$variant build"
  cp "$kit/$variant.cs" app/Worker/Program.cs
  if [[ "$variant" == Worker ]]; then cp "$kit/ConnectionOwner.cs" app/Worker/; fi
  dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
  cmp app/{Kestrel,Worker}/bin/Release/net10.0/HubCheck.Api.dll
  stage="$variant browser"
  node "$kit/verify.cjs" "$variant" >&3 2>&1
done
