#!/usr/bin/env bash
# Build two local package versions, then leave the checkout for every consumer test.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
export WORKERD="${WORKERD:-$root/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER=1 UseSharedCompilation=false
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
feed="$scratch/local feed"
first=0.4.0-alpha.1
second=0.4.0-alpha.2
cd "$root"
bash sdk/pack.sh "$first" "$feed"
bash sdk/pack.sh "$second" "$feed"

# Obtain only Microsoft's three pinned packages from the toolchain restore.
# Neither the repository's build directories nor its global cache are available
# through the consumer's NuGet configuration.
dotnet restore samples/Worker/Worker.csproj -p:InProcessWasm=false -p:Configuration=Release -m:1
cache=$(dotnet nuget locals global-packages --list | sed -E 's/^[^:]*: //')
for name in microsoft.net.illink.tasks microsoft.net.sdk.webassembly.pack microsoft.netcore.app.runtime.mono.browser-wasm; do
  cp "$cache/$name/10.0.16/$name.10.0.16.nupkg" "$feed/"
done
cp global.json "$scratch/"
mkdir -p "$scratch/sdk/orders/Properties/PublishProfiles" "$scratch/samples/"{SharedApi,Kestrel,Worker}
cp sdk/orders/{Orders.csproj,Program.cs} "$scratch/sdk/orders/"
cp sdk/orders/Properties/PublishProfiles/Cloudflare.pubxml "$scratch/sdk/orders/Properties/PublishProfiles/"
for project in Kestrel SharedApi; do
  cp samples/"$project"/*.{cs,csproj} "$scratch/samples/$project/"
done

cd "$scratch"
export DOTNET_CLI_HOME="$scratch/cli" NUGET_PACKAGES="$scratch/fresh packages"
cat > NuGet.Config <<'CONFIG'
<configuration>
  <packageSources><clear/><add key="offline" value="local feed"/></packageSources>
</configuration>
CONFIG
dotnet new install "$root/sdk/template"
# A consumer name containing Kestrel must not trip the server assembly check.
dotnet new edgebridge -n KestrelDemo -o "Fresh project"
cd "Fresh project"
dotnet build Kestrel -c Release
node "$root/tests/sdk/native.mjs"
cd Worker
publish() {
  dotnet publish -c Release -p:PublishProfile=Cloudflare "$@"
}
bundle=bin/Release/net10.0/publish/edgebridge
report=edgebridge-compatibility.json
publish
test -z "$(find obj bin -name "$report")"
cmp ../Kestrel/bin/Release/net10.0/KestrelDemo.Api.dll bin/Release/net10.0/KestrelDemo.Api.dll
node "$root/tests/sdk/smoke.mjs" "$bundle" minimal

# The opt-in inspects a finished bundle. It must leave the entire deployable
# directory byte-identical and refresh the report after a package upgrade.
cp -R "$bundle" "$scratch/default"
publish -p:EdgeBridgeCompatibilityReport=true
diff -qr "$scratch/default" "$bundle"
node "$root/tests/sdk/output.mjs" "$bundle" "$first" "$(find obj -name "$report")"
sed -i "s/$first/$second/" Worker.csproj
publish -p:EdgeBridgeCompatibilityReport=true
node "$root/tests/sdk/smoke.mjs" "$bundle" minimal
node "$root/tests/sdk/output.mjs" "$bundle" "$second" "$(find obj -name "$report")"

# Exercise the public callback in a separate consumer entry point.
cp "$root/tests/sdk/RetryProbe.cs" Program.cs
publish -p:EdgeBridgeCompatibilityReport=false
test -z "$(find obj bin -name "$report")"
node "$root/tests/sdk/smoke.mjs" "$bundle" retry

reject() {
  local expected=$1
  shift
  if dotnet msbuild Worker.csproj -p:Configuration=Release "$@" > "$scratch/diagnostic.log" 2>&1 ||
     ! grep -Fq "error $expected:" "$scratch/diagnostic.log"; then
    cat "$scratch/diagnostic.log"
    echo "Expected specific build diagnostic $expected" >&2
    exit 1
  fi
  echo "PASS $expected"
}
reject EB001 -t:EdgeBridgeValidate -p:NETCoreSdkVersion=10.0.404
reject EB002 -t:EdgeBridgeValidate -p:RuntimeFrameworkVersion=10.0.15
reject EB003 -t:EdgeBridgeValidate -p:AspNetShared="$scratch/missing"
reject EB012 -t:EdgeBridgeValidate -p:EdgeBridgeBodyTransport=experimental
reject EB010 -t:EdgeBridgeValidate -p:EdgeBridgeCompatibilityReport=tru
# Simulate an incomplete SDK in this disposable consumer's private cache.
inspector="$NUGET_PACKAGES/edgebridge.sdk/$second/tools/compatibility/bin/Release/net10.0/Inspector.dll"
mv "$inspector" "$scratch/"
reject EB011 -t:Publish -p:PublishProfile=Cloudflare -p:EdgeBridgeCompatibilityReport=true
test -z "$(find obj bin -name "$report")"
mv "$scratch/Inspector.dll" "$inspector"
mv Properties/PublishProfiles/Cloudflare.pubxml "$scratch/"
reject EB004 -t:EdgeBridgeValidate -p:PublishProfile=Cloudflare
mv "$scratch/Cloudflare.pubxml" Properties/PublishProfiles/
echo '<Project><ItemGroup><NativeFileReference Include="unsupported.a" /></ItemGroup></Project>' > Directory.Build.targets
reject EB005 -t:Build
echo '<Project><ItemGroup><PackageReference Update="EdgeBridge.Sdk" PrivateAssets="all" /></ItemGroup></Project>' > Directory.Build.targets
reject EB006 -t:EdgeBridgeValidate

# Keep the middleware and test endpoints out of the starter while exercising
# its generated JSON context and the same shared application on both hosts.
cd "$scratch"
dotnet new edgebridge -n TransportCheck --edgebridgeVersion "$second"
cd TransportCheck
cp "$root/tests/sdk/BoundaryProbe.cs" App/
cat > Kestrel/Program.cs <<'CS'
using TransportCheck;
var builder = WebApplication.CreateBuilder(args);
BoundaryProbe.Configure(builder);
var app = builder.Build();
BoundaryProbe.Map(app);
app.Run();
CS
cat > Worker/Program.cs <<'CS'
using EdgeBridge.Hosting;
using TransportCheck;
WorkerHost.Configure(BoundaryProbe.Configure, BoundaryProbe.Map);
CS
dotnet build Kestrel -c Release
dotnet publish Worker -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeBodyTransport=binary-v2
cmp Kestrel/bin/Release/net10.0/TransportCheck.Api.dll Worker/bin/Release/net10.0/TransportCheck.Api.dll
node "$root/tests/sdk/boundary.mjs" "Worker/$bundle"
if [[ -n "${EDGEBRIDGE_CODEC_OUTPUT:-}" ]]; then
  # The historical Base64 comparison needs the default entry.
  dotnet publish Worker -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeBodyTransport=base64-v1
  cp -R "Worker/$bundle" "$scratch/transport"
  python3 -B "$root/benchmarks/codec.py" "$scratch" "$EDGEBRIDGE_CODEC_OUTPUT"
fi

cd "$scratch/sdk/orders"
dotnet build ../../samples/Kestrel -c Release
sed -i "s/$first/$second/" Orders.csproj
dotnet publish -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeOutput="$scratch/samples/Worker/dist"
cmp ../../samples/Kestrel/bin/Release/net10.0/SharedApi.dll bin/Release/net10.0/SharedApi.dll
cd "$scratch/samples/Worker"
node "$root/tests/sdk/smoke.mjs" dist orders
node "$root/tests/compatibility/cancel.mjs"
node "$root/tests/disconnect/run.mjs"
echo 'EdgeBridge package and clean consumer checks passed.'
