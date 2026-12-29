using System.Diagnostics;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using EdgeBridge.AspNetCore;
using Lifecycle;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;

namespace EdgeBridge.Hosting;

public static partial class WorkerHost
{
    [JSExport]
    public static void Select(string mode) => Probe.Mode = mode;

    [JSExport]
    public static string Stats(bool sample)
    {
        Meter.SampleBytes = sample;
        Meter.Totals["active"] = ActiveCount();
        Meter.Totals["live"] = Host.Value.Result.ResponseBuffers.Live;
        return JsonSerializer.Serialize(Meter.Totals, Counts.Default.DictionaryStringInt64);
    }

    private sealed partial class RequestOrigin
    {
        public RequestOrigin() => Meter.Count("origins");
    }

    // Keep ownership in the request scope. No ambient HttpContext or mutable
    // TraceIdentifier lookup on the lazy path after application code runs.
    internal static void Origin(IServiceCollection services)
    {
        if (Probe.Eager) services.AddScoped<RequestOrigin>();
        else services.AddScoped(sp => new RequestOrigin
        {
            Id = sp.GetRequiredService<Probe.Identity>().Id ?? throw new InvalidOperationException()
        });
    }
}

[JsonSerializable(typeof(Dictionary<string, long>))]
internal sealed partial class Counts : JsonSerializerContext;

internal sealed class Probe : IObserver<KeyValuePair<string, object?>>
{
    internal static string Mode = "";
    internal static bool Eager => Mode.EndsWith("-eager", StringComparison.Ordinal);
    internal sealed class Identity { public string? Id; }

    internal static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddHelloApi();
        builder.Services.AddScoped<Identity>();
        builder.Services.AddScoped<Cleanup>();
    }

    // The test wrapper counts actual scope creation in both modes. Only the
    // lazy variant binds a lightweight identity on first request scope use.
    private sealed class Factory(IServiceScopeFactory inner, string owner) : IServiceScopeFactory
    {
        public IServiceScope CreateScope()
        {
            long mark = Meter.Start();
            var scope = inner.CreateScope();
            Meter.Sample("scopeBytes", mark);
            Meter.Count("scopes");
            if (!Eager) scope.ServiceProvider.GetRequiredService<Identity>().Id = owner;
            return scope;
        }
    }

    internal static void Begin(HttpContext http)
    {
        var ctx = (DefaultHttpContext)http;
        ctx.ServiceScopeFactory = new Factory(ctx.ServiceScopeFactory!, ctx.TraceIdentifier);
    }

    internal static void Map(WebApplication app)
    {
        if (Mode == "diagnostics") app.Services.GetRequiredService<DiagnosticListener>().Subscribe(new Probe());
        if (Mode.StartsWith("terminal", StringComparison.Ordinal)) app.Run(Handle);
        else app.MapGet("/hello", (RequestDelegate)Handle);
    }

    public void OnNext(KeyValuePair<string, object?> _) => Meter.Count("events");
    public void OnError(Exception error) => throw error;
    public void OnCompleted() { }

    internal sealed class Minimal : IHttpApplication<IFeatureCollection>
    {
        public IFeatureCollection CreateContext(IFeatureCollection features) => features;
        public Task ProcessRequestAsync(IFeatureCollection features) => Raw(features);
        public void DisposeContext(IFeatureCollection context, Exception? error) { }
    }

    private static string Key(IFeatureCollection features)
    {
        var key = features.Get<IHttpRequestFeature>()!.Headers["X-Key"].ToString();
        if (key.Length != 10 || !key.All(char.IsAsciiLetterOrDigit)) throw new InvalidOperationException();
        return key;
    }

    private static Task Raw(IFeatureCollection features)
    {
        var key = Key(features);
        features.Get<IHttpResponseFeature>()!.Headers.ContentType = "application/json; charset=utf-8";
        var bytes = Encoding.UTF8.GetBytes($"{{\"message\":\"Hello {key}\"}}");
        return features.Get<IHttpResponseBodyFeature>()!.Stream.WriteAsync(bytes).AsTask();
    }

    private sealed class Cleanup : IAsyncDisposable
    {
        public int Step;
        public async ValueTask DisposeAsync()
        {
            await Task.Yield();
            if (Step++ != 2) throw new InvalidOperationException();
            Meter.Count("asyncDisposals");
        }
    }

    private static async Task Handle(HttpContext http)
    {
        if (Mode == "routing" || Mode.StartsWith("terminal", StringComparison.Ordinal))
        {
            await Raw(http.Features);
            return;
        }

        string key = Key(http.Features);
        bool binding = Mode.StartsWith("binding", StringComparison.Ordinal);
        if (binding || Mode is "callbacks" or "disposal")
        {
            // Resolve first so the application's completion runs before DI teardown.
            var state = Mode == "callbacks" ? new Cleanup() : http.RequestServices.GetRequiredService<Cleanup>();
            http.Response.OnStarting(() => {
                if (state.Step++ != 0) throw new InvalidOperationException();
                Meter.Count("starting");
                return Task.CompletedTask;
            });
            http.Response.OnCompleted(() => {
                if (state.Step++ != 1) throw new InvalidOperationException();
                Meter.Count("completed");
                if (key == "Fault00001") throw new InvalidOperationException();
                return Task.CompletedTask;
            });
        }
        if (binding)
        {
            http.TraceIdentifier = "changed";
            await Task.Yield();
            var origin = http.RequestServices.GetRequiredService<IWorkerOrigin>();
            string result = await origin.ExchangeAsync(key, http.RequestAborted);
            if (result != key || !ReferenceEquals(origin, http.RequestServices.GetRequiredService<IWorkerOrigin>()))
                throw new InvalidOperationException();
            Meter.Count("exchanges");
        }
        await Results.Ok(new Greeting($"Hello {key}")).ExecuteAsync(http);
    }
}
