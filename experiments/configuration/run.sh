#!/usr/bin/env bash
# Build a clean, offline configuration consumer against a freshly packed SDK.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
bundle=bin/Release/net10.0/publish/edgebridge
dotnet new edgebridge -n ConfigCheck -o consumer --edgebridgeVersion "$version"
cd consumer
cp "$kit"/{Inventory.cs,settings.json} App/
cp "$kit/Kestrel.cs" Kestrel/Program.cs
cp "$kit/Worker.cs" Worker/Program.cs
sed -i '/<TargetFramework>/a\    <EnableConfigurationBindingGenerator>true</EnableConfigurationBindingGenerator>' App/App.csproj
sed -i '/<FrameworkReference/a\    <EmbeddedResource Include="settings.json" LogicalName="PublicSettings" />' App/App.csproj
dotnet build Kestrel -c Release
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
cmp Kestrel/bin/Release/net10.0/ConfigCheck.Api.dll Worker/bin/Release/net10.0/ConfigCheck.Api.dll
node "$kit/check.mjs" "Worker/$bundle" >&3 2>&1
