using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

public static class BoundaryProbe
{
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddHelloApi();
        builder.Services.AddScoped<ProbeScope>();
    }

    public static void Map(WebApplication app)
    {
        app.MapGet("/last", () => Results.Text("healthy"));
        app.MapGet("/prime/{ms:int}", (int ms) =>
        {
            using var source = new CancellationTokenSource(ms);
            return Results.Text("primed");
        });
        app.MapGet("/delay/{ms:int}", async (int ms, HttpContext http) =>
        {
            await Task.Delay(ms, http.RequestAborted);
            return Results.Text("waited");
        });
        app.MapGet("/cancel/{ms:int}", async (int ms, HttpContext http) =>
        {
            using var source = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            source.CancelAfter(ms);
            try { await Task.Delay(Timeout.InfiniteTimeSpan, source.Token); }
            catch (OperationCanceledException)
            {
                return Results.Text(http.RequestAborted.IsCancellationRequested ? "host" : "managed");
            }
            return Results.Text("unexpected");
        });

        app.MapGet("/states", () => Results.Text(ProbeScope.Snapshot()));
        app.MapGet("/timed/{key}/{kind}/{ms:int}", async (string key, string kind, int ms, HttpContext http) =>
        {
            var scope = http.RequestServices.GetRequiredService<ProbeScope>();
            var identity = http.TraceIdentifier;
            var token = http.RequestAborted;
            Current.Value = key;
            var pending = Wait(kind, ms, token);
            // Announce the request only after the timer is armed. The TCP reset
            // waits for this signal instead of guessing when the handler runs.
            scope.Start(key);
            var outcome = "done";
            try { await pending; }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { outcome = "aborted"; }
            if (Current.Value != key || identity != http.TraceIdentifier ||
                scope != http.RequestServices.GetRequiredService<ProbeScope>())
                throw new InvalidOperationException("Request identity changed");
            scope.Finish(outcome);
            return Results.Text($"{key}/{kind}/{scope.Id}");
        });
    }

    private static readonly AsyncLocal<string?> Current = new();

    private static async Task Wait(string kind, int ms, CancellationToken token)
    {
        switch (kind)
        {
            case "disposed":
                new CancellationTokenSource(35).Dispose();
                goto case "delay";
            case "delay":
                await Task.Delay(ms, token);
                return;
            case "cancel":
                using (var source = CancellationTokenSource.CreateLinkedTokenSource(token))
                {
                    source.CancelAfter(ms);
                    try { await Task.Delay(Timeout.Infinite, source.Token); }
                    catch (OperationCanceledException) when (source.IsCancellationRequested && !token.IsCancellationRequested)
                    {
                        return;
                    }
                }
                break;
            case "periodic":
                using (var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(ms)))
                {
                    if (await timer.WaitForNextTickAsync(token) && await timer.WaitForNextTickAsync(token))
                        return;
                }
                break;
            case "wait":
                try { await Task.Delay(Timeout.Infinite).WaitAsync(TimeSpan.FromMilliseconds(ms), token); }
                catch (TimeoutException) { return; }
                break;
        }
        throw new InvalidOperationException("Unexpected timer outcome");
    }

    // One finite workload per process. Retain only scalar lifecycle observations.
    private sealed class ProbeScope : IAsyncDisposable
    {
        private sealed class Observation(int id)
        {
            public int Id { get; } = id;
            public string State = "pending";
            public int Disposed;
        }

        private static readonly Dictionary<string, Observation> Entries = new();
        private static int next, peak;
        private readonly Observation observation = new(Interlocked.Increment(ref next));
        public int Id => observation.Id;

        public void Start(string key)
        {
            lock (Entries)
            {
                Entries.Add(key, observation);
                peak = Math.Max(peak, Entries.Values.Count(item => item.State == "pending"));
            }
        }

        public void Finish(string outcome) { lock (Entries) observation.State = outcome; }
        public ValueTask DisposeAsync()
        {
            lock (Entries) observation.Disposed++;
            return ValueTask.CompletedTask;
        }

        public static string Snapshot()
        {
            lock (Entries)
                return peak + "\n" + string.Join("\n", Entries.Select(p =>
                    $"{p.Key} {p.Value.Id} {p.Value.State} {p.Value.Disposed}"));
        }
    }
}
