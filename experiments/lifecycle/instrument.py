"""Insert measurement boundaries in the harness's temporary package sources."""
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
assert root != Path(__file__).resolve().parents[2] and root.name == 'source'


def patch(file, *changes):
    path = root / 'src' / file
    text = path.read_text()
    for before, after in changes:
        if text.count(before) != 1:
            raise ValueError(f'Source drift in {file}: {before}')
        text = text.replace(before, after)
    path.write_text(text)


patch('EdgeBridge.AspNetCore/FetchServer.cs',
      ('var budget = new HeaderBudget', 'var mark = Meter.Start();\n        var budget = new HeaderBudget'),
      ('using var buffer =', '''Meter.Sample("headers", mark);
        Meter.Count("incoming", headers.Count);
        mark = Meter.Start();
        using var buffer ='''),
      ('var features = new FeatureCollection();', '''Meter.Sample("buffers", mark);
        mark = Meter.Start();
        var features = new FeatureCollection();'''),
      ('var context = app.CreateContext(features);', '''Meter.Sample("features", mark);
        Meter.Count("collections");
        mark = Meter.Start();
        var context = app.CreateContext(features);
        Meter.Sample("context", mark);'''),
      ('await app.ProcessRequestAsync(context);', '''mark = Meter.Start();
            await app.ProcessRequestAsync(context);
            Meter.Sample("application", mark);'''),
      ('reply = response.Snapshot', 'mark = Meter.Start();\n                reply = response.Snapshot'),
      ('request.Method), new HeaderBudget(maxHeaderBytes, maxHeaderCount));', '''request.Method), new HeaderBudget(maxHeaderBytes, maxHeaderCount));
                Meter.Sample("snapshot", mark);
                Meter.Count("outgoing", reply.Headers.Count);'''),
      ('try { await response.FinishAsync(); }', '''mark = Meter.Start();
            try { await response.FinishAsync(); }'''),
      ('finally { app.DisposeContext(context, error); }', '''finally {
                Meter.Sample("finish", mark);
                mark = Meter.Start();
                app.DisposeContext(context, error);
                Meter.Sample("dispose", mark);
                Meter.Count("disposed");
            }'''))
patch('EdgeBridge.Runtime.Mono/WorkerHost.cs',
      ('builder.Services.AddScoped<RequestOrigin>();', '''if (Probe.Mode == "minimal") {
            await server.StartAsync(new Probe.Minimal(), default);
            HostStarted();
            return server;
        }
        Origin(builder.Services);'''),
      ('http.RequestServices.GetRequiredService<RequestOrigin>().Id = http.TraceIdentifier;',
       'Probe.Begin(http); if (Probe.Eager) http.RequestServices.GetRequiredService<RequestOrigin>().Id = http.TraceIdentifier;'),
      ('var request = JsonSerializer.Deserialize', 'var mark = Meter.Start();\n        var request = JsonSerializer.Deserialize'),
      ('return JsonSerializer.Serialize(response, WorkerWireJson.Default.FetchReply);',
       '''var reply = JsonSerializer.Serialize(response, WorkerWireJson.Default.FetchReply);
        Meter.Sample("managed", mark);
        return reply;'''))
patch('EdgeBridge.Cloudflare/index.js',
      ('host.StartHost();', '''host.Select(globalThis.probeMode);
    globalThis.probeStats = sample => host.Stats(sample);
    host.StartHost();'''))
(root / 'src/EdgeBridge.AspNetCore/Meter.cs').write_text('''
namespace EdgeBridge.AspNetCore;
public static class Meter
{
    // Serial, single-threaded Mono only. Never attribute deltas across overlapping requests.
    public static readonly Dictionary<string,long> Totals = new();
    public static bool SampleBytes;
    public static long Start() => SampleBytes ? GC.GetTotalAllocatedBytes(precise:true) : 0;
    public static void Sample(string name, long mark) => Count(name, Start() - mark);
    public static void Count(string name, long n = 1) => Totals[name] = Totals.GetValueOrDefault(name) + n;
}
''')
