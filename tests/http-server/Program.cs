using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Metadata;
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

// Exercise the real metadata-to-model-binding path. Reject before the handler
// has a chance to perform any work, even without a Content-Length header.
static async Task CheckEndpointLimits()
{
    var server = new FetchServer(maxRequestBytes: 16);
    var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
    builder.Services.AddRouting();
    builder.Services.AddSingleton<IServer>(server);
    var disposed = new List<string>();
    builder.Services.AddScoped(_ => new AsyncScope(disposed));
    await using var app = builder.Build();
    app.Use((http, next) =>
    {
        http.RequestServices.GetRequiredService<AsyncScope>();
        return next(http);
    });
    int calls = 0;
    IResult Save(Input input)
    {
        calls++;
        return Results.NoContent();
    }
    app.MapPost("/small", Save).WithMetadata(new RequestLimit(8));
    app.MapPost("/unlimited", Save).WithMetadata(new RequestLimit(null));
    await app.StartAsync();
    async Task Post(string path, byte[] body, bool declared, int expected)
    {
        var request = new FetchRequest(1, "POST", "https", path, "", path, "",
            new() { ["Content-Type"] = ["application/json"] }, body, true);
        if (declared) request.Headers["Content-Length"] = [body.Length.ToString()];
        int before = calls;
        disposed.Clear();
        var reply = await server.DispatchAsync("model", request, default);
        Check(disposed.Count == (body.Length <= 16 ? 1 : 0), "Request limit scope disposal");
        Check(reply.Status == expected && calls == before + (expected == 204 ? 1 : 0),
            $"{path} with {body.Length} bytes, declared={declared}: expected {expected}, got {reply.Status}");
    }
    foreach (bool declared in new[] { true, false })
    {
        await Post("/small", "{\"id\":12}"u8.ToArray(), declared, 413);
        await Post("/small", "{\"id\":1}"u8.ToArray(), declared, 204);
        await Post("/unlimited", "{\"id\":12}"u8.ToArray(), declared, 204);
        await Post("/unlimited", "{\"id\":1234567890}"u8.ToArray(), declared, 413);
    }
    await app.StopAsync();
}

await CheckEndpointLimits();
var events = new List<string>();
var server = new FetchServer(maxRequestBytes: 4, maxResponseBytes: 8, maxHeaderBytes: 128, maxHeaderCount: 6,
    onAbort: id => events.Add("abort-" + id));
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

// Microsoft's CustomAuthorizationFailureResponse sample writes the forbidden
// body from OnStarting, after the authorization handler has selected its status.
var forbidden = await Run(http =>
{
    var response = http.Response;
    response.StatusCode = 403;
    response.OnStarting(() =>
    {
        Check(!response.HasStarted, "Nested flush committed metadata");
        response.Headers["X-Result"] = "denied";
        events.Add("headers");
        return Task.CompletedTask;
    });
    response.OnStarting(async () =>
    {
        await Task.Yield();
        await response.BodyWriter.WriteAsync("denied"u8.ToArray());
        await Throws<InvalidOperationException>(() => response.StartAsync());
        events.Add("body");
    });
    return Task.CompletedTask;
});
Check(forbidden.Status == 403 && forbidden.Headers["X-Result"].Single() == "denied" &&
    forbidden.Body.SequenceEqual("denied"u8.ToArray()) &&
    events.SequenceEqual(["body", "headers", "async-dispose", "sync-dispose"]), "OnStarting body write");

await Throws<InvalidOperationException>(() => Run(http =>
{
    http.Response.OnStarting(async () =>
    {
        await http.Response.BodyWriter.WriteAsync("prefix"u8.ToArray());
        await Throws<InvalidOperationException>(() => http.Response.BodyWriter.WriteAsync(request.Body).AsTask());
    });
    return Task.CompletedTask;
}));
await Throws<OperationCanceledException>(() => Run(http =>
{
    http.Response.OnStarting(() => http.Response.BodyWriter.FlushAsync(new CancellationToken(true)).AsTask());
    return Task.CompletedTask;
}));
await Throws<IOException>(() => Run(http =>
{
    http.Response.OnStarting(async () =>
    {
        await http.Response.BodyWriter.WriteAsync(request.Body);
        throw new IOException("Failed after nested flush");
    });
    return Task.CompletedTask;
}));

