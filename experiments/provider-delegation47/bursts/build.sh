#!/usr/bin/env bash
# Run from a clean EdgeBridge checkout with the pinned Microsoft packages already cached.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$PWD"
out="$(realpath -m "${1:?pass a fresh output directory}")"
mkdir "$out"
# Limit the package build and seed restore to the existing local package cache.
export TMPDIR="$out/tmp" NuGetAudit=false DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true DOTNET_GENERATE_ASPNET_CERTIFICATE=false
mkdir "$TMPDIR"
printf '%s\n' '<configuration><packageSources><clear /></packageSources></configuration>' >"$TMPDIR/NuGet.Config"
source "$repo/experiments/consumer.sh"
trap 'echo "Build failed at line $LINENO" >&3; tail -n 16 "$scratch/build.log" >&3' ERR
dotnet new edgebridge -n ReaderCheck -o app --edgebridgeVersion "$version"
cp "$kit/Program.cs" app/Worker/
sed -i '/<TargetFramework>/a\    <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>' app/Worker/Worker.csproj
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
cp -R app/Worker/bin/Release/net10.0/publish/edgebridge "$out/bundle"
echo 'Managed reader fixture built' >&3
