#!/usr/bin/env bash
# Disposable localhost probes for the ASP.NET Core Worker adapter.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass EdgeBridge checkout path}" && pwd)"
mode="${2:-all}"
case "$mode" in all|inbound|outbound|timers|buffers) ;; *) echo "Choose all, inbound, outbound, timers or buffers" >&2; exit 1 ;; esac
source "$kit/../consumer.sh"
bundle=bin/Release/net10.0/publish/edgebridge
for role in inbound outbound timers buffers; do
  if [[ "$mode" != all && "$role" != "$mode" ]]; then continue; fi
  cd "$scratch"
  dotnet new edgebridge -n TransportCheck -o "$role" --edgebridgeVersion "$version"
  cd "$role"
  if [[ "$role" == buffers ]]; then
    cp "$kit/Buffers.cs" Worker/
    echo 'using EdgeBridge.Hosting; using TransportCheck; WorkerHost.Configure(b => b.Services.AddHelloApi(), Buffers.Map);' > Worker/Program.cs
    dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
    node "$kit/launch.mjs" "$role" "Worker/$bundle" >&3 2>&1
    continue
  fi
  cp "$kit/${role^}.cs" App/BoundaryProbe.cs
  if [[ "$role" == inbound && "${INBOUND_VERIFY:-0}" == 1 ]]; then
    cp "$kit/VerifyInbound.cs" App/BoundaryProbe.cs
  fi
  cat > Kestrel/Program.cs <<'CS'
using TransportCheck;
var builder = WebApplication.CreateBuilder(args);
BoundaryProbe.Configure(builder);
var app = builder.Build();
BoundaryProbe.Map(app);
app.Run();
CS
  cat > Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
using TransportCheck;
WorkerHost.Configure(BoundaryProbe.Configure, BoundaryProbe.Map);
CS
  if [[ "$role" == timers && "${TIMER_VERIFY:-0}" == 1 ]]; then
    # Exercise asynchronous Main before the first managed request.
    sed -i '/^WorkerHost.Configure/i await Task.Delay(10);' Worker/Program.cs
  fi
  if [[ "$role" == outbound && ( "${HTTP_VERIFY:-0}" == 1 || "${HTTP_BINDING:-0}" == 1 ) ]]; then
    if [[ "${HTTP_VERIFY:-0}" == 1 ]]; then cp "$kit/VerifyHttp.cs" App/BoundaryProbe.cs; fi
    sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' Worker/Worker.csproj
    cat > Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
using Microsoft.Extensions.DependencyInjection;
using TransportCheck;

WorkerHost.Configure(builder =>
{
    BoundaryProbe.Configure(builder);
    foreach (var name in new[] { "probe", "second", "short" })
        builder.Services.AddEdgeBridgeHttpClient(name, new Uri("http://127.0.0.1/"));
}, BoundaryProbe.Map);
CS
  fi
  dotnet build Kestrel -c Release
  dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
  cmp Kestrel/bin/Release/net10.0/TransportCheck.Api.dll Worker/bin/Release/net10.0/TransportCheck.Api.dll
  node "$kit/launch.mjs" "$role" "Worker/$bundle" >&3 2>&1
done
