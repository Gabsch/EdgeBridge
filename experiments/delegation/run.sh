#!/usr/bin/env bash
# Paired loopback measurement. Deliberately opt-in, no timing threshold in CI.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass checkout}" && pwd)"
source "$repo/experiments/consumer.sh"
dotnet new edgebridge -n ArchiveCheck -o app --edgebridgeVersion "$version"
cd app
cp "$kit/Archive.cs" App/
cp "$kit/Worker.cs" Worker/Program.cs
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare
cd "$scratch"
node "$kit/measure.mjs" >&3 2>&1
