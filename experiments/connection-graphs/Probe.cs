using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
#if EDGE_CONTROLS
using EdgeBridge.AspNetCore;
using EdgeBridge.Runtime.Mono;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.WebUtilities;
using HubCheck;
#endif
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

#if BROWSER
[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]
#endif

namespace Graph;

internal sealed class Stamp : IDisposable
{
    internal static int Created, Released;
    internal readonly int Id = Interlocked.Increment(ref Created);
    public void Dispose() => Interlocked.Increment(ref Released);
}

public sealed class CheckHub : Hub
{
    public override Task OnConnectedAsync()
    {
        var clone = Context.GetHttpContext()!;
        var connection = Context.Features.Get<IConnectionIdFeature>() as ConnectionContext
            ?? throw new InvalidOperationException("Connection feature missing.");
        var stamp = clone.RequestServices.GetRequiredService<Stamp>();
        Probe.Track("connection", connection);
        var slot = clone.Request.Query["slot"].ToString();
        if (slot is "A" or "B") Probe.Track("connection" + slot, connection);
        Probe.Track("clone", clone);
        Probe.Track("provider", clone.RequestServices);
        Probe.Track("stamp", stamp);
        Probe.Track("firstItem", clone.Items[typeof(CheckHub)]!);
        Probe.Track("hub", this);
        Context.Items["scope"] = stamp.Id;
        return base.OnConnectedAsync();
    }

    public string Check()
    {
        var stamp = Context.GetHttpContext()!.RequestServices.GetRequiredService<Stamp>();
        if (stamp.Id != (int)Context.Items["scope"]!) throw new InvalidOperationException();
        return stamp.Id.ToString();
    }

    public override Task OnDisconnectedAsync(Exception? error)
    {
        Interlocked.Increment(ref Probe.Closed);
        return base.OnDisconnectedAsync(error);
    }
}

public static partial class Probe
{
    private static readonly Dictionary<string, List<WeakReference>> tags = new();
    private static readonly ConcurrentDictionary<int, CancellationTokenSource> active = new();
    private static HttpClient client = null!;
    private static WeakReference? sentinel;
    internal static int Closed;
    private static readonly MeterListener meter = new();
    private static int starts, stops;

    private static void Listen()
    {
        meter.InstrumentPublished = (instrument, listener) =>
        {
            if (instrument.Meter.Name == "Microsoft.AspNetCore.Http.Connections" &&
                instrument.Name == "signalr.server.active_connections")
                listener.EnableMeasurementEvents(instrument);
        };
        meter.SetMeasurementEventCallback<long>((_, delta, _, _) =>
        {
            if (delta == 1) Interlocked.Increment(ref starts);
            if (delta == -1) Interlocked.Increment(ref stops);
        });
        meter.Start();
    }

    internal static void Track(string tag, object target)
    {
        lock (tags)
        {
            if (!tags.TryGetValue(tag, out var list)) tags[tag] = list = [];
            if (list.Count >= 128) throw new InvalidOperationException("Sample bound exceeded.");
            list.Add(new WeakReference(target));
        }
    }

#if EDGE_CONTROLS
    private static FetchServer? server;
    private static RequestScheduler? scheduler;
    private static string? trace;
    // At most two synthetic slots per fixture. Keep no owner or connection here.
    private static readonly Dictionary<string, string> tokens = new();

    // Mirror the owner's callback context without moving any queued work.
    private sealed class Witness(SynchronizationContext owner, int phase, string slot) : SynchronizationContext
    {
        internal static readonly int[] Late = new int[4];
        internal static int LateA, LateB;
        internal bool Retired;
        internal bool IsControl => (phase == 0 && trace is "both" or "first") ||
                                   (phase == 0 && trace == "first-a" && slot == "A") ||
                                   (phase == 0 && trace == "first-b" && slot == "B") ||
                                   (phase == 2 && trace is "both" or "delete");
        public override SynchronizationContext CreateCopy() => this;
        public override void OperationStarted() => owner.OperationStarted();
        public override void OperationCompleted() => owner.OperationCompleted();
        public override void Post(SendOrPostCallback d, object? state)
        {
            if (Retired)
            {
                Late[phase]++;
                if (phase == 0 && slot == "A") LateA++;
                if (phase == 0 && slot == "B") LateB++;
            }
            owner.Post(s =>
            {
                var old = Current;
                try { SetSynchronizationContext(this); d(s); }
                finally { SetSynchronizationContext(old); }
            }, state);
        }
    }

