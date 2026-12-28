#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || ! $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]; then
  echo 'Usage: bash sdk/pack.sh <version> <local-feed-directory>' >&2
  exit 2
fi
version=$1
mkdir -p "$2"
feed=$(cd "$2" && pwd)
cd "$(dirname "$0")/.."

dotnet build src/EdgeBridge.AspNetCore -c Release -p:Version="$version" -p:UseSharedCompilation=false -m:1
dotnet build tools/compatibility -c Release -p:Version="$version" -p:UseSharedCompilation=false -m:1
mkdir -p sdk/packaging/obj
# Stamp the resolved package version, independent of the consumer's version range.
sed "s/@VERSION@/$version/g" sdk/packaging/EdgeBridge.Sdk.targets > sdk/packaging/obj/EdgeBridge.Sdk.targets
for package in AspNetCore Runtime.Mono Cloudflare Sdk; do
  dotnet pack "sdk/packaging/EdgeBridge.$package.nuspec" --version "$version" -o "$feed"
done
