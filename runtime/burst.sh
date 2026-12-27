#!/bin/sh
set -eu
cd "$(dirname "$0")"
for mode in test compat; do
  sed 's/embed "test.mjs"/embed "burst.mjs"/' "$mode.capnp" >"burst-$mode.capnp"
  "${WORKERD:-workerd}" test "burst-$mode.capnp"
done
