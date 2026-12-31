# Replay synthetic cases locally

## Offline evidence

Use Node 24.24.0 (Node V8 13.6.233.17-node.66). Run `node experiments/provider-delegation47/verify.mjs` from the repository root. This checks all suites against their saved data and runs the negative controls. It requires no binaries beyond Node, no site or provider account and no network access. The hosted captures can be checked offline only. No deployment configuration or provider account details are part of this experiment.

The JSON files contain compact synthetic observations. In the wake, expiry and hosted records, absolute timestamps use a separate relative origin per file. The earliest recorded timestamp in each is 1,000 ms. Differences within the same file are preserved. Instance numbers are local to each wave. Build IDs are .NET assembly identifiers or hashes of fixture files. They identify the consumer build in the recorded trial.

Every [build summary](builds/) records the module hashes and lengths observed at publication. The offline verifier checks those digests against the observations. It does not have the original compiled payloads. Hosted verification also compares the test wrappers against their source digests and recomputes [the step ledger](hosted/steps.csv).

## Fresh workload

Use Linux x64 and a clean [baseline checkout](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d). The experimental source can live in another checkout. Follow [development prerequisites](../../README.md#run-all-development-checks) for the .NET SDK, packages and native workerd. Node 24.24.0, .NET SDK 10.0.405, Mono 10.0.16, EdgeBridge 0.4.0-alpha.2 and @cloudflare/workerd-linux-64 1.20261217.1 were used here. The runtime reports workerd 2026-12-17. The pinned Linux binary reports V8 16.0.141.12. The process CPU helpers use procfs, Python 3 and glibc. Some trials require a writable temporary directory and loopback sockets.

Run the following from the checkout containing this experiment. Set EDGEBRIDGE to the absolute path of the baseline checkout first. Set DOTNET_ROOT and PATH for SDK 10.0.405. The package cache must already contain the three Microsoft packages used by [consumer.sh](../consumer.sh) at 10.0.16. Use a disposable working directory so generated runtimes and observations never enter the source tree.

```bash
set -euo pipefail
export EDGEBRIDGE="${EDGEBRIDGE:?set the baseline checkout path}"
export WORKERD="$EDGEBRIDGE/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
scratch="$(mktemp -d)"
cp -R experiments/provider-delegation47 "$scratch/lab"
lab="$scratch/lab"
mkdir "$lab/fixtures"
cd "$EDGEBRIDGE"
bash "$lab/bursts/build.sh" "$lab/fixtures/reader"
bash "$lab/relay/build.sh" "$lab/fixtures/relay"
bash "$lab/wake/build.sh" "$lab/fixtures/alarm"
bash "$lab/reconcile/build.sh" "$lab/fixtures/reconcile"
cd "$lab"
```

Run only the builds needed for a selected workload. Reader serves bursts, rotation and RPC. Relay serves relay and admission. Alarm serves wake and recovery. Reconcile serves reconcile and races. Expiry is JavaScript only. The local drivers block ambient outbound fetch. None of these commands publishes anything.

For example, the following commands compare the four export paths and rehearse the read waves. The second command in each pair checks the new trace.

```bash
(cd relay && node run.mjs ../fixtures/relay > fresh.json && node check.mjs fresh.json)
(cd bursts && node rehearse.mjs ../fixtures/reader > fresh.json && node check.mjs fresh.json --built ../fixtures/reader)
```

Each suite's README specifies its own commands from inside that directory under the temporary copy. A rebuild can change the managed assembly ID and module hashes. The local readers for bursts, RPC, rotation, wake, races and admission accept an explicit trace plus `--built BUILD`. They verify the rebuilt module lengths and digests against the trace, then use its first assembly observation for the remaining identity checks. The relay, recovery and reconcile drivers check module bytes at launch and their local checkers support a separate trace argument directly. Archived checks retain the original identifiers. Compare identities within each run and keep deviations for investigation, including inconclusive timing or scheduling results.