    private static Witness Observe(SynchronizationContext owner, string method, string target)
    {
        if (target.StartsWith("/probe/negotiate", StringComparison.Ordinal))
            return new(owner, 3, "");
        var split = target.IndexOf('?');
        var query = QueryHelpers.ParseQuery(split < 0 ? "" : target[split..]);
        var slot = query.TryGetValue("slot", out var label) ? label.ToString() : "";
        var token = query.TryGetValue("id", out var id) ? id.ToString() : "";
        if (slot is not ("" or "A" or "B") || id.Count != 1 || token.Length == 0)
            throw new InvalidOperationException("Unexpected long-poll identity.");
        if (!tokens.TryGetValue(slot, out var current))
        {
            if (method != "GET" || tokens.ContainsValue(token))
                throw new InvalidOperationException("Expected a distinct first GET.");
            tokens.Add(slot, token);
            if (slot != "") Track("owner" + slot, owner);
            return new(owner, 0, slot);
        }
        if (current != token) throw new InvalidOperationException("Long-poll identity changed.");
        if (method == "DELETE") tokens.Remove(slot);
        return new(owner, method == "GET" ? 1 : method == "DELETE" ? 2 : 3, slot);
    }
#endif

    public static async Task Main(string[] args)
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        string mode = args.Single();
        Listen();
#if EDGE_CONTROLS
        if (mode != "test")
        {
            server = new FetchServer();
            builder.Services.AddSingleton<IServer>(server);
        }
        else
#endif
            builder.WebHost.UseTestServer();
        builder.Services.AddRouting();
        builder.Services.AddScoped<Stamp>();
        builder.Services.AddSignalR().AddJsonProtocol(o =>
            o.PayloadSerializerOptions.TypeInfoResolverChain.Insert(0, WireJson.Default));
#if EDGE_CONTROLS
        if (mode is not ("test" or "fetch" or "stock-first"))
            builder.Services.AddSingleton(typeof(HubConnectionHandler<>), typeof(ConnectionOwner<>));
        if (mode is not ("test" or "fetch" or "wrapped"))
        {
            if (!OperatingSystem.IsBrowser()) throw new NotSupportedException();
            scheduler = new RequestScheduler();
            trace = mode switch
            {
                "scheduled" => null,
                "stock-first" => "first",
                "observe" or "first" or "first-a" or "first-b" or "delete" or "both" => mode,
                _ => throw new ArgumentOutOfRangeException(nameof(mode))
            };
        }
#endif
        var app = builder.Build();
        app.Use(async (http, next) =>
        {
            if (http.Request.Path == "/probe")
            {
                http.Items[typeof(CheckHub)] = new object();
                Track("http", http);
                Track("httpProvider", http.RequestServices);
            }
#if EDGE_CONTROLS
            if (SynchronizationContext.Current is Witness { IsControl: true } owner)
            {
                // Trial only. Enter SignalR without the short HTTP context. The
                // request still awaits the returned transport task on its owner.
                Task pending;
                try
                {
                    SynchronizationContext.SetSynchronizationContext(null);
                    pending = next(http);
                }
                finally { SynchronizationContext.SetSynchronizationContext(owner); }
                await pending;
                return;
            }
#endif
            await next(http);
        });
        app.MapHub<CheckHub>("/probe", options =>
        {
            options.Transports = HttpTransportType.LongPolling;
            options.LongPolling.PollTimeout = TimeSpan.FromSeconds(2);
        });
        await app.StartAsync();
#if EDGE_CONTROLS
        if (server is null)
#endif
            client = app.GetTestClient();
#if !BROWSER
        Console.WriteLine("ready");
        while (Console.ReadLine() is { } line)
        {
            var fields = line.Split('\t');
            int id = int.Parse(fields[0]);
            if (fields[1] == "abort") Abort(id);
            else _ = Reply(id, fields);
        }
#endif
    }

