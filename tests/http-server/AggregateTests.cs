using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

internal static class AggregateTests
{
    private static void Check(bool ok)
    {
        if (!ok) throw new Exception("Aggregate response budget invariant failed");
    }

    public static async Task RunAsync()
    {
        var budget = new ResponseBufferBudget(4096, 1024);
        var server = new FetchServer(maxResponseBytes: 2048, maxReservationBytes: 8192) { ResponseBuffers = budget };
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.Services.AddSingleton<IServer>(server);
        await using var app = builder.Build();
        Func<HttpContext, Task> action = _ => Task.CompletedTask;
        app.Run(http => action(http));
        await app.StartAsync();
        var request = new FetchRequest(1, "GET", "https", "/", "", "/", "", new(), [], false);
        Task<FetchReply> Run(Func<HttpContext, Task> handle, CancellationToken token = default)
        {
            action = handle;
            return server.DispatchAsync("normal", request, token);
        }
        void Empty() => Check(budget.Live == 0 && budget.Current == (0L, 0L, 0L, 0L));
        static void Rejected(FetchReply response) =>
            Check(response is { Status:503, Body.Length:0, Headers.Count:0 });
        static Task Write(HttpContext http, int size)
        {
            var writer = http.Response.BodyWriter;
            writer.GetSpan(size).Slice(0, size).Fill(42);
            writer.Advance(size);
            return Task.CompletedTask;
        }

        // Old and new arrays together cross the large ceiling, even though
        // final capacity by itself would fit. A caught failure stays terminal.
        bool completed = false;
        Rejected(await Run(http =>
        {
            http.Response.OnCompleted(() => { completed = true; return Task.CompletedTask; });
            http.Response.Headers["X-Private"] = "partial";
            Write(http, 1100);
            try { http.Response.BodyWriter.GetMemory(1); }
            catch (InvalidOperationException) { }
            return Task.CompletedTask;
        }));
        Check(completed && budget.Rejected == 1);
        Empty();
        Rejected(await Run(http => Write(http, 1600))); // Snapshot alone crosses the ceiling.
        Empty();
        var success = await Run(http =>
        {
            var writer = http.Response.BodyWriter;
            writer.GetMemory(3072);
            Check(budget.Current.Scratch == 3072);
            writer.GetMemory(2300);
            Check(budget.Current.Scratch == 2300);
            writer.GetMemory(256);
            Check(budget.Current == (256L, 0L, 0L, 0L));
            writer.Advance(256);
            return Write(http, 256);
        });
        Check(success.Body.Length == 512 && budget.HighWater.Body >= 768);
        Empty();

        // Body and snapshot fit. Transfer must be admitted separately.
        action = http => Write(http, 800);
        Rejected(await server.DispatchForTransferAsync("denied", request, default));
        server.ReleaseTransfer("denied");
        Empty();
        action = http => Write(http, 300);
        var wire = await server.DispatchForTransferAsync("wire", request, default);
        Check(wire.Body.Length == 300 && budget.Current == (0L, 0L, 300L, 1900L));
        server.ReleaseTransfer("wire");
        server.ReleaseTransfer("wire");
        Empty();

        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var held = Run(async http =>
        {
            http.Response.BodyWriter.GetMemory(3072);
            await gate.Task;
            http.Abort();
        });
        Check(budget.Live == 3072);
        Rejected(await Run(http => Write(http, 1025)));
        Rejected(await Run(async http =>
        {
            try { http.Response.BodyWriter.GetMemory(1300); }
            catch (InvalidOperationException) { await http.Response.WriteAsync("Unavailable"); }
        }));
        Rejected(await Run(http =>
        {
            try { http.Response.BodyWriter.GetMemory(1300); }
            finally { http.Response.BodyWriter.Advance(0); }
            return Task.CompletedTask;
        }));
        Check((await Run(http => Write(http, 32))).Status == 200);
        gate.SetResult();
        Check((await held).Status == 499);
        Empty();

        using var cancel = new CancellationTokenSource();
        var pending = Run(async http =>
        {
            http.Response.BodyWriter.GetMemory(3072);
            await Task.Delay(Timeout.Infinite, http.RequestAborted);
        }, cancel.Token);
        cancel.Cancel();
        try { await pending; throw new Exception("Cancellation was ignored"); }
        catch (OperationCanceledException) { }
        Empty();
        foreach (bool late in new[] { false, true })
        {
            try
            {
                await Run(http =>
                {
                    Write(http, 128);
                    if (!late) throw new IOException("early");
                    http.Response.OnCompleted(() => throw new IOException("late"));
                    return Task.CompletedTask;
                });
                throw new Exception("Missing fixture exception");
            }
            catch (IOException) when (!late) { }
            catch (AggregateException) when (late) { }
            Empty();
        }

        // An uncooperative owner is released exactly once on terminal retirement.
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        action = async http =>
        {
            http.Response.BodyWriter.GetMemory(3072);
            await resume.Task;
            http.Abort();
        };
        var siblingGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var heldAction = action;
        var sibling = Run(async http =>
        {
            await siblingGate.Task;
            await Write(http, 1200);
        });
        action = heldAction;
        var stuck = server.DispatchForTransferAsync("retired", request, default);
        server.ReleaseTransfer("retired", true);
        server.ReleaseTransfer("retired", true);
        Check(budget.Live == 3072 && budget.Abandoned == 3072);
        siblingGate.SetResult();
        Rejected(await sibling);
        resume.SetResult();
        Check((await stuck).Status == 499);
        Check(budget.Live == budget.Abandoned && budget.Abandoned == 3072);
        Check(budget.Peak <= budget.Limit && budget.Rejected == 7);
        await app.StopAsync();
        Console.WriteLine("PASS aggregate body, scratch, resize, snapshot, transfer, pressure, cancellation and retirement");
    }
}
