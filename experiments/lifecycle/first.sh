#!/usr/bin/env bash
# Build the temporary SDK exactly once for all comparisons.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
if [[ $# -ne 1 || -e "$1" ]]; then
  echo 'Usage: bash experiments/lifecycle/first.sh NEW_BUNDLE_DIRECTORY' >&2
  exit 2
fi
dest="$(realpath -m "$1")"
export PYTHONDONTWRITEBYTECODE=1
source <(sed '/^bash sdk\/pack.sh/i python3 "$kit/mark.py" "$root"' "$kit/../consumer.sh")
dotnet new edgebridge -n Lifecycle -o app --edgebridgeVersion "$version"
cp "$kit/Probe.cs" app/Worker/
echo 'using EdgeBridge.Hosting; WorkerHost.Configure(Probe.Configure, Probe.Map);' > app/Worker/Program.cs
python3 "$kit/mark.py" app
dotnet publish app/Worker -c Release -p:PublishProfile=Cloudflare
mkdir "$dest"
cp -R app/Worker/bin/Release/net10.0/publish/edgebridge/{manifest.json,server} "$dest/"
