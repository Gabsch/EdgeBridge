#!/usr/bin/env bash
# Explicit network opt-in. The SDK consumer still restores from the disposable feed.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
umask 077
export IN_PROCESS_WASM="${IN_PROCESS_WASM:-1}"
source "$kit/../consumer.sh"
stage=download
trap 'echo "Upstream routing check failed during $stage at line $LINENO" >&3' ERR
mkdir upstream
(
  cd upstream
  base=https://raw.githubusercontent.com/dotnet/aspnetcore/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b
  while read -r hash path; do
    mkdir -p "$(dirname "$path")"
    curl -fsS --proto '=https' --retry 2 --max-time 30 "$base/$path" -o "$path"
  done < "$kit/sources.sha256"
  sha256sum --strict --check "$kit/sources.sha256"
)

stage=consumer
dotnet new edgebridge -n EdgeBridgeStarter -o app --edgebridgeVersion "$version"
cd app
cp ../upstream/LICENSE.txt .
assets=../upstream/src/Http/Routing/test
rm App/HelloApi.cs
cp "$assets"/testassets/RoutingWebSite/{MapFallbackStartup.cs,HelloExtension/*.cs} App/
cat > App/Imports.cs <<'CS'
global using Microsoft.AspNetCore.Builder;
global using Microsoft.AspNetCore.Http;
global using Microsoft.AspNetCore.Routing;
global using Microsoft.Extensions.DependencyInjection;
CS
cat > Kestrel/Program.cs <<'CS'
var startup = new RoutingWebSite.MapFallbackStartup();
var builder = WebApplication.CreateBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
startup.ConfigureServices(builder.Services);
await using var app = builder.Build();
startup.Configure(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
CS
cat > Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
var startup = new RoutingWebSite.MapFallbackStartup();
WorkerHost.Configure(b => startup.ConfigureServices(b.Services), startup.Configure);
CS
dotnet build Kestrel -c Release
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
cmp Kestrel/bin/Release/net10.0/EdgeBridgeStarter.Api.dll Worker/bin/Release/net10.0/EdgeBridgeStarter.Api.dll

# Only the native xUnit drivers restore external test packages.
for target in Original External; do
  stage="$target test assembly"
  mkdir "$target"
  cp "$kit/RoutingTests.csproj.in" "$target/RoutingTests.csproj"
  cp "$kit/packages.lock.json" "$assets/FunctionalTests/MapFallbackTest.cs" "$target/"
  if [[ "$target" == Original ]]; then
    cp "$assets/FunctionalTests/RoutingTestFixture.cs" "$target/"
  else
    cp "$kit/LoopbackFixture.cs" "$target/"
  fi
  dotnet restore "$target" --locked-mode --packages "$cache" --source https://api.nuget.org/v3/index.json
  dotnet build "$target" -c Release --no-restore
done
stage=execution
python3 "$kit/verify.py" >&3 2>&1
