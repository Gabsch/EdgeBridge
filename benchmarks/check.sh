#!/usr/bin/env bash
# No deployment, network probe, timing threshold or provider account.
set -euo pipefail
cd "$(dirname "$0")/.."
export WORKERD="${WORKERD:-$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export PYTHONDONTWRITEBYTECODE=1
python3 benchmarks/test_benchmark.py
python3 benchmarks/startup/sdk_test.py
python3 benchmarks/startup/sdk.py benchmarks/startup/sdk.json
python3 benchmarks/startup/sdk.py benchmarks/startup/host.json
python3 benchmarks/startup/lab.py benchmarks/startup/lab.json
python3 benchmarks/scheduler.py
python3 benchmarks/report.py benchmarks/results/local.json \
  --hosted benchmarks/results/sites.json --timers benchmarks/results/timers.json \
  --guarded benchmarks/results/guarded.json

python3 benchmarks/codec.py benchmarks/results/codec.json
python3 benchmarks/codec.py benchmarks/results/codec-guarded.json
python3 benchmarks/cold.py benchmarks/results/cold-decode.json

# A source-only copy keeps Git revision stamps and previous outputs out of
# this build. Include working tree edits when running the checks locally.
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tar --exclude='*/bin' --exclude='*/obj' --exclude='*/node_modules' --exclude='*/dist' \
    -cf - global.json LICENSE README.md THIRD-PARTY-NOTICES.md runtime sdk samples src tools/compatibility tests benchmarks |
  tar -xf - -C "$scratch"
cd "$scratch"
bash benchmarks/build.sh "$scratch/bundle"
echo 'Fresh workerd measurement'
python3 benchmarks/run.py bundle fresh.json --rounds 6 --count 64
python3 benchmarks/report.py fresh.json
echo 'EdgeBridge measurement checks passed.'
