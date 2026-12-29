#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
dotnet build tools/compatibility -c Release -p:UseSharedCompilation=false
dotnet build tests/compatibility-report/fixture -c Release -p:UseSharedCompilation=false
dotnet build tests/compatibility-report/members -c Release -p:UseSharedCompilation=false
node --test tests/compatibility-report/*.test.mjs
