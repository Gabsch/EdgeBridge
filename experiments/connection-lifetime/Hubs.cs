using System.Globalization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;

namespace HubCheck;

// Only the /probe transport uses this scope marker. The framework copies its
// reference into Items on the first poll. The marker contains no host handles.
internal sealed class RequestStamp : IDisposable
{
    internal static int Created, Released, Aborted, Victims, Duplicate;
    internal int Done;
    public RequestStamp() => Interlocked.Increment(ref Created);
    public void Dispose()
    {
        if (Interlocked.Exchange(ref Done, 1) != 0) Interlocked.Increment(ref Duplicate);
        Interlocked.Increment(ref Released);
    }
}

internal sealed class ConnectionStamp : IDisposable
{
    internal static int Created, Released, Duplicate, Aborted;
    private int done;
    internal readonly int Id = Interlocked.Increment(ref Created);
    public void Dispose()
    {
        if (Interlocked.Exchange(ref done, 1) != 0) Interlocked.Increment(ref Duplicate);
        Interlocked.Increment(ref Released);
        Hubs.Observe();
    }
}

public interface IExchange
{
    Task<string> Read(CancellationToken token);
}

public static class Hubs
{
    internal static int Connected, Disconnected, Checks;
    // One sibling and at most six reset clients per fresh process.
    internal static readonly WeakReference?[] Markers = new WeakReference?[7];
    internal static readonly WeakReference?[] FirstRequests = new WeakReference?[7];
    private static WeakReference? previousObject;
    // In the Worker, emit two integers to a passive observer outside the managed pump.
    public static Action<int, int>? Snapshot { private get; set; }
    internal static void Observe() => Snapshot?.Invoke(Volatile.Read(ref Disconnected),
        Volatile.Read(ref ConnectionStamp.Released));
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddRouting();
        builder.Services.AddScoped<RequestStamp>();
        builder.Services.AddScoped<ConnectionStamp>();
        builder.Services.AddSignalR().AddJsonProtocol(o =>
            o.PayloadSerializerOptions.TypeInfoResolverChain.Insert(0, HubJson.Default));
        builder.Services.Configure<ConnectionOptions>(o => o.DisconnectTimeout = TimeSpan.FromSeconds(1));
    }

    private static long Allocated()
    {
        try { return GC.GetTotalAllocatedBytes(precise: true); }
        catch (NotSupportedException) { return -1; }
    }

    public static void Map(WebApplication app)
    {
#if EXPIRY_CHECK
        Expiry.Map(app);
#endif
        app.Use(async (http, next) =>
        {
            if (http.Request.Path != "/probe") { await next(http); return; }
            var stamp = http.RequestServices.GetRequiredService<RequestStamp>();
            http.Items[typeof(RequestStamp)] = stamp;
            // Deliberate negative control, only the synthetic fixed-key operation.
            // Never carry invocation-bound services into a real connection.
            if (!http.Request.Query.ContainsKey("control"))
                http.Items[typeof(IExchange)] = http.RequestServices.GetRequiredService<IExchange>();
            bool victim = HttpMethods.IsGet(http.Request.Method) && http.Request.Headers["x-trial"] == "drop";
            if (victim) Interlocked.Increment(ref RequestStamp.Victims);
            using var registration = http.RequestAborted.Register(
                static () => Interlocked.Increment(ref RequestStamp.Aborted));
            try { await next(http); }
            finally { if (victim) Interlocked.Decrement(ref RequestStamp.Victims); }
        });
        app.MapGet("/", () => Results.Content("<!doctype html><title>Loopback</title>","text/html"));
        app.MapGet("/exchange", async (HttpContext http) =>
            await http.Response.WriteAsync(await http.RequestServices.GetRequiredService<IExchange>().Read(http.RequestAborted)));
        app.MapGet("/memory", () =>
        {
            GC.Collect();
            long collected = GC.GetTotalMemory(forceFullCollection: true);
            int previous = previousObject?.IsAlive is true ? 1 : 0;
            previousObject = new WeakReference(new object());
            int connections = Markers.Count(w => w?.IsAlive is true);
            int requests = FirstRequests.Count(w => w?.IsAlive is true);
            var row = FormattableString.Invariant($"{collected},{connections},{requests},{previous}");
#if EXPIRY_CHECK
            row += Expiry.Sample();
#endif
            return Results.Text(row);
        });
        app.MapGet("/stats", () =>
        {
            long[] fields = [
                Volatile.Read(ref Connected), Volatile.Read(ref Disconnected), Volatile.Read(ref Checks),
                Volatile.Read(ref ConnectionStamp.Created), Volatile.Read(ref ConnectionStamp.Released),
                Volatile.Read(ref ConnectionStamp.Aborted), Volatile.Read(ref ConnectionStamp.Duplicate),
                Volatile.Read(ref RequestStamp.Created), Volatile.Read(ref RequestStamp.Released),
                Volatile.Read(ref RequestStamp.Aborted), Volatile.Read(ref RequestStamp.Duplicate),
                Volatile.Read(ref RequestStamp.Victims), Allocated(), GC.GetTotalMemory(false)
            ];
            return Results.Text(string.Join(",", fields.Select(x => x.ToString(CultureInfo.InvariantCulture))));
        });
        app.MapHub<LifetimeHub>("/probe", options =>
        {
            options.Transports = HttpTransportType.LongPolling;
            options.LongPolling.PollTimeout = TimeSpan.FromSeconds(2);
        });
    }
}
public sealed class LifetimeHub : Hub
{
    public override Task OnConnectedAsync()
    {
        var clone = Context.GetHttpContext()!;
        var connection = clone.RequestServices.GetRequiredService<ConnectionStamp>();
#if EXPIRY_CHECK
        Expiry.Track(Context, connection.Id);
#endif
        Hubs.Markers[connection.Id - 1] = new WeakReference(connection);
        Hubs.FirstRequests[connection.Id - 1] = new WeakReference(clone.Items[typeof(RequestStamp)]);
        Context.Items["scope"] = connection.Id;
        Context.ConnectionAborted.Register(static () => Interlocked.Increment(ref ConnectionStamp.Aborted));
        Interlocked.Increment(ref Hubs.Connected);
        return base.OnConnectedAsync();
    }
    public override Task OnDisconnectedAsync(Exception? error)
    {
        Interlocked.Increment(ref Hubs.Disconnected);
        Hubs.Observe();
        return base.OnDisconnectedAsync(error);
    }
    public async Task<string> Check()
    {
        var clone = Context.GetHttpContext()!;
        var first = (RequestStamp)clone.Items[typeof(RequestStamp)]!;
        var connection = clone.RequestServices.GetRequiredService<ConnectionStamp>();
        if (Volatile.Read(ref first.Done) != 1 || connection.Id != (int)Context.Items["scope"]!)
            throw new InvalidOperationException("Unexpected HTTP or connection lifetime.");
        Interlocked.Increment(ref Hubs.Checks);
        if (!clone.Items.TryGetValue(typeof(IExchange), out var retained))
            return $"{connection.Id},skipped,skipped";
        var exchange = clone.RequestServices.GetRequiredService<IExchange>();
        var status = await exchange.Read(Context.ConnectionAborted);
        var retired = (IExchange)retained!;
        var old = await retired.Read(Context.ConnectionAborted);
        return $"{connection.Id},{status},{old}";
    }
}

[System.Text.Json.Serialization.JsonSerializable(typeof(string))]
internal partial class HubJson : System.Text.Json.Serialization.JsonSerializerContext;
