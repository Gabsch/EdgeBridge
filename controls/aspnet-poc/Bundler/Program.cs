// Execute Workers 0.2.0's internal publishing task in an ASP.NET-aware host.
// MSBuild's own load context cannot resolve IServer when scanning the probe.
using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

var root = args[0];
var output = Path.Combine(root, "bin", "Release", "net10.0");
var workers = typeof(Workers.Request).Assembly;
Type Resolve(string name) => workers.GetType($"Workers.Build.{name}", true)!;
var optionsType = Resolve("PublishBundleOptions");
var options = Activator.CreateInstance(optionsType,
    Path.Combine(output, "publish", "wwwroot"),
    Path.Combine(output, "AspNetProbe.dll"),
    Path.Combine(root, "dist"));
var runtimeType = Resolve("RuntimeAdapterOptions");
var runtime = Activator.CreateInstance(runtimeType);
runtimeType.GetProperty("IncludePlatformApis")!.SetValue(runtime, true);
optionsType.GetProperty("RuntimeAdapterOptions")!.SetValue(options, runtime);
var write = Resolve("PublishBundleWriter").GetMethod("WriteAsync", [optionsType, typeof(CancellationToken)])!;
await (Task)write.Invoke(null, [options, CancellationToken.None])!;
