#!/usr/bin/env bash
# Disposable localhost probes for the ASP.NET Core Worker adapter.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass EdgeBridge checkout path}" && pwd)"
mode="${2:-all}"
case "$mode" in all|inbound|outbound|timers|buffers) ;; *) echo "Choose all, inbound, outbound, timers or buffers" >&2; exit 1 ;; esac
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
root="$scratch/source"
mkdir "$root"
# Keep build and framework output local and ephemeral. Emit only probe summaries.
exec 3>&1
exec >"$scratch/build.log" 2>&1
trap 'echo "Diagnostic build or run failed on line $LINENO" >&3' ERR
(cd "$repo" && tar --exclude='*/bin' --exclude='*/obj' --exclude='*/node_modules' --exclude='*/dist' -cf - \
  global.json LICENSE README.md THIRD-PARTY-NOTICES.md runtime sdk samples src) | tar -xf - -C "$root"
export WORKERD="${WORKERD:-$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER=1 UseSharedCompilation=false
feed="$scratch/local feed"
version=0.4.0-alpha.2
cd "$root"
bash sdk/pack.sh "$version" "$feed"

# Obtain only Microsoft's three pinned packages from the toolchain restore.
# Neither the repository's build directories nor its global cache are available
# through the consumer's NuGet configuration.
dotnet restore samples/Worker/Worker.csproj -p:InProcessWasm=false -p:Configuration=Release -m:1
cache=$(dotnet nuget locals global-packages --list | sed -E 's/^[^:]*: //')
for name in microsoft.net.illink.tasks microsoft.net.sdk.webassembly.pack microsoft.netcore.app.runtime.mono.browser-wasm; do
  cp "$cache/$name/10.0.16/$name.10.0.16.nupkg" "$feed/"
done
cp global.json "$scratch/"
cd "$scratch"
export DOTNET_CLI_HOME="$scratch/cli" NUGET_PACKAGES="$scratch/fresh packages"
cat > NuGet.Config <<'CONFIG'
<configuration>
  <packageSources><clear/><add key="offline" value="local feed"/></packageSources>
</configuration>
CONFIG
dotnet new install "$root/sdk/template"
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
