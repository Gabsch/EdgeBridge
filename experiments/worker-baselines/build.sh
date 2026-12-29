#!/usr/bin/env bash
# Build the existing direct controls and two shared apps from a fresh offline feed.
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$kit/../.." && pwd)
if [[ $# != 1 || -z $1 ]]; then echo "Usage: bash $0 NEW_DIRECTORY" >&2; exit 2; fi
mkdir -- "$1"
out=$(cd "$1" && pwd -P)
source "$repo/experiments/consumer.sh"
trap 'echo "Build failed on line $LINENO" >&3; tail -30 "$scratch/build.log" >&3' ERR

# Wall time for each publish includes its implicit restore. The feed is ready.
timed() {
  local key=$1
  shift
  python3 - "$out/build-ns.jsonl" "$key" "$@" <<'PYTHON'
import json, subprocess, sys, time
start = time.monotonic_ns()
subprocess.run(sys.argv[3:], check=True)
elapsed = time.monotonic_ns() - start
with open(sys.argv[1], "a") as log:
    print(json.dumps({sys.argv[2]: elapsed}), file=log)
PYTHON
}

publish=(-c Release -m:1 -p:DebugType=None -p:DebugSymbols=false -p:PathMap="$scratch=/_")
for name in hello quote; do
  mkdir "$out/$name"
  dotnet new edgebridge -n CornerStore -o "$name" --edgebridgeVersion "$version"
  if [[ $name == quote ]]; then
    cp "$kit/Quote.cs" quote/App/HelloApi.cs
    sed -i 's/AddHelloApi/AddQuotes/g; s/MapHelloApi/MapQuotes/g' quote/{Kestrel,Worker}/Program.cs
  fi
  timed "$name-kestrel" dotnet publish "$name/Kestrel" "${publish[@]}" -o "$out/$name/kestrel"
  timed "$name-aspnet" dotnet publish "$name/Worker" "${publish[@]}" -p:PublishProfile=Cloudflare -p:EdgeBridgeOutput="$out/$name/aspnet"
  cp -R "$name/Worker/bin/Release/net10.0/publish/edgebridge-notices" "$out/$name"
  node "$repo/runtime/verify-modules.mjs" "$out/$name/aspnet/server" "$out/$name/aspnet/manifest.json"
done

mkdir direct
cp "$repo"/runtime/{MonoLab.csproj,InProcessWasm.targets,main.js} "$repo/benchmarks/workload/Greeting.cs" direct/
dotnet restore direct/MonoLab.csproj -p:Configuration=Release -p:MonoOnly=true -m:1
timed hello-mono dotnet publish direct/MonoLab.csproj "${publish[@]}" --no-restore -p:MonoOnly=true -p:InProcessWasm=true
sdk=$(dotnet --version)
cd "$out/hello"
node "$repo/benchmarks/workload/controls.mjs" "$scratch/direct/bin/Release/net10.0/publish/wwwroot/_framework" "$sdk"
for name in js mono; do
  node "$repo/runtime/verify-modules.mjs" "$name/server" "$name/manifest.json"
done
cd "$kit"
timed js-bundling node_modules/@esbuild/linux-x64/bin/esbuild hello-hono.mjs quote-hono.mjs quote-js.mjs \
  --bundle --platform=browser --format=esm --minify --outdir="$out"
cp node_modules/hono/LICENSE "$out/HONO-LICENSE"
echo "Built local controls in $out" >&3
