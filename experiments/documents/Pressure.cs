using DocumentCheck;
using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

// Opt-in, single-wave Worker fixture. Only the disposable Worker launcher maps these extra routes.
internal static class Pressure
{
    private const int Upload = 65536, Reply = 262144;

    internal static void Map(WebApplication app)
    {
        Documents.Map(app);
        var budget = ((FetchServer)app.Services.GetRequiredService<IServer>()).ResponseBuffers;
        var loaded = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var full = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int active = 0, completed = 0;
        var group = app.MapGroup("/pressure").RequireAuthorization();
        group.MapGet("/stats", (HttpContext http) =>
        {
            var h = budget.HighWater;
            var c = budget.Current;
            return http.Response.WriteAsync(FormattableString.Invariant(
                $"{active} {completed} {budget.Live} {budget.Peak} {budget.Rejected} {budget.Abandoned} {h.Body} {h.Scratch} {h.Snapshot} {h.Transfer} {GC.GetTotalMemory(false)} {budget.Limit} {budget.SmallReserve} {c.Body} {c.Scratch} {c.Snapshot} {c.Transfer}"));
        });
        group.MapPost("/collect", (HttpContext http) =>
        {
            // Terminal diagnostic only. Never force a collection during the workload.
            GC.Collect();
            return Task.CompletedTask;
        });
        group.MapGet("/exact", (HttpContext http) =>
        {
            var writer = http.Response.BodyWriter;
            writer.GetSpan(1024)[..1024].Fill((byte)'x');
            writer.Advance(1024);
            return Task.CompletedTask;
        });
        group.MapGet("/larger", (HttpContext http) =>
            Results.Text(new string('x', 1025)).ExecuteAsync(http));
        group.MapGet("/limit", (HttpContext http) =>
            Results.Text(new string('x', Reply)).ExecuteAsync(http));
        group.MapGet("/overflow", (HttpContext http) =>
            Results.Text(new string('x', Reply + 1)).ExecuteAsync(http));
        group.MapGet("/loaded", (HttpContext http) => loaded.Task.WaitAsync(http.RequestAborted));
        group.MapGet("/full", (HttpContext http) => full.Task.WaitAsync(http.RequestAborted));
        group.MapPost("/release", (HttpContext http) =>
        {
            release.TrySetResult();
            return Task.CompletedTask;
        });
        group.MapPost("/upload/{id:int}", async (HttpContext http) =>
        {
            // Validate every byte against the verifier's identity and this request's slot.
            var id = int.Parse((string)http.Request.RouteValues["id"]!);
            var expected = (byte)((http.User.Identity!.Name == "editor" ? 'A' : 'a') + id);
            if (id is < 0 or > 15 || http.Request.ContentLength != Upload)
                throw new InvalidOperationException();
            var data = new byte[Upload];
            await http.Request.Body.ReadExactlyAsync(data, http.RequestAborted);
            if (data.AsSpan().ContainsAnyExcept(expected)) throw new InvalidOperationException();

            var writer = http.Response.BodyWriter;
            if (id == 15)
            {
                // Commit a prefix before asking for growth. A denial must suppress both.
                http.Response.Headers["X-Document-Probe"] = "prefix";
                await http.Response.WriteAsync(((char)expected).ToString());
                try
                {
                    writer.GetSpan(Reply - 1)[..(Reply - 1)].Fill(expected);
                    writer.Advance(Reply - 1);
                }
                catch (InvalidOperationException) { } // Cannot un-fault the writer.
                return;
            }

            writer.GetSpan(Reply).Fill(expected);
            writer.Advance(0);
            var scratch = writer.GetMemory(786432);
            scratch.Span.Fill(expected);
            active++;
            if (active == 12) loaded.TrySetResult();
            if (active == 15) full.TrySetResult();
            try
            {
                await release.Task.WaitAsync(http.RequestAborted);
                if (data.AsSpan().ContainsAnyExcept(expected) || scratch.Span.ContainsAnyExcept(expected))
                    throw new InvalidOperationException();
                writer.Advance(1);
            }
            finally { active--; completed++; }
        });
    }
}
