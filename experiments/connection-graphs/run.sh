#!/usr/bin/env bash
# Offline. Use pre-restored local packages and the verified SignalR archive.
set -euo pipefail
umask 077
kit="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$kit/../.." && pwd)"
archive="$(realpath "${1:?pass the path to microsoft-signalr-10.0.11.tgz}")"
cache="$(dotnet nuget locals global-packages --list | sed -E 's/^[^:]*: //')"
export WORKERD="${WORKERD:-$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER=1 UseSharedCompilation=false
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
cp "$repo/global.json" "$repo/runtime/InProcessWasm.targets" .
[[ "$(dotnet --version)" == 10.0.405 ]]
mkdir Browser Native feed
cp "$archive" client.tgz
echo 'ae9efcfc7dccfc81b2f69edd4a0f879a8f0c51c0154c469561c4a5c201310b4c  client.tgz' | sha256sum --strict --status -c
tar -xzf client.tgz package/dist/browser/signalr.min.js package/package.json
echo '97e9b97e642a72e5a470917147a2bf79f86cad829a5c6786adb10614d248bb95  package/dist/browser/signalr.min.js' | sha256sum --strict --status -c
cp "$cache/microsoft.aspnetcore.testhost/10.0.16/microsoft.aspnetcore.testhost.10.0.16.nupkg" testhost.nupkg
echo 'c77a862c7264469b982eca53b0b83cfac307c8ab15af1d2ed9d0054b7dd83f01  testhost.nupkg' | sha256sum --strict --status -c
unzip -p testhost.nupkg lib/net10.0/Microsoft.AspNetCore.TestHost.dll > Microsoft.AspNetCore.TestHost.dll
for name in microsoft.net.illink.tasks microsoft.net.sdk.webassembly.pack microsoft.netcore.app.runtime.mono.browser-wasm; do
  cp "$cache/$name/10.0.16/$name.10.0.16.nupkg" feed/
done
cat > NuGet.Config <<'CONFIG'
<configuration>
  <packageSources><clear/><add key="offline" value="feed"/></packageSources>
</configuration>
CONFIG
export DOTNET_CLI_HOME="$scratch/cli" NUGET_PACKAGES="$scratch/packages"
controls=true
if [[ "${TESTSERVER_ONLY:-0}" == 1 ]]; then
  controls=false
else
  mkdir EdgeBridge.AspNetCore
  cp "$repo"/src/EdgeBridge.AspNetCore/*.{cs,csproj} EdgeBridge.AspNetCore/
  cp "$repo/src/EdgeBridge.Runtime.Mono/RequestScheduler.cs" "$kit/../hubs/ConnectionOwner.cs" .
fi
for name in Browser Native; do
  cp "$kit/$name.csproj.in" "$name/$name.csproj"
  cp "$kit/Probe.cs" "$name/"
done
echo '// Playwright starts Main directly.' > Browser/main.js
trap 'echo "Diagnostic failed at line $LINENO" >&2' ERR
dotnet build Native -c Release -p:GraphControls="$controls" > build.log 2>&1
dotnet restore Browser -p:GraphControls="$controls" >> build.log 2>&1
dotnet publish Browser -c Release --no-restore -p:GraphControls="$controls" -p:InProcessWasm=true >> build.log 2>&1
node "$kit/verify.cjs"
