"""Instrument only the disposable lifecycle consumer and package sources."""
from pathlib import Path
import sys


def edit(path, *changes):
    text = path.read_text()
    for before, after in changes:
        if text.count(before) != 1:
            raise ValueError(f'Source drift in {path.name}: {before}')
        text = text.replace(before, after)
    path.write_text(text)


def package():
    # The existing lifecycle counters also validate this probe.
    from instrument import patch
    patch('EdgeBridge.AspNetCore/Meter.cs',
          ('public static bool SampleBytes;', '''public static bool SampleBytes;
    public static Action<string>? Trace;
    public static void Mark(string name) => Trace?.Invoke(name);'''))
    patch('EdgeBridge.Cloudflare/index.js',
          ("stage = 'mono';", "stage = 'mono';\n    globalThis.emit('mono');"),
          ('loadRuntime({...imports,', 'loadRuntime({...imports, mark: globalThis.emit,'),
          ('host.StartHost();', '''if (globalThis.trace) host.EnableTrace();
    globalThis.emit('setup');
    host.StartHost();'''),
          ('channel.bind(host);', '''channel.bind(host);
    if (channel.binary) throw Error('Expected base64-v1');
    globalThis.emit('ready');'''))
    patch('EdgeBridge.Runtime.Mono/WorkerHost.cs',
          ('    [JSExport]\n    public static void StartHost()', '''    [JSImport("mark", "edgebridge")]
    private static partial void TracePoint(string stage);

    [JSExport]
    public static void EnableTrace() => Meter.Trace = TracePoint;

    [JSExport]
    public static void StartHost()'''),
          ('var mark = Meter.Start();', '''Meter.Mark("enter");
        Meter.Mark("adjacent");
        var mark = Meter.Start();'''),
          ('var server = await Host.Value;', '''Meter.Mark("decoded");
        var server = await Host.Value;'''),
          ('Meter.Sample("managed", mark);', 'Meter.Sample("managed", mark);\n        Meter.Mark("encoded");'))
    patch('EdgeBridge.AspNetCore/FetchServer.cs', *[
        (f'Meter.Sample("{name}", mark);', f'Meter.Sample("{name}", mark); Meter.Mark("{name}");')
        for name in ('features', 'context', 'application', 'snapshot', 'finish', 'dispose')
    ])


def consumer(app):
    edit(app / 'App/HelloApi.cs',
         ('AddHelloApi(this IServiceCollection services)', 'AddHelloApi(this IServiceCollection services, bool core = false)'),
         ('services.AddRouting();', '''if (core) services.AddRoutingCore();
        else services.AddRouting();'''),
         ('public static void MapHelloApi', '''public static IResult Typed(Greeting value) => Results.Json(value, HelloJson.Default.Greeting);

    public static void MapHelloApi'''))
    edit(app / 'Worker/Probe.cs',
         ('builder.Services.AddHelloApi();', 'builder.Services.AddHelloApi(Mode.StartsWith("core-", StringComparison.Ordinal));'),
         ('if (Mode == "diagnostics")', '''if (Mode.Contains("regex", StringComparison.Ordinal))
            app.MapGet("/sku/{code:regex(^X+$)}", (RequestDelegate)Handle);
        if (Mode == "diagnostics")'''),
         ('Task ProcessRequestAsync(IFeatureCollection features) => Raw(features);', '''Task ProcessRequestAsync(IFeatureCollection features)
        {
            Meter.Mark("handler");
            return Raw(features);
        }'''),
         ('if (Mode == "routing" ||', '''Meter.Mark("handler");
        if (Mode.StartsWith("routing", StringComparison.Ordinal) ||'''),
         ('await Results.Ok(new Greeting($"Hello {key}")).ExecuteAsync(http);',
          '''var greeting = new Greeting($"Hello {key}");
        var action = Mode == "typed-eager" ? HelloApi.Typed(greeting) : Results.Ok(greeting);
        await action.ExecuteAsync(http);'''))


if __name__ == '__main__':
    directory = Path(sys.argv[1]).resolve()
    if directory == Path(__file__).resolve().parents[2]:
        raise ValueError('Use a disposable build directory')
    if directory.name == 'source':
        package()
    elif directory.name == 'app':
        consumer(directory)
    else:
        raise ValueError('Expected source or app')
