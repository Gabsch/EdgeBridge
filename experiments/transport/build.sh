#!/usr/bin/env bash
# A private copy of the SDK is the only input patched by this experiment.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
base="$(cd "$kit/../.." && pwd)"
mkdir -p "${1:?pass an empty output directory}"
out="$(cd "$1" && pwd)"
test -z "$(ls -A "$out")"
export WORKERD="${WORKERD:-$base/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
repo="$(mktemp -d)"
trap 'rm -rf -- "$repo"' EXIT
(cd "$base" && tar --exclude='*/bin' --exclude='*/obj' --exclude='*/node_modules' --exclude='*/dist' -cf - \
  global.json LICENSE README.md THIRD-PARTY-NOTICES.md runtime sdk samples src tools/compatibility) | tar -xf - -C "$repo"
patch -s -d "$repo" -p1 --fuzz=0 < "$kit/transport.patch"
(
  source "$base/experiments/consumer.sh"
  trap 'tail -25 "$scratch/build.log" >&3' ERR
  dotnet new edgebridge -n TransportCheck -o app --edgebridgeVersion "$version"
  cp "$kit/../hosting/VerifyInbound.cs" app/App/
  cp "$kit/../hosting/Buffers.cs" "$kit/Program.cs" "$kit/Transfer.cs" app/Worker/
  dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
  cp -R app/Worker/bin/Release/net10.0/publish/edgebridge "$out/transport"
)
