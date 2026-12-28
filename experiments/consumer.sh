#!/usr/bin/env bash
# Sourced by the compatibility checks. The caller supplies an absolute repo
# path and a kit directory. Leave the shell in a new disposable offline feed.
: "${repo:?pass the repository root}"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
root="$scratch/source"
mkdir "$root"
# Keep build and framework output local and ephemeral. Emit only probe summaries.
exec 3>&1
exec >"$scratch/build.log" 2>&1
trap 'echo "Diagnostic build or run failed on line $LINENO" >&3' ERR
(cd "$repo" && tar --exclude='*/bin' --exclude='*/obj' --exclude='*/node_modules' --exclude='*/dist' -cf - \
  global.json LICENSE README.md THIRD-PARTY-NOTICES.md runtime sdk samples src tools/compatibility) | tar -xf - -C "$root"
export WORKERD="${WORKERD:-$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER=1 UseSharedCompilation=false
feed="$scratch/local feed"
version=0.4.0-alpha.2
cd "$root"
bash sdk/pack.sh "$version" "$feed"

# Obtain only Microsoft's three pinned packages from the toolchain restore.
# Neither the repository's build directories nor its global cache are available
# through the consumer's NuGet configuration.
dotnet restore samples/Worker/Worker.csproj -p:InProcessWasm=false -p:Configuration=Release -m:1
cache=$(dotnet nuget locals global-packages --list | sed -E 's/^[^:]*: //')
for name in microsoft.net.illink.tasks microsoft.net.sdk.webassembly.pack microsoft.netcore.app.runtime.mono.browser-wasm; do
  cp "$cache/$name/10.0.16/$name.10.0.16.nupkg" "$feed/"
done
cp global.json "$scratch/"
cd "$scratch"
export DOTNET_CLI_HOME="$scratch/cli" NUGET_PACKAGES="$scratch/fresh packages"
cat > NuGet.Config <<'CONFIG'
<configuration>
  <packageSources><clear/><add key="offline" value="local feed"/></packageSources>
</configuration>
CONFIG
dotnet new install "$root/sdk/template"
