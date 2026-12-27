#!/bin/sh
set -eu
node pack.mjs
sed -e 's/compatibilityDate = "2026-01-01", modules/compatibilityDate = "2026-01-01", compatibilityFlags = ["nodejs_compat"], modules/' test.capnp > compat.capnp
"${WORKERD:-workerd}" test test.capnp
"${WORKERD:-workerd}" test compat.capnp
