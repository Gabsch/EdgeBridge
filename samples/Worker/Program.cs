using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using EdgeBridge.AspNetCore;
using EdgeBridge.Runtime.Mono;
using EdgeBridge.Samples;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.Extensions.DependencyInjection;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

public static partial class SampleWorker
{
    private static readonly Lazy<Task<FetchServer>> Host = new(StartAsync);
    private static readonly RequestScheduler Requests = new();

    public static void Main() { }

    private static async Task<FetchServer> StartAsync()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new FetchServer();
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddScoped<WorkerIo>();
        builder.Services.AddScoped<ISampleIo>(services => services.GetRequiredService<WorkerIo>());
        builder.Services.AddSampleApi();
        var app = builder.Build();
        app.Use((http, next) =>
        {
            http.RequestServices.GetRequiredService<WorkerIo>().RequestId = http.TraceIdentifier;
            return next(http);
        });
        app.MapSampleApi();
        await app.StartAsync();
        return server;
    }

    [JSExport]
    public static void Start(string id, string method, string path) =>
        Requests.Start(id, aborted => DispatchCore(id, method, path, aborted));

    [JSExport]
    public static string? Tick(string id) => Requests.Tick(id);

    [JSExport]
    public static void Cancel(string id) => Requests.Cancel(id);

    [JSExport]
    public static int ActiveCount() => Requests.ActiveCount;

    // Comparison only. Exercise the same application without the owner context.
    [JSExport]
    public static Task<string> Dispatch(string id, string method, string path) =>
        Requests.DispatchDirectAsync(id, aborted => DispatchCore(id, method, path, aborted));

    private static async Task<string> DispatchCore(string id, string method, string path, CancellationToken aborted)
    {
        var server = await Host.Value;
        var response = await server.DispatchAsync(id, method, path, aborted);
        return JsonSerializer.Serialize(response, WireJson.Default.FetchReply);
    }

    [JSImport("open", "edgebridge")]
    internal static partial Task<string> Open(string requestId, string value);

    [JSImport("read", "edgebridge")]
    internal static partial Task<string> Read(string requestId);

    private sealed class WorkerIo : ISampleIo
    {
        public string? RequestId { private get; set; }

        public async Task<string> ExchangeAsync(string value, CancellationToken aborted)
        {
            var requestId = RequestId ?? throw new InvalidOperationException("Missing invocation ID.");
            try
            {
                aborted.ThrowIfCancellationRequested();
                var status = await Open(requestId, value);
                await Task.Yield();
                aborted.ThrowIfCancellationRequested();
                if (status != "200") throw new IOException("Unexpected origin status.");
                var body = await Read(requestId);
                aborted.ThrowIfCancellationRequested();
                return body;
            }
            catch (JSException error)
            {
                aborted.ThrowIfCancellationRequested();
                throw new IOException("Origin callback failed.", error);
            }
        }
    }
}

[JsonSerializable(typeof(FetchReply))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class WireJson : JsonSerializerContext;
