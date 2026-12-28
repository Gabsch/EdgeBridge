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

    // JS starts the host before admitting requests. Cache even a failed task
    // for the isolate, and keep asynchronous startup on the managed side.
    [JSExport]
    public static void StartHost() => _ = Host.Value;

    [JSExport]
    public static bool HostReady()
    {
        if (!Host.IsValueCreated || !Host.Value.IsCompleted) return false;
        Host.Value.GetAwaiter().GetResult();
        return true;
    }

    [JSImport("abort", "edgebridge")]
    internal static partial void Abort(string id);

    [JSImport("hostStarted", "edgebridge")]
    internal static partial void HostStarted();

    private static async Task<FetchServer> StartAsync()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new FetchServer(maxReservationBytes: 3 * 256 * 1024, onAbort: Abort);
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddScoped<WorkerIo>();
        builder.Services.AddScoped<ISampleIo>(services => services.GetRequiredService<WorkerIo>());
        builder.Services.AddSampleApi();
        var app = builder.Build();
        try
        {
            app.Use((http, next) =>
            {
                http.RequestServices.GetRequiredService<WorkerIo>().RequestId = http.TraceIdentifier;
                return next(http);
            });
            app.MapSampleApi();
            await app.StartAsync();
            HostStarted();
            return server;
        }
        catch
        {
            await app.DisposeAsync();
            Console.WriteLine("SAMPLE_HOST_DISPOSED=1");
            throw;
        }
    }

    [JSExport]
    public static void Start(string id, string wire) =>
        Requests.Start(id, aborted => DispatchCore(id, wire, aborted));

    [JSExport]
    public static string? Tick(string id) => Requests.Tick(id);

    [JSExport]
    public static void Cancel(string id) => Requests.Cancel(id);

    [JSExport]
    public static void ReleaseTransfer(string id, bool retired) =>
        Host.Value.GetAwaiter().GetResult().ReleaseTransfer(id, retired);

    [JSExport]
    public static int ActiveCount() => Requests.ActiveCount;

    // Comparison only. Exercise the same application without the owner context.
    [JSExport]
    public static Task<string> Dispatch(string id, string wire) =>
        Requests.DispatchDirectAsync(id, aborted => DispatchCore(id, wire, aborted, direct: true));

    private static async Task<string> DispatchCore(string id, string wire, CancellationToken aborted, bool direct = false)
    {
        if (!Host.IsValueCreated || !Host.Value.IsCompletedSuccessfully)
            throw new InvalidOperationException("The ASP.NET Core host is not ready.");
        var server = await Host.Value;
        var request = JsonSerializer.Deserialize(wire, WireJson.Default.FetchRequest)
            ?? throw new JsonException("Missing HTTP request.");
        var response = direct ? await server.DispatchAsync(id, request, aborted)
            : await server.DispatchForTransferAsync(id, request, aborted);
        return JsonSerializer.Serialize(response, WireJson.Default.FetchReply);
    }

    [JSImport("open", "edgebridge")]
    internal static partial Task<string> Open(string requestId, string value);

    [JSImport("read", "edgebridge")]
    internal static partial Task<string> Read(string requestId);

    private sealed class WorkerIo : ISampleIo
    {
        public string? RequestId { private get; set; }

        public async Task<string> ExchangeAsync(string value, CancellationToken aborted, Action? onReading = null)
        {
            var requestId = RequestId ?? throw new InvalidOperationException("Missing invocation ID.");
            try
            {
                aborted.ThrowIfCancellationRequested();
                var status = await Open(requestId, value);
                await Task.Yield();
                aborted.ThrowIfCancellationRequested();
                if (status != "200") throw new IOException("Unexpected origin status.");
                onReading?.Invoke();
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

[JsonSerializable(typeof(FetchRequest))]
[JsonSerializable(typeof(FetchReply))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class WireJson : JsonSerializerContext;
