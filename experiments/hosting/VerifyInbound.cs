using System.Collections.Concurrent;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

// This application and its temp directory exist only for the loopback test.
public static class BoundaryProbe
{
    private const int Threshold = 4096, Limit = 65536, PauseAt = 16384;
    private static readonly byte[] Prefix =
        "--EdgeBoundary\r\nContent-Disposition: form-data; name=\"document\"; filename=\"synthetic.bin\"\r\nContent-Type: application/octet-stream\r\n\r\n"u8.ToArray();
    private static readonly byte[] Suffix = "\r\n--EdgeBoundary--\r\n"u8.ToArray();
    private static readonly ConcurrentDictionary<int, Gate> Held = new();
    private static string storage = "";
    private static int created, disposed, completed, executed, aborted;

    private sealed record Max(long? MaxRequestBodySize) : IRequestSizeLimitMetadata;
    private sealed record Gate(int Buffer, long FileBytes, TaskCompletionSource Signal);
    private sealed class Scope : IAsyncDisposable
    {
        public readonly long Start = GC.GetTotalAllocatedBytes(precise: true);
        public Scope() => Interlocked.Increment(ref created);
        public ValueTask DisposeAsync()
        {
            Interlocked.Increment(ref disposed);
            return ValueTask.CompletedTask;
        }
    }

