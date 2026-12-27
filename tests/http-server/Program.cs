using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;

static void Check(bool value, string message)
{
    if (!value) throw new Exception(message);
}

static async Task Throws<T>(Func<Task> run) where T : Exception
{
    try { await run(); }
    catch (T) { return; }
    throw new Exception($"Expected {typeof(T).Name}");
}

var events = new List<string>();
var server = new FetchServer(maxRequestBytes: 4, maxResponseBytes: 8, maxHeaderBytes: 128, maxHeaderCount: 6);
var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
builder.Services.AddSingleton<IServer>(server);
builder.Services.AddScoped(_ => new SyncScope(events));
builder.Services.AddScoped(_ => new AsyncScope(events));
await using var app = builder.Build();
Func<HttpContext, Task> handle = _ => Task.CompletedTask;
app.Run(http =>
{
    http.RequestServices.GetRequiredService<SyncScope>();
    http.RequestServices.GetRequiredService<AsyncScope>();
    return handle(http);
});
await app.StartAsync();
var request = new FetchRequest(1, "POST", "https", "/base/%7C?p=1&p=2", "/base", "/|", "?p=1&p=2",
    new() { ["x-list"] = ["one", "two"], ["content-length"] = ["4"] }, [0, 255, 7, 42], true);

async Task<FetchReply> Run(Func<HttpContext, Task> action, FetchRequest? input = null,
    CancellationToken token = default)
{
    events.Clear();
    handle = action;
    try
    {
        return await server.DispatchAsync("request-id", input ?? request, token);
    }
    finally
    {
        Check(events.TakeLast(2).SequenceEqual(["async-dispose", "sync-dispose"]), "DI disposal order");
        Check(events.Count(e => e.EndsWith("-dispose")) == 2, "DI disposal count");
    }
}

var reply = await Run(async http =>
{
    var req = http.Request;
    Check(req.PathBase == "/base" && req.Path == "/|" && req.Scheme == "https", "Path or scheme");
    Check(req.Query["p"].SequenceEqual(["1", "2"]) && req.Headers["X-List"].SequenceEqual(["one", "two"]), "Values");
    Check(http.Features.Get<IHttpRequestFeature>()!.RawTarget == request.RawTarget, "Raw target");
    Check(http.Features.Get<IHttpRequestBodyDetectionFeature>()!.CanHaveBody && req.ContentLength == 4, "Detection");
    var bytes = new byte[4];
    await req.Body.ReadExactlyAsync(bytes);
    Check(bytes.SequenceEqual(request.Body), "Request bytes");
    var res = http.Response;
    Check(!res.HasStarted, "Premature start");
    res.OnStarting(() => { events.Add("first"); res.Headers.Append("Set-Cookie", "a=1"); return Task.CompletedTask; });
    res.OnStarting(async () =>
    {
        await Task.Yield();
        Check(!res.HasStarted, "Already started during OnStarting");
        events.Add("second");
        res.StatusCode = 201;
        res.Headers.Append("Set-Cookie", "b=2");
    });
    res.OnCompleted(() => { events.Add("third"); return Task.CompletedTask; });
    res.OnCompleted(async () => { await Task.Yield(); events.Add("fourth"); });
    await res.Body.WriteAsync(bytes);
    Check(res.HasStarted && res.Headers.IsReadOnly, "Headers not committed on write");
    await Throws<InvalidOperationException>(() => { res.StatusCode = 202; return Task.CompletedTask; });
    await Throws<InvalidOperationException>(() => { res.Headers["X-Late"] = "value"; return Task.CompletedTask; });
    await Throws<InvalidOperationException>(() => { res.OnStarting(() => Task.CompletedTask); return Task.CompletedTask; });
    await res.StartAsync();
    await res.BodyWriter.WriteAsync(bytes);
    await res.CompleteAsync();
});
Check(reply.Version == 1 && reply.Status == 201 && reply.Body.SequenceEqual(request.Body.Concat(request.Body)), "Reply bytes");
Check(reply.Headers["Set-Cookie"].SequenceEqual(["b=2", "a=1"]), "Separate cookies");
Check(events.SequenceEqual(["second", "first", "fourth", "third", "async-dispose", "sync-dispose"]), "Callback ordering");

