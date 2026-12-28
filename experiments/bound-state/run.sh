#!/usr/bin/env bash
# Package the opt-in .NET transport, then provision local bindings after publish.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
dotnet new edgebridge -n StateCheck -o app --edgebridgeVersion "$version"
cp "$kit/State.cs" app/App/
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
cat > app/Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
using StateCheck;

WorkerHost.Configure(builder =>
{
    State.Configure(builder);
    builder.Services.AddEdgeBridgeHttpClient("store", new Uri("https://state.test/"));
}, State.Map);
CS
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
node "$kit/verify.mjs" >&3 2>&1