    public static void Configure(WebApplicationBuilder builder)
    {
        // The launcher gives Kestrel its own disposable working directory.
        storage = Directory.CreateDirectory(OperatingSystem.IsBrowser()
            ? "/tmp/inbound-check" : Path.GetFullPath("inbound-check")).FullName;
        Environment.SetEnvironmentVariable("ASPNETCORE_TEMP", storage);
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddRequestDecompression();
        builder.Services.AddScoped<Scope>();
        builder.Services.Configure<FormOptions>(opts => opts.MemoryBufferThreshold = Threshold);
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            if (!HttpMethods.IsPost(http.Request.Method) || http.Request.Path.StartsWithSegments("/release"))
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
            catch (OperationCanceledException) when (http.RequestAborted.IsCancellationRequested)
            {
                Interlocked.Increment(ref aborted);
            }
            catch (InvalidDataException) when (http.Request.Path == "/json")
            {
                // Invalid compressed data is an explicit application policy.
                http.Response.StatusCode = 400;
            }
            catch (IOException) when (http.Request.Path.StartsWithSegments("/rewind") &&
                http.Request.ContentLength > Limit)
            {
                // Kestrel admits more than our explicit EnableBuffering limit.
                http.Response.StatusCode = 422;
            }
        });
        app.UseWhen(ctx => ctx.Request.Path != "/without", b => b.UseRequestDecompression());
        app.MapPost("/json", Json).WithMetadata(new Max(32768));
        app.MapPost("/without", Json).WithMetadata(new Max(32768));
        // No credentials, real documents or production endpoints. Isolate form binding here only.
        app.MapPost("/upload/{seed:int}", Upload).DisableAntiforgery();
        app.MapPost("/rewind/{seed:int}", Rewind);
        app.MapPost("/hold/{seed:int}", Rewind);
        app.MapPost("/release/{seed:int}", (int seed) =>
            Held.TryGetValue(seed, out var gate) && gate.Signal.TrySetResult()
                ? Results.Text("released") : Results.NotFound());
        app.MapGet("/counts", () =>
        {
            var gates = Held.Values;
            return Results.Text($"{created} {disposed} {completed} {executed} {aborted} " +
                $"{gates.Count} {gates.Sum(g => g.Buffer)} {gates.Sum(g => g.FileBytes)} {Directory.GetFiles(storage).Length}");
        });
    }

    private static IResult Json(Greeting input)
    {
        Interlocked.Increment(ref executed);
        if (input.Message.Any(c => c != 'a')) throw new InvalidOperationException();
        return Results.Text($"json {input.Message.Length}");
    }

    private static async Task<IResult> Upload(int seed, IFormFile document, HttpRequest request)
    {
        Interlocked.Increment(ref executed);
        var buffer = new byte[Threshold];
        await CheckFile(document, request, seed, buffer);
        var files = Directory.GetFiles(storage);
        long spilled = files.Length == 0 ? 0 : new FileInfo(files.Single()).Length;
        return Summary(request, document.Length, spilled, buffer.Length);
    }

    private static async Task<IResult> Rewind(int seed, HttpRequest request)
    {
        request.EnableBuffering(bufferThreshold: Threshold, bufferLimit: Limit);
        var stream = (FileBufferingReadStream)request.Body;
        var token = request.HttpContext.RequestAborted;
        var buffer = new byte[Threshold];
        if (request.Path.StartsWithSegments("/hold"))
        {
            // Stop after a partial managed read, with a live spill file. Fetch
            // has already buffered this request. A TCP reset must still cancel it.
            await CheckBytes(stream, seed, buffer, PauseAt, token, bodyLength: Limit);
            // Rewind also flushes the file stream's own write buffer, so the
            // file length here measures bytes actually visible to the VFS.
            stream.Position = 0;
            var gate = new Gate(buffer.Length, Length(stream), new(TaskCreationOptions.RunContinuationsAsynchronously));
            if (gate.FileBytes != PauseAt) throw new InvalidOperationException();
            if (!Held.TryAdd(seed, gate)) throw new InvalidOperationException();
            try { await gate.Signal.Task.WaitAsync(token); }
            finally { Held.TryRemove(seed, out _); }
        }
        var document = (await request.ReadFormAsync(token)).Files.Single();
        Interlocked.Increment(ref executed);
        await CheckFile(document, request, seed, buffer);
        stream.Position = 0;
        var length = checked((int)request.ContentLength!.Value);
        await CheckBytes(stream, seed, buffer, length, token, bodyLength: length);
        if (await stream.ReadAsync(buffer, token) != 0) throw new InvalidOperationException();
        return Summary(request, document.Length, Length(stream), buffer.Length);
    }

    private static long Length(FileBufferingReadStream stream) =>
        stream.InMemory ? 0 : new FileInfo(stream.TempFileName!).Length;

    private static IResult Summary(HttpRequest request, long size, long spilled, int buffer)
    {
        var scope = request.HttpContext.RequestServices.GetRequiredService<Scope>();
        // Process-wide allocation between two points in this request, including
        // unrelated activity. The driver reports this only for serial samples.
        long allocated = GC.GetTotalAllocatedBytes(precise: true) - scope.Start;
        return Results.Text($"{size} {spilled} {buffer} {allocated}");
    }

    private static async Task CheckFile(IFormFile document, HttpRequest request, int seed, byte[] buffer)
    {
        if (document.Name != "document" || document.FileName != "synthetic.bin" ||
            request.Form.Files.Count != 1 || document.Length + Prefix.Length + Suffix.Length != request.ContentLength)
            throw new InvalidOperationException();
        var token = request.HttpContext.RequestAborted;
        for (int pass = 0; pass < 2; pass++)
        {
            using var stream = document.OpenReadStream();
            await CheckBytes(stream, seed, buffer, checked((int)document.Length), token);
            if (await stream.ReadAsync(buffer, token) != 0) throw new InvalidOperationException();
        }
    }

    private static async Task CheckBytes(Stream stream, int seed, byte[] buffer, int size,
        CancellationToken token, int bodyLength = 0)
    {
        for (int offset = 0; offset < size; offset += buffer.Length)
        {
            int length = Math.Min(buffer.Length, size - offset);
            await stream.ReadExactlyAsync(buffer.AsMemory(0, length), token);
            for (int i = 0; i < length; i++)
            {
                int pos = offset + i;
                int expected = (pos + seed) % 251;
                if (bodyLength != 0)
                {
                    if (pos < Prefix.Length) expected = Prefix[pos];
                    else if (pos >= bodyLength - Suffix.Length) expected = Suffix[pos - bodyLength + Suffix.Length];
                    else expected = (pos - Prefix.Length + seed) % 251;
                }
                if (buffer[i] != expected) throw new InvalidOperationException();
            }
        }
    }
}
