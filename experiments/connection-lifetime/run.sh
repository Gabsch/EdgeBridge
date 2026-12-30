#!/usr/bin/env bash
# Explicit network opt-in, local browser and local servers only.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
stage=client
trap 'echo "Connection lifetime probe failed during $stage at line $LINENO" >&3' ERR
if [[ -n "${SIGNALR_ARCHIVE:-}" ]]; then
  cp "$SIGNALR_ARCHIVE" signalr.tgz
else
  curl -fsS --proto '=https' --max-time 45 --retry 2 \
  https://registry.npmjs.org/@microsoft/signalr/-/signalr-10.0.11.tgz -o signalr.tgz
fi
echo 'ae9efcfc7dccfc81b2f69edd4a0f879a8f0c51c0154c469561c4a5c201310b4c  signalr.tgz' | sha256sum --strict -c
tar -xzf signalr.tgz package/dist/browser/signalr.min.js package/package.json
echo '97e9b97e642a72e5a470917147a2bf79f86cad829a5c6786adb10614d248bb95  package/dist/browser/signalr.min.js' | sha256sum --strict -c

stage=build
dotnet new edgebridge -n HubCheck -o app --edgebridgeVersion "$version"
rm app/App/HelloApi.cs
cp "$kit/Hubs.cs" app/App/
if [[ "${HUB_EXPIRY:-0}" == 1 ]]; then
  cp "$kit/Expiry.cs" app/App/
  sed -i '/<PropertyGroup>/a\    <MetricsSupport>true</MetricsSupport>' app/Worker/Worker.csproj
  sed -i '/<PropertyGroup>/a\    <DefineConstants>$(DefineConstants);EXPIRY_CHECK</DefineConstants>' app/{App/App,Worker/Worker}.csproj
fi
cp "$kit/Kestrel.cs" app/Kestrel/Program.cs
sed -i '/<ItemGroup>/a\    <TrimmerRootAssembly Include="HubCheck.Api" />' app/Worker/Worker.csproj
dotnet build app/Kestrel -c Release
cp "$kit/Worker.cs" app/Worker/Program.cs
cp "$kit/../hubs/ConnectionOwner.cs" app/Worker/
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cmp app/{Kestrel,Worker}/bin/Release/net10.0/HubCheck.Api.dll
stage=browser
node "$kit/verify.cjs" >&3 2>&1
