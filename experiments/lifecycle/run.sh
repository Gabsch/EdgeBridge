#!/usr/bin/env bash
# One instrumented package in a disposable feed. No published SDK file is modified.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
source <(sed '/^bash sdk\/pack.sh/i python3 "$kit/instrument.py" "$root"' "$kit/../consumer.sh")
dotnet new edgebridge -n Lifecycle -o app --edgebridgeVersion "$version"
cp "$kit/Probe.cs" app/Worker/
echo 'using EdgeBridge.Hosting; WorkerHost.Configure(Probe.Configure, Probe.Map);' > app/Worker/Program.cs
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
node "$kit/run.mjs" >&3 2>&1
