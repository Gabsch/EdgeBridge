#!/usr/bin/env bash
# Build once. Reuse these exact packaged modules for the local and private runs.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
if [[ $# != 1 ]]; then echo "Usage: bash $0 NEW_DIRECTORY" >&2; exit 2; fi
mkdir -- "$1"
out=$(realpath -- "$1")
rev=$(git -C "$repo" rev-parse HEAD)
if [[ -n $(git -C "$repo" status --porcelain -- global.json runtime sdk samples src tools/compatibility experiments/consumer.sh experiments/private-pressure) ]]; then
  echo "Commit the inputs before stamping the run with HEAD" >&2; exit 1
fi
source "$kit/../consumer.sh"
stage=build
trap 'echo "Pressure run failed at $stage (line $LINENO)" >&3; tail -n 5 "$scratch/build.log" >&3' ERR
dotnet new edgebridge -n PressureCheck -o app --edgebridgeVersion "$version"
cp "$kit/Program.cs" app/Worker/
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
stage=stage
node "$kit/stage.mjs" "$out" "$rev" >&3 2>&1
stage=local
node "$kit/local.mjs" "$out" >&3 2>&1
