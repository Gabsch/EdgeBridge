using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

// Worker-only instrumentation of the same server instance used by the SDK.
internal static class Buffers
{
    private static readonly TaskCompletionSource Ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static int active, completed;

    public static void Map(WebApplication app)
    {
        var budget = ((FetchServer)app.Services.GetRequiredService<IServer>()).ResponseBuffers;
        app.MapGet("/stats", (HttpContext http) =>
        {
            var h = budget.HighWater;
            return http.Response.WriteAsync($"{active} {completed} {budget.Live} {budget.Peak} {budget.Rejected} {budget.Abandoned} {h.Body} {h.Scratch} {h.Snapshot} {h.Transfer}");
        });
        app.MapGet("/ready", async (HttpContext http) =>
        {
            await Ready.Task.WaitAsync(http.RequestAborted);
            await http.Response.WriteAsync("ready");
        });
        app.MapGet("/release", (HttpContext http) => { Release.TrySetResult(); return http.Response.WriteAsync("released"); });
        app.MapGet("/small", (HttpContext http) => http.Response.WriteAsync("small"));
        app.MapGet("/large", async (HttpContext http) =>
        {
            var writer = http.Response.BodyWriter;
            writer.GetSpan(262144).Fill(97);
            writer.Advance(262144);
            await writer.FlushAsync();
        });
        app.MapGet("/excess", async (HttpContext http) =>
        {
            http.Response.Headers["X-Partial"] = "private";
            await http.Response.WriteAsync("partial");
            try { http.Response.BodyWriter.GetMemory(786432); }
            catch (InvalidOperationException) { } // Swallowing the error must not publish the prefix.
        });
        app.MapGet("/hold/{id:int}", async (HttpContext http) =>
        {
            var id = int.Parse((string)http.Request.RouteValues["id"]!);
            var writer = http.Response.BodyWriter;
            writer.GetSpan(262144).Fill((byte)id);
            writer.Advance(0);
            var scratch = writer.GetMemory(786432);
            scratch.Span.Fill((byte)id);
            if (++active == 15) Ready.TrySetResult();
            try
            {
                await Release.Task.WaitAsync(http.RequestAborted);
                if (scratch.Span.ContainsAnyExcept((byte)id)) throw new InvalidOperationException();
                writer.Advance(1);
            }
            finally { active--; completed++; }
        });
    }
}