#if !BROWSER
    private static async Task Reply(int id, string[] fields)
    {
        string value;
        try
        {
            value = fields[1] == "sample" ? Sample() :
                await Send(id, fields[1], fields[2], Encoding.UTF8.GetString(Convert.FromBase64String(fields[3])));
        }
        catch { value = "error"; }
        Console.WriteLine($"{id}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(value))}");
    }
#else
    [JSExport]
#endif
    public static string Sample()
    {
        GC.Collect();
        GC.GetTotalMemory(true);
        var previous = sentinel?.IsAlive == true ? 1 : 0;
        sentinel = new WeakReference(new object());
        lock (tags)
        {
            var live = tags.Select(k => $"{k.Key}={k.Value.Count(w => w.IsAlive)}");
            string extra = "";
#if EDGE_CONTROLS
            if (scheduler is not null) extra = $"owners={scheduler.ActiveCount},";
            if (trace is not null)
                extra += $"lateFirst={Witness.Late[0]},latePoll={Witness.Late[1]},lateDelete={Witness.Late[2]},lateSend={Witness.Late[3]},";
            if (tags.ContainsKey("ownerA") || tags.ContainsKey("ownerB"))
                extra += $"lateA={Witness.LateA},lateB={Witness.LateB},slots={tokens.Count},";
#endif
            return extra + $"starts={starts},stops={stops},opened={Stamp.Created},closed={Closed},disposed={Stamp.Released},active={active.Count},sentinel={previous}," + string.Join(",", live);
        }
    }

#if BROWSER
    [JSExport]
#endif
    public static void Abort(int id)
    {
        if (active.TryGetValue(id, out var cts)) cts.Cancel();
#if EDGE_CONTROLS
        scheduler?.Cancel(id.ToString());
#endif
    }

#if BROWSER
    [JSExport]
#endif
    public static async Task<string> Send(int id, string method, string target, string body)
    {
        using var cts = new CancellationTokenSource();
        if (!active.TryAdd(id, cts)) throw new InvalidOperationException();
        try
        {
#if EDGE_CONTROLS
            if (scheduler is not null)
            {
                string key = id.ToString();
                Witness? witness = null;
                scheduler.Start(key, token =>
                {
                    if (trace is null) return Dispatch(key, method, target, body, token);
                    var owner = SynchronizationContext.Current!;
                    witness = Observe(owner, method, target);
                    try
                    {
                        SynchronizationContext.SetSynchronizationContext(witness);
                        return Dispatch(key, method, target, body, token);
                    }
                    finally { SynchronizationContext.SetSynchronizationContext(owner); }
                });
                try
                {
                    while (true)
                    {
                        if (scheduler.Tick(key) is { } result) return result;
                        await Task.Delay(1);
                    }
                }
                finally { if (witness is not null) witness.Retired = true; }
            }
#endif
            return await Dispatch(id.ToString(), method, target, body, cts.Token);
        }
        catch (OperationCanceledException) when (cts.IsCancellationRequested) { return "aborted"; }
        finally { active.TryRemove(id, out _); }
    }

    private static async Task<string> Dispatch(string id, string method, string target, string body, CancellationToken token)
    {
#if EDGE_CONTROLS
        if (server is not null)
        {
            int split = target.IndexOf('?');
            var path = split < 0 ? target : target[..split];
            var query = split < 0 ? "" : target[split..];
            var request = new FetchRequest(1, method, "http", target, "", path, query,
                new() { ["Host"] = ["localhost"] }, Encoding.UTF8.GetBytes(body), method == "POST");
            var reply = await server.DispatchAsync(id, request, token);
            return $"{reply.Status}\n{Encoding.UTF8.GetString(reply.Body)}";
        }
#endif
        using var message = new HttpRequestMessage(new HttpMethod(method), target);
        if (method == "POST") message.Content = new StringContent(body);
        using var response = await client.SendAsync(message, token);
        return $"{(int)response.StatusCode}\n{await response.Content.ReadAsStringAsync(token)}";
    }
}

[System.Text.Json.Serialization.JsonSerializable(typeof(string))]
internal partial class WireJson : System.Text.Json.Serialization.JsonSerializerContext;
