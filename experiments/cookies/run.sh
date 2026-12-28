#!/usr/bin/env bash
# Synthetic loopback conformance only. Keys are created after publishing.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass EdgeBridge checkout path}" && pwd)"
umask 077
source "$kit/../consumer.sh"
dotnet new edgebridge -n TicketCheck -o app --edgebridgeVersion "$version"
cd app
cp "$kit"/{Probe,Ring}.cs App/
cp "$kit"/Kestrel.cs Kestrel/Program.cs
cp "$kit"/NativeCipher.cs Kestrel/
cp "$kit"/Worker.cs Worker/Program.cs
cp "$kit"/WorkerCipher.cs Worker/
dotnet build Kestrel -c Release
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
cmp Kestrel/bin/Release/net10.0/TicketCheck.Api.dll Worker/bin/Release/net10.0/TicketCheck.Api.dll
cd "$scratch"
cp "$kit"/{entry,provider}.mjs .
node "$kit/verify.mjs" >&3 2>&1
