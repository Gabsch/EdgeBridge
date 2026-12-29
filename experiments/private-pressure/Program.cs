using EdgeBridge.AspNetCore;
using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

// Disposable single-wave consumer. Each role has a fixed slot. Completion and
// disposal masks catch a duplicate even if another invocation never finished.
WorkerHost.Configure(builder =>
{
    builder.Services.AddRouting();
    builder.Services.AddScoped<ProbeScope>();
    builder.Services.AddEdgeBridgeHttpClient("fixture", new Uri("https://pressure.invalid/"));
}, Wave.Map);

sealed class ProbeScope : IDisposable
{
    internal uint Bit;
    public void Dispose() => Wave.Mark(ref Wave.Disposed, Bit);
}

static class Wave
{
    private static readonly TaskCompletionSource Full = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static uint started, completed, during;
    internal static uint Disposed;
    private static int active, duplicates, canceled, partial, delays, expired, denied;

    internal static void Mark(ref uint mask, uint bit)
    {
        if (bit == 0 || (mask & bit) != 0) duplicates++;
        mask |= bit;
    }

    internal static void Map(WebApplication app)
    {
        var b = ((FetchServer)app.Services.GetRequiredService<IServer>()).ResponseBuffers;
        app.MapGet("/ready", async (HttpContext http) =>
        {
            try { await Full.Task.WaitAsync(TimeSpan.FromSeconds(4), http.RequestAborted); }
            catch (TimeoutException) { http.Response.StatusCode = 408; return; }
            await http.Response.WriteAsync($"{active} {b.Live} {b.Rejected}");
        });
        app.MapGet("/release", () => { Release.TrySetResult(); return Results.Text("ok"); });
        app.MapGet("/stats", (HttpContext http) =>
        {
            // Read before allocating any of the observer's own reply bytes.
            var c = b.Current;
            var h = b.HighWater;
            return http.Response.WriteAsync(FormattableString.Invariant(
                $"{active} {b.Live} {b.Abandoned} {b.Peak} {b.Rejected} {b.Limit} {b.SmallReserve} {c.Body} {c.Scratch} {c.Snapshot} {c.Transfer} {h.Body} {h.Scratch} {h.Snapshot} {h.Transfer} {started} {completed} {Disposed} {duplicates} {during} {canceled} {partial} {delays} {expired} {denied} {typeof(Wave).Module.ModuleVersionId}"));
        });
        app.MapGet("/work/{slot:int}", Run);
    }

    private static async Task Run(int slot, HttpContext http)
    {
        if ((uint)slot >= 32) { http.Response.StatusCode = 400; return; }
        uint bit = 1u << slot;
        if ((started & bit) != 0) { http.Response.StatusCode = 409; return; }
        Mark(ref started, bit);
        http.RequestServices.GetRequiredService<ProbeScope>().Bit = bit;
        http.Response.OnCompleted(() => { Mark(ref completed, bit); return Task.CompletedTask; });
        var token = http.RequestAborted;
        var writer = http.Response.BodyWriter;
        if (slot is >= 9 and <= 23)
        {
            writer.GetSpan(262144).Fill((byte)slot);
            writer.Advance(0);
            var held = writer.GetMemory(786432);
            held.Span.Fill((byte)slot);
            if (++active == 15) Full.TrySetResult();
            try
            {
                await Release.Task.WaitAsync(TimeSpan.FromSeconds(7), token);
                if (held.Span.ContainsAnyExcept((byte)slot)) throw new InvalidDataException();
                writer.Advance(1);
            }
            catch (TimeoutException) { expired++; http.Response.StatusCode = 408; }
            finally { active--; }
            return;
        }
        if (slot is >= 24 and <= 28 && active == 15) Mark(ref during, bit);
        if (slot == 24)
        {
            http.Response.Headers["X-Partial"] = "must-disappear";
            await http.Response.WriteAsync("private prefix");
            try { writer.GetMemory(786432); }
            catch (InvalidOperationException) { denied++; }
            return;
        }
        if (slot == 29)
        {
            writer.GetSpan(262144).Fill(91);
            writer.Advance(262144);
            return;
        }

        using var client = http.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient("fixture");
        var mode = slot switch { 26 => "headers", 27 => "body", 28 => "fault", _ => "ok" };
        if (slot == 25)
        {
            await Task.Delay(20, token);
            delays++;
        }
        try
        {
            var pending = client.GetAsync($"{mode}/{slot}", HttpCompletionOption.ResponseHeadersRead, token);
            if (slot == 26) await AbortPending(http, pending);
            using var reply = await pending;
            if (reply.Headers.GetValues("X-Probe").Single() != $"{mode}/{slot}")
                throw new InvalidDataException();
            if (slot == 27)
            {
                reply.EnsureSuccessStatusCode();
                using var stream = await reply.Content.ReadAsStreamAsync(token);
                var buf = new byte[8];
                if (await stream.ReadAsync(buf, token) != 1 || buf[0] != 80)
                    throw new InvalidDataException();
                partial++;
                var read = stream.ReadAsync(buf, token).AsTask();
                await AbortPending(http, read);
                await read;
                throw new InvalidDataException();
            }
            var value = await reply.Content.ReadAsStringAsync(token);
            if (slot == 28 && (int)reply.StatusCode == 503 && value == "unavailable")
            {
                http.Response.StatusCode = 502;
                await http.Response.WriteAsync("dependency");
                return;
            }
            if (!reply.IsSuccessStatusCode || value != $"bound-{slot}") throw new InvalidDataException();
            await http.Response.WriteAsync(value);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested && slot is 26 or 27)
        {
            canceled |= 1 << (slot - 26);
            throw;
        }
    }

    // Application-initiated owner cancellation. The JS observer separately checks
    // that the binding really was called and its signal was aborted in each phase.
    private static async Task AbortPending(HttpContext http, Task pending)
    {
        http.Response.Headers["X-Partial"] = "aborted";
        await http.Response.WriteAsync("private prefix");
        await Task.Delay(80, http.RequestAborted);
        if (pending.IsCompleted) throw new InvalidDataException();
        http.Abort();
    }
}
