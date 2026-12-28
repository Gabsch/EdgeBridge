#!/usr/bin/env bash
# Synthetic loopback only. Generate the credentials after both builds.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
dotnet new edgebridge -n IdentityCheck -o app --edgebridgeVersion "$version"
cp "$kit/Probe.cs" app/App/
cp "$kit/Kestrel.cs" app/Kestrel/Program.cs
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
cat > app/Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
using IdentityCheck;

WorkerHost.Configure(builder =>
{
    Probe.Configure(builder);
    builder.Services.AddEdgeBridgeHttpClient("Verifier", new Uri("https://authority.test/"));
}, Probe.Map);
CS
dotnet build app/Kestrel -c Release
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cmp app/Kestrel/bin/Release/net10.0/IdentityCheck.Api.dll app/Worker/bin/Release/net10.0/IdentityCheck.Api.dll
mkdir authority
cp "$kit"/../authority/{Authority.cs,Authority.csproj} authority/
dotnet build authority -c Release
node "$kit/../authority/AuthorityTests.mjs" authority/bin/Release/net10.0/Authority.dll >&3 2>&1
node "$kit/verify.mjs" >&3 2>&1