var empty = request with { Headers = new(), Body = [], CanHaveBody = false };
var noBody = await Run(http =>
{
    Check(!http.Features.Get<IHttpRequestBodyDetectionFeature>()!.CanHaveBody, "Empty POST");
    http.Response.OnStarting(() => { http.Response.StatusCode = 204; return Task.CompletedTask; });
    return Task.CompletedTask;
}, empty);
Check(noBody.Status == 204 && noBody.Body.Length == 0, "Empty response");
var head = await Run(async http =>
{
    await http.Response.StartAsync();
    Check(http.Response.HasStarted, "Explicit start");
    await http.Response.BodyWriter.WriteAsync(request.Body);
}, empty with { Method = "HEAD" });
Check(head.Body.Length == 0, "HEAD payload");
var flushed = await Run(async http =>
{
    var writer = http.Response.BodyWriter;
    request.Body.CopyTo(writer.GetMemory(4));
    writer.Advance(4);
    await writer.FlushAsync();
    Check(http.Response.HasStarted && writer.UnflushedBytes == 0, "PipeWriter flush");
});
Check(flushed.Body.SequenceEqual(request.Body), "PipeWriter data");

using (var cancel = new CancellationTokenSource())
{
    await Throws<OperationCanceledException>(() => Run(async http =>
    {
        await Task.Yield();
        cancel.Cancel();
        http.RequestAborted.ThrowIfCancellationRequested();
    }, token: cancel.Token));
}
await Throws<IOException>(() => Run(_ => throw new IOException("Application failure")));
await Throws<IOException>(() => Run(async http =>
{
    await http.Response.StartAsync();
    throw new IOException("Failure after response start");
}));
await Throws<IOException>(() => Run(http =>
{
    http.Response.OnStarting(() => throw new IOException("Failed start"));
    return Task.CompletedTask;
}));
await Throws<AggregateException>(() => Run(http =>
{
    http.Response.OnCompleted(() => { events.Add("survived"); return Task.CompletedTask; });
    http.Response.OnCompleted(() => throw new IOException("Failed completion"));
    return Task.CompletedTask;
}));
Check(events.Contains("survived"), "Failed completion skipped earlier callback");

foreach (bool asynchronous in new[] { false, true })
{
    var fault = new IOException("Incomplete response");
    try
    {
        await Run(async http =>
        {
            http.Response.OnCompleted(() => { events.Add("finished"); return Task.CompletedTask; });
            var writer = http.Response.BodyWriter;
            await writer.WriteAsync(request.Body);
            if (asynchronous) await writer.CompleteAsync(fault);
            else writer.Complete(fault);
            events.Add("returned");
        });
        throw new Exception("A faulted writer published a partial response");
    }
    catch (IOException error) when (ReferenceEquals(error, fault)) { }
    Check(events.SequenceEqual(["returned", "finished", "async-dispose", "sync-dispose"]),
        "Faulted writer must run completion callbacks and dispose each scope once");
}

await Throws<InvalidOperationException>(() => Run(async http =>
{
    await http.Response.Body.WriteAsync(new byte[8]);
    await http.Response.Body.WriteAsync(new byte[1]);
}));
await Throws<InvalidOperationException>(() => Run(http =>
{
    http.Response.BodyWriter.GetMemory(9);
    return Task.CompletedTask;
}));
await Throws<InvalidOperationException>(() => Run(http =>
{
    http.Response.Headers["X-Excess"] = new string('x', 129);
    return Task.CompletedTask;
}));
await Throws<InvalidOperationException>(() => Run(http =>
{
    http.Response.ContentLength = 1;
    return Task.CompletedTask;
}));
await Throws<NotSupportedException>(() => Run(http =>
{
    http.Features.Get<IHttpResponseBodyFeature>()!.DisableBuffering();
    return Task.CompletedTask;
}));
events.Clear();
async Task Reject(FetchRequest invalid, int expected)
{
    var result = await server.DispatchAsync("rejected", invalid, default);
    Check(result.Status == expected && events.Count == 0, $"Expected rejection {expected} before dispatch");
}
await Reject(request with { Body = new byte[5] }, 413);
await Reject(request with { Headers = new() { ["Content-Length"] = ["5"] } }, 413);
await Reject(request with { Headers = new() { ["Content-Length"] = ["2"] } }, 400);
await Reject(request with { Headers = new() { ["X"] = [new string('x', 128)] } }, 431);
await Reject(request with { Headers = new() { ["X"] = ["a","b","c","d","e","f","g"] } }, 431);
await Throws<NotSupportedException>(() => server.DispatchAsync("v2", request with { Version = 2 }, default));
await Throws<OperationCanceledException>(() => server.DispatchAsync("aborted", request, new CancellationToken(true)));
await Run(_ => Task.CompletedTask);
await app.StopAsync();
Console.WriteLine("PASS managed Fetch v1 bytes, limits, lifecycle, exceptions, cleanup and recovery");

sealed class SyncScope(List<string> events) : IDisposable
{
    public void Dispose() => events.Add("sync-dispose");
}
sealed class AsyncScope(List<string> events) : IAsyncDisposable
{
    public async ValueTask DisposeAsync()
    {
        await Task.Yield();
        events.Add("async-dispose");
    }
}
