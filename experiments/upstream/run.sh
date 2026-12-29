#!/usr/bin/env bash
# Explicit network opt-in. The SDK consumers still restore from the disposable feed.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
umask 077
export IN_PROCESS_WASM="${IN_PROCESS_WASM:-1}"
source "$kit/../consumer.sh"
stage=download
trap 'echo "Upstream check failed during $stage at line $LINENO" >&3' ERR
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

for suite in routing authorization hosts; do
  stage="$suite consumer"
  dotnet new edgebridge -n EdgeBridgeStarter -o "$suite" --edgebridgeVersion "$version"
  cd "$suite"
  cp ../upstream/LICENSE.txt .
  rm App/HelloApi.cs
  mkdir Original External
  if [[ "$suite" != authorization ]]; then
    assets=../upstream/src/Http/Routing/test
    site="$assets/testassets/RoutingWebSite"
    if [[ "$suite" == hosts ]]; then
      startup=UseEndpointRoutingStartup
      test="$assets/FunctionalTests/HostMatchingTests.cs"
      cp "$site"/EndsWithStringRouteConstraint.cs App/
    else
      startup=MapFallbackStartup
      test="$assets/FunctionalTests/MapFallbackTest.cs"
    fi
    cp "$site/$startup.cs" "$site"/HelloExtension/*.cs App/
    cat > App/Launch.cs <<CS
public sealed class Launch
{
    private readonly RoutingWebSite.$startup startup = new();
    public void Configure(WebApplicationBuilder builder) => startup.ConfigureServices(builder.Services);
    public void Map(WebApplication app) => startup.Configure(app);
}
CS
    cp "$assets/FunctionalTests/RoutingTestFixture.cs" Original/
  else
    assets=../upstream/src/Security/samples/CustomAuthorizationFailureResponse
    cp -R "$assets" OriginalSample
    # The original factory needs its own entry point. Keep Microsoft's Program
    # and all sample C# files, replacing only the repo-specific build project.
    cat > OriginalSample/OriginalSample.csproj <<'XML'
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <AssemblyName>CustomAuthorizationFailureResponse</AssemblyName>
  </PropertyGroup>
</Project>
XML
    cp -R "$assets"/{Authentication,Authorization,Controllers,Startup.cs} App/
    cp "$kit/AuthorizationLaunch.cs" App/
    # MVC discovers actions through reflection. Keep just the sample application
    # as a root, leaving framework trimming and diagnostics enabled.
    sed -i '/<ItemGroup>/a\    <TrimmerRootAssembly Include="EdgeBridgeStarter.Api" />' Worker/Worker.csproj
    test=../upstream/src/Security/test/AuthSamples.FunctionalTests/CustomAuthorizationFailureResponseTests.cs
    cp "$kit/LoopbackFactory.cs" External/
  fi
  cat > App/Imports.cs <<'CS'
global using Microsoft.AspNetCore.Builder;
global using Microsoft.AspNetCore.Http;
global using Microsoft.AspNetCore.Routing;
global using Microsoft.Extensions.DependencyInjection;
global using Microsoft.Extensions.Logging;
CS
  cat > Kestrel/Program.cs <<'CS'
var launch = new Launch();
var builder = WebApplication.CreateBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
launch.Configure(builder);
await using var app = builder.Build();
launch.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
CS
  cat > Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
var launch = new Launch();
WorkerHost.Configure(launch.Configure, launch.Map);
CS
  dotnet build Kestrel -c Release
  dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
  cmp Kestrel/bin/Release/net10.0/EdgeBridgeStarter.Api.dll Worker/bin/Release/net10.0/EdgeBridgeStarter.Api.dll

  # Only the native xUnit drivers restore external test packages.
  cp "$kit/LoopbackFixture.cs" External/
  for target in Original External; do
    stage="$suite $target test assembly"
    cp "$test" "$target/"
    if [[ "$suite" == authorization && "$target" == Original ]]; then
      cp "$kit/MvcBaseline.csproj.in" Original/MvcBaseline.csproj
      cp "$kit/mvc.lock.json" Original/packages.lock.json
    else
      cp "$kit/RoutingTests.csproj.in" "$target/RoutingTests.csproj"
      cp "$kit/packages.lock.json" "$target/"
    fi
    dotnet restore "$target" --locked-mode --packages "$cache" --source https://api.nuget.org/v3/index.json
    dotnet build "$target" -c Release --no-restore
  done
  stage="$suite execution"
  python3 "$kit/verify.py" "$suite" >&3 2>&1
  cd "$scratch"
done
