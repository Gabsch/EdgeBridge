#!/usr/bin/env bash
# Explicit network opt-in. Download the pinned Microsoft component and browser client.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
stage=inputs
trap 'echo "Razor check failed during $stage at line $LINENO" >&3' ERR
base=https://raw.githubusercontent.com/dotnet/aspnetcore/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b
assets=microsoft.aspnetcore.app.internal.assets
file=$assets.10.0.16.nupkg
fetch() { curl -fsS --proto '=https' --retry 2 --max-time 45 "$1" -o "$2"; }
fetch "$base/LICENSE.txt" LICENSE.txt
fetch "$base/src/Components/test/testassets/BasicTestApp/CounterComponent.razor" CounterComponent.razor
fetch "$base/src/Components/test/testassets/Components.TestServer/RazorComponents/Pages/Forms/FormThatCallsNavigationManagerRefresh.razor" FormThatCallsNavigationManagerRefresh.razor
fetch "https://api.nuget.org/v3-flatcontainer/$assets/10.0.16/$file" "$feed/$file"
sha256sum --strict -c <<'HASHES'
cfc21f5e8bd655ae997eec916138b707b1d290b83272c02a95c9f821b8c87310  LICENSE.txt
04bea27587344cccfa305f8d20534e44565f1c9eb955666dac0998e910c4c92a  CounterComponent.razor
ddccfe5a948ab42b142ba15276fcb9949eef66ff6d8c6d4d1ad5c4fb750ecc23  FormThatCallsNavigationManagerRefresh.razor
598654cf0e16841577d4154ec1f113f6efc090bc79c4ec0dd1b8e04c3910c8c7  local feed/microsoft.aspnetcore.app.internal.assets.10.0.16.nupkg
HASHES

stage=build
dotnet new edgebridge -n RazorProbe -o app --edgebridgeVersion "$version"
cp CounterComponent.razor FormThatCallsNavigationManagerRefresh.razor app/App/
cp LICENSE.txt app/
rm app/App/HelloApi.cs
sed -i 's/Sdk="Microsoft.NET.Sdk"/Sdk="Microsoft.NET.Sdk.Razor"/' app/App/App.csproj
sed -i '/<ItemGroup>/a\    <TrimmerRootAssembly Include="RazorProbe.Api" />' app/Worker/Worker.csproj
cp "$kit"/{*.razor,Site.cs} "$kit"/../cookies/Ring.cs app/App/
cp "$kit"/Kestrel.cs app/Kestrel/Program.cs
cp "$kit"/Worker.cs app/Worker/Program.cs
cp "$kit"/../cookies/NativeCipher.cs app/Kestrel/
cp "$kit"/../cookies/WorkerCipher.cs app/Worker/
cp "$kit"/../cookies/{entry,provider}.mjs .
cp "$kit/asset.mjs" .
dotnet build app/Kestrel -c Release -p:RequiresAspNetWebAssets=true
cp "$NUGET_PACKAGES/$assets/10.0.16/_framework/blazor.web.js" .
echo "765ac868f5c2b32eb8dadc5d1d9b804d0e90ac7ace179deb2997dc2e5444215b  blazor.web.js" | sha256sum --strict -c
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cmp app/{Kestrel,Worker}/bin/Release/net10.0/RazorProbe.Api.dll

stage=verification
python3 -B "$kit/verify.py" "$@" >&3 2>&1