var empty = request with { Headers = new(), Body = [], CanHaveBody = false };
await Run(async http =>
{
    var body = http.Request.Body;
    var size = http.Features.GetRequiredFeature<IHttpMaxRequestBodySizeFeature>();
    Check(!size.IsReadOnly && size.MaxRequestBodySize == 4 && !body.CanSeek, "Initial body features");
    await Throws<ArgumentOutOfRangeException>(() => { size.MaxRequestBodySize = -1; return Task.CompletedTask; });
    await Throws<InvalidOperationException>(() => { body.ReadByte(); return Task.CompletedTask; });
    size.MaxRequestBodySize = null;
    var reader = http.Request.BodyReader;
    Check(!size.IsReadOnly, "Creating a reader should not lock the limit");
    var first = await reader.ReadAsync();
    Check(first.Buffer.Length == 4 && size.IsReadOnly, "First pipe read locks the limit");
    reader.AdvanceTo(first.Buffer.End);
    await Throws<InvalidOperationException>(() => { size.MaxRequestBodySize = 4; return Task.CompletedTask; });
});
var rejectedBody = await Run(async http =>
{
    var size = http.Features.GetRequiredFeature<IHttpMaxRequestBodySizeFeature>();
    size.MaxRequestBodySize = 0;
    int read = await http.Request.Body.ReadAsync(new byte[1], 0, 1);
    throw new Exception($"Raw read exposed {read} bytes above the configured limit");
});
Check(rejectedBody.Status == 413 && rejectedBody.Body.Length == 0, "Unhandled raw body size failure");
await Run(async http =>
{
    http.Features.GetRequiredFeature<IHttpMaxRequestBodySizeFeature>().MaxRequestBodySize = 0;
    Check(await http.Request.Body.ReadAsync(new byte[1]) == 0, "Empty input at zero limit");
}, empty);
await Run(async http =>
{
    var body = http.Request.Body;
    await Throws<OperationCanceledException>(() => body.ReadAsync(new byte[1], new CancellationToken(true)).AsTask());
    http.Request.EnableBuffering(bufferThreshold: 4, bufferLimit: 4);
    await http.Request.Body.CopyToAsync(Stream.Null);
    http.Request.Body.Position = 0;
    var bytes = new byte[4];
    await http.Request.Body.ReadExactlyAsync(bytes);
    Check(bytes.SequenceEqual(request.Body), "Explicit buffering should allow rewind");
});
await Run(async http =>
{
    http.Request.EnableBuffering(bufferThreshold: 4, bufferLimit: 3);
    await Throws<IOException>(() => http.Request.Body.CopyToAsync(Stream.Null));
});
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

foreach (string phase in new[] { "before", "after", "read", "starting", "completed" })
{
    var aborted = await Run(async http =>
    {
        var token = http.RequestAborted;
        http.Response.Headers["X-Private"] = "hidden";
        http.Response.OnCompleted(() => { events.Add("finished"); return Task.CompletedTask; });
        if (phase == "starting") http.Response.OnStarting(() => { http.Abort(); return Task.CompletedTask; });
        if (phase == "completed") http.Response.OnCompleted(() => { http.Abort(); return Task.CompletedTask; });
        if (phase == "before" || phase == "read") http.Abort();
        if (phase == "read")
        {
            await http.Request.Body.ReadExactlyAsync(new byte[4], token);
            throw new Exception("Aborted read succeeded");
        }
        await http.Response.Body.WriteAsync(request.Body);
        if (phase == "after") http.Abort();
        if (phase != "completed")
        {
            Check(token.IsCancellationRequested, "Abort must cancel the original request token");
            http.RequestAborted = CancellationToken.None;
            http.Abort();
        }
    });
    Check(aborted.Status == 499 && aborted.Body.Length == 0 && aborted.Headers.Count == 0, $"Leaked reply at {phase}");
    Check(events.SequenceEqual(["abort-request-id", "finished", "async-dispose", "sync-dispose"]),
        $"Abort notification or cleanup at {phase}");
}
Check((await Run(_ => Task.CompletedTask)).Status == 200, "Recovery after application abort");

using (var cancel = new CancellationTokenSource())
{
    await Throws<OperationCanceledException>(() => Run(async http =>
    {
        await Task.Yield();
        cancel.Cancel();
        http.RequestAborted.ThrowIfCancellationRequested();
    }, token: cancel.Token));
    Check(!events.Contains("abort-request-id"), "A host disconnect echoed an application abort");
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
await HeaderTests.Run();
await ResponseBudgetTests.RunAsync();
await AggregateTests.RunAsync();
Console.WriteLine("PASS managed Fetch v1 bytes, limits, lifecycle, exceptions, cleanup and recovery");

sealed record Input(int Id);
sealed record RequestLimit(long? MaxRequestBodySize) : IRequestSizeLimitMetadata;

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
