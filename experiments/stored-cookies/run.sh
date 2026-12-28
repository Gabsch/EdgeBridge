#!/usr/bin/env bash
# Worker-only AddCookie and a loopback SQLite Durable Object. Synthetic credentials only.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source "$kit/../consumer.sh"
dotnet new edgebridge -n TicketCheck -o app --edgebridgeVersion "$version"
cp "$kit"/../cookies/{Probe,Ring}.cs "$kit/Store.cs" app/App/
cp "$kit/Worker.cs" app/Worker/Program.cs
cp "$kit/../cookies/WorkerCipher.cs" app/Worker/
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cp "$kit"/../cookies/{entry,provider}.mjs .
node "$kit/verify.mjs" >&3 2>&1
