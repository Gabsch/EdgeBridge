#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DOTNET_ROOT="${DOTNET_ROOT:-$(dirname "$(readlink -f "$(command -v dotnet)")")}"
export PATH="$DOTNET_ROOT:$PATH"
export IN_PROCESS_WASM="${IN_PROCESS_WASM:-1}"
export WORKERD="${WORKERD:-$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
if [[ ! -x "$WORKERD" ]]; then
  echo 'Run npm ci --prefix eng --ignore-scripts first or set WORKERD to an absolute path.' >&2
  exit 1
fi
dotnet --version
node --version
"$WORKERD" --version
dotnet run --project tests/scheduler/Scheduler.csproj -c Release -p:UseSharedCompilation=false
dotnet run --project tests/http-server/HttpServer.csproj -c Release -p:UseSharedCompilation=false
bash -n experiments/hosting/run.sh
for probe in experiments/hosting/*.mjs; do node --check "$probe"; done
node experiments/hosting/report.mjs
node experiments/provider-delegation47/verify.mjs
node --test tests/providers/*.test.mjs
node --test tests/http/*.test.mjs tests/dispatch/*.test.mjs tests/startup/*.test.mjs deploy/cloudflare/*.test.mjs experiments/private-pressure/*.test.mjs
bash test.sh --foundation
bash tests/compatibility/run.sh
bash tests/sdk/run.sh
bash experiments/hosting/run.sh "$PWD" buffers
TIMER_VERIFY=1 bash experiments/hosting/run.sh "$PWD" timers
HTTP_BINDING=1 bash experiments/hosting/run.sh "$PWD" outbound
HTTP_VERIFY=1 bash experiments/hosting/run.sh "$PWD" outbound
bash experiments/configuration/run.sh
node experiments/shared-state/verify.mjs
bash experiments/bound-state/run.sh
bash experiments/session/run.sh
bash experiments/state/run.sh "$PWD"
bash experiments/cookies/run.sh "$PWD"
bash experiments/bound-auth/run.sh
bash experiments/stored-cookies/run.sh
bash tests/compatibility-report/run.sh
bash tests/json-contracts/run.sh
CHECK_REPORT=1 bash experiments/documents/run.sh
bash tests/providers/run.sh "$PWD"
INBOUND_VERIFY=1 bash experiments/hosting/run.sh "$PWD" inbound
python3 -B experiments/lifecycle/first_test.py
bash benchmarks/check.sh
echo 'EdgeBridge foundation and SDK checks passed.'
