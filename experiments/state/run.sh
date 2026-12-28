#!/usr/bin/env bash
# Local cookie and isolate lifetime checks. Disposable test keys never enter a bundle.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass EdgeBridge checkout path}" && pwd)"
umask 077
source "$kit/../consumer.sh"
dotnet new edgebridge -n LifetimeCheck -o app --edgebridgeVersion "$version"
cd app
cp "$kit/Probe.cs" App/Probe.cs
cp "$kit/Kestrel.cs" Kestrel/Program.cs
cp "$kit/Worker.cs" Worker/Program.cs
dotnet build Kestrel -c Release
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
cmp Kestrel/bin/Release/net10.0/LifetimeCheck.Api.dll Worker/bin/Release/net10.0/LifetimeCheck.Api.dll
cd "$scratch"
node "$kit/verify.mjs" >&3 2>&1
