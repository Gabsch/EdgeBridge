using System.Diagnostics.Metrics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;

namespace HubCheck;

// One fresh process per trial. Never retain a connection, service or HTTP owner.
public static class Expiry
{
    private static readonly MeterListener meter = new();
    private static readonly HashSet<string> first = new(StringComparer.Ordinal);
    private static readonly WeakReference?[] connections = new WeakReference?[7];
    private static readonly WeakReference?[] owners = new WeakReference?[7];
    private static int starts, stops, leases;
    private static Action<int, int>? changed;
    private static bool detach;

    public static bool ConfigureWorker(string mode, Action<int, int> observe)
    {
        if (mode is not ("wrapped" or "first" or "stock-first")) throw new InvalidOperationException();
        detach = mode != "wrapped";
        changed = observe;
        return mode != "stock-first";
    }

    internal static void Track(HubCallerContext context, int id)
    {
        var connection = context.Features.Get<IConnectionIdFeature>() as ConnectionContext
            ?? throw new InvalidOperationException("Connection feature missing.");
        connections[id - 1] = new WeakReference(connection);
    }

    private static int Alive(WeakReference?[] targets)
    {
        int mask = 0;
        for (int i = 0; i < targets.Length; i++)
            if (targets[i]?.IsAlive is true) mask |= 1 << i;
        return mask;
    }

    internal static string Sample() => FormattableString.Invariant(
        $",{starts},{stops},{Alive(connections)},{Alive(owners)},{first.Count}");

    internal static void Map(WebApplication app)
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
            changed?.Invoke(starts, stops);
        });
        meter.Start();
        app.Use(async (http, next) =>
        {
            if (http.Request.Path != "/probe" || !HttpMethods.IsGet(http.Request.Method))
            {
                await next(http);
                return;
            }
            var tokens = http.Request.Query["id"];
            if (tokens.Count != 1 || string.IsNullOrEmpty(tokens[0])) throw new InvalidOperationException();
            var owner = SynchronizationContext.Current;
            bool clear;
            lock (first)
            {
                // Keep up to seven IDs until process exit so the stale-token
                // rejection check cannot be classified as another first poll.
                if (first.Add(tokens[0]!))
                {
                    if (first.Count > owners.Length) throw new InvalidOperationException();
                    if (changed is not null)
                        owners[first.Count - 1] = new WeakReference(owner ?? throw new InvalidOperationException());
                    clear = detach;
                }
                else clear = false;
            }
            if (!clear) { await next(http); return; }
            Task pending;
            try
            {
                SynchronizationContext.SetSynchronizationContext(null);
                pending = next(http);
            }
            finally { SynchronizationContext.SetSynchronizationContext(owner); }
            await pending;
        });

        // A single, fresh HTTP invocation supplies ordinary managed turns.
        // This is neither a background alarm nor a change to the dispatcher.
        app.MapPost("/lease", async (HttpContext http) =>
        {
            if (Interlocked.Increment(ref leases) != 1) return Results.StatusCode(409);
            var exchange = http.RequestServices.GetRequiredService<IExchange>();
            string? result = null;
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            budget.CancelAfter(http.Request.Query.ContainsKey("short") ? 120 : 3000);
            try
            {
                result = await exchange.Read(budget.Token);
                while (Volatile.Read(ref stops) != 1 || Volatile.Read(ref ConnectionStamp.Released) != 1)
                    await Task.Delay(20, budget.Token);
                return Results.Text(result);
            }
            catch (OperationCanceledException) when (!http.RequestAborted.IsCancellationRequested)
            {
                return Results.Text(result ?? "binding-timeout", statusCode: 408);
            }
        });
    }
}
