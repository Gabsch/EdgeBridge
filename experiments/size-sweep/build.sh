#!/usr/bin/env bash
# Build the SDK unmodified in a private feed and publish one loopback consumer.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
mkdir -p "${1:?pass an empty output directory}"
out="$(cd "$1" && pwd)"
test -z "$(ls -A "$out")"
source "$kit/../consumer.sh"
trap 'tail -20 "$scratch/build.log" >&3' ERR
dotnet new edgebridge -n TransportCheck -o app --edgebridgeVersion "$version"
cp "$kit/Program.cs" app/Worker/
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cp -R app/Worker/bin/Release/net10.0/publish/edgebridge "$out/transport"
