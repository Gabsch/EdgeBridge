#!/usr/bin/env bash
# Explicit network opt-in. Download the pinned Microsoft component and browser client.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --controls && $1 != --affinity ) ]]; then echo "Usage: bash $0 [--controls|--affinity]" >&2; exit 2; fi
source "$kit/../consumer.sh"
stage=inputs
trap 'echo "Interactive Server check failed during $stage at line $LINENO" >&3' ERR
base=https://raw.githubusercontent.com/dotnet/aspnetcore/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b
assets=microsoft.aspnetcore.app.internal.assets
file=$assets.10.0.16.nupkg
fetch() { curl -fsS --proto '=https' --retry 2 --max-time 45 "$1" -o "$2"; }
fetch "$base/LICENSE.txt" LICENSE.txt
fetch "$base/src/Components/test/testassets/BasicTestApp/CounterComponent.razor" CounterComponent.razor
fetch "https://api.nuget.org/v3-flatcontainer/$assets/10.0.16/$file" "$feed/$file"
sha256sum --strict -c <<'HASHES'
cfc21f5e8bd655ae997eec916138b707b1d290b83272c02a95c9f821b8c87310  LICENSE.txt
04bea27587344cccfa305f8d20534e44565f1c9eb955666dac0998e910c4c92a  CounterComponent.razor
598654cf0e16841577d4154ec1f113f6efc090bc79c4ec0dd1b8e04c3910c8c7  local feed/microsoft.aspnetcore.app.internal.assets.10.0.16.nupkg
HASHES

stage=build
dotnet new edgebridge -n RazorProbe -o app --edgebridgeVersion "$version"
cp CounterComponent.razor app/App/
cp LICENSE.txt app/
rm app/App/HelloApi.cs
sed -i 's/Sdk="Microsoft.NET.Sdk"/Sdk="Microsoft.NET.Sdk.Razor"/' app/App/App.csproj
sed -i '/<ItemGroup>/a\    <TrimmerRootAssembly Include="RazorProbe.Api" />' app/Worker/Worker.csproj
cp "$kit"/{*.razor,Site.cs} "$kit"/../cookies/Ring.cs app/App/
cp "$kit"/Kestrel.cs app/Kestrel/Program.cs
driver="$kit/verify.cjs"
if [[ "${1:-}" == --affinity ]]; then
  cp "$kit/../affinity/Worker.cs" app/Worker/Program.cs
  cp "$kit/../affinity/partition.mjs" .
  driver="$kit/../affinity/verify.cjs"
else
  cp "$kit/Worker.cs" app/Worker/Program.cs
fi
cp "$kit"/../cookies/NativeCipher.cs app/Kestrel/
cp "$kit"/../cookies/WorkerCipher.cs app/Worker/
cp "$kit"/../cookies/{entry,provider}.mjs .
cp "$kit/../razor/asset.mjs" "$kit/object.mjs" "$kit/upgrade.mjs" .
cp "$kit/../hubs/ConnectionOwner.cs" app/Worker/
dotnet build app/Kestrel -c Release -p:RequiresAspNetWebAssets=true
cp "$NUGET_PACKAGES/$assets/10.0.16/_framework/blazor.web.js" .
echo "765ac868f5c2b32eb8dadc5d1d9b804d0e90ac7ace179deb2997dc2e5444215b  blazor.web.js" | sha256sum --strict -c
publish() {
  stage=$1
  dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
  cmp app/{Kestrel,Worker}/bin/Release/net10.0/RazorProbe.Api.dll
  mv app/Worker/bin/Release/net10.0/publish/edgebridge "$stage"
}

if [[ "${1:-}" == --controls ]]; then publish stock; fi
sed -i '/<TargetFramework>/a\    <JsonSerializerIsReflectionEnabledByDefault>true</JsonSerializerIsReflectionEnabledByDefault>' app/Worker/Worker.csproj
if [[ "${1:-}" == --controls ]]; then publish reflection; fi
sed -i '/<TrimmerRootAssembly Include="RazorProbe.Api"/a\    <TrimmerRootAssembly Include="Microsoft.AspNetCore.Components.Endpoints;Microsoft.AspNetCore.Components.Server;Microsoft.AspNetCore.Components;Microsoft.AspNetCore.Components.Web;Microsoft.JSInterop" />' app/Worker/Worker.csproj
publish interactive

stage=browser
timeout 150s node "$driver" "$@" >&3 2>&1
