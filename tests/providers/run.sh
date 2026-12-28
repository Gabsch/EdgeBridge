#!/usr/bin/env bash
# Synthetic evidence exercises the publish gate without claiming a deployed host.
set -euo pipefail
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${1:?pass EdgeBridge checkout path}" && pwd)"
source "$repo/experiments/consumer.sh"
dotnet new edgebridge -n ProviderCheck -o "Consumer directory" --edgebridgeVersion "$version"
cd "Consumer directory/Worker"
publish() {
  dotnet publish -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeCheckCapabilities=true "$@"
}
file=edgebridge.capabilities.json
cp "$kit/mixed.json" "$file"
publish >"$scratch/publish.log" 2>&1
grep -Fq 'warning EB008:' "$scratch/publish.log"
bundle=bin/Release/net10.0/publish/edgebridge
report=$(find obj -name edgebridge.capabilities.report.json)
node - "$report" <<'JS'
const r = require('node:assert/strict');
const report = JSON.parse(require('node:fs').readFileSync(process.argv[2]));
r.equal(report.blocked, false);
r.deepEqual(report.results.map(x=>x.status), ['verified','unknown','needs-configuration','unsupported']);
JS
test -z "$(find "$bundle" -name '*capabilities*')"
node "$repo/tests/sdk/smoke.mjs" "$bundle" minimal
echo "PASS packaged profile and untouched minimal app" >&3

# Force a new output directory. Validation must stop before packaging.
reject() {
  if publish -p:EdgeBridgeOutput="$scratch/rejected" >"$scratch/rejected.log" 2>&1; then
    echo "Expected a blocked capability profile" >&3
    exit 1
  fi
  grep -Fq "error $1:" "$scratch/rejected.log"
  test ! -e "$scratch/rejected"
  echo "PASS $1" >&3
}
sed -i 's/"inspect"/"require"/' "$file"
reject EB009
grep -Fq '"blocked": true' "$report"
printf '%s\n' '{"sensitive-example":' > "$file"
reject EB007
test ! -e "$report"
if grep -Fq sensitive-example "$scratch/rejected.log"; then exit 1; fi
