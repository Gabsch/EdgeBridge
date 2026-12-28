using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

public static class BoundaryProbe
{
    private static int created, disposed, executed, completed;
    private static string? file;
    private sealed class Scope : IAsyncDisposable
    {
        public Scope() => Interlocked.Increment(ref created);
        public ValueTask DisposeAsync()
        {
            Interlocked.Increment(ref disposed);
            return ValueTask.CompletedTask;
        }
    }
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddRequestDecompression();
        builder.Services.AddScoped<Scope>();
        builder.Services.Configure<FormOptions>(opts => opts.MemoryBufferThreshold = 4096);
    }

    private static async Task<IResult> Read(HttpRequest req)
    {
        using var buffer = new MemoryStream();
        await req.Body.CopyToAsync(buffer);
        Interlocked.Increment(ref executed);
        return Results.Text($"read {buffer.Length} {buffer.GetBuffer()[0]} {buffer.GetBuffer()[1]} {req.ContentLength} {req.Headers.ContentEncoding}");
    }
    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            if (!HttpMethods.IsPost(http.Request.Method))
            {
                await next();
                return;
            }
            _ = http.RequestServices.GetRequiredService<Scope>();
            http.Response.OnCompleted(() =>
            {
                Interlocked.Increment(ref completed);
                return Task.CompletedTask;
            });
            try { await next(); }
            catch (IOException ex) when (http.Request.Path != "/uncaught")
            {
                http.Response.StatusCode = 422;
                await http.Response.WriteAsync(ex.GetType().Name);
            }
        });
        app.UseWhen(ctx => ctx.Request.Path.Value != "/wire", b => b.UseRequestDecompression());
        app.MapGet("/last", () => Results.Text($"scope {created}/{disposed} completed {completed} executed {executed} temp {(file == null ? "none" : File.Exists(file) ? "leak" : "clean")}"));
        app.MapPost("/wire", Read);
        app.MapPost("/default", Read);
        app.MapPost("/limited", Read).WithMetadata(new Max(32768));
        app.MapPost("/uncaught", Read).WithMetadata(new Max(32768));
        app.MapPost("/json", (Greeting input) =>
        {
            Interlocked.Increment(ref executed);
            return Results.Text("json " + input.Message.Length);
        }).WithMetadata(new Max(32768));
        // Synthetic loopback only. No cookie credentials. This is purely a model-binding test.
        app.MapPost("/upload", async (IFormFile document, HttpRequest req) =>
        {
            using var buffer = new MemoryStream();
            await document.CopyToAsync(buffer);
            var expected = new byte[document.Length];
            using var replay = document.OpenReadStream();
            await replay.ReadExactlyAsync(expected);
            if (!buffer.ToArray().AsSpan().SequenceEqual(expected)) throw new InvalidDataException();
            for (int i = 0; i < expected.Length; i++)
                if (expected[i] != (byte)(i % 251)) throw new InvalidDataException();
            Interlocked.Increment(ref executed);
            return Results.Text($"{document.Name} {document.FileName} {document.Length} {req.Form.Files.Count}");
        }).DisableAntiforgery();
        app.MapPost("/rewind", async (HttpRequest req) =>
        {
            req.EnableBuffering(bufferThreshold: 4096, bufferLimit: 65536);
            var form = await req.ReadFormAsync();
            var stream = (Microsoft.AspNetCore.WebUtilities.FileBufferingReadStream)req.Body;
            file = stream.TempFileName;
            Interlocked.Increment(ref executed);
            return Results.Text($"{form.Files.Single().Length} {(stream.InMemory ? "memory" : File.Exists(file) ? "spill" : "anonymous")}");
        });
    }
    private sealed record Max(long? MaxRequestBodySize) : IRequestSizeLimitMetadata;
}
