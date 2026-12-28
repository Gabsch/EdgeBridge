// The unchanged verifier probe uses the generated application's AddHelloApi extension.
global using DocumentCheck;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using IdentityCheck;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace DocumentCheck;

// Synthetic loopback fixture. Caller headers and document contents never select
// a principal, upstream target, credential or tenant.
public static class Documents
{
    public static void Configure(WebApplicationBuilder builder)
    {
        Probe.Configure(builder);
        var counters = new Counters();
        builder.Logging.ClearProviders().AddProvider(new CountLog(counters));
        builder.Services.AddSingleton(counters);
        builder.Services.AddScoped<Operation>();
        builder.Services.AddHttpClient("documents", client =>
        {
            client.MaxResponseContentBufferSize = 4096;
            client.Timeout = TimeSpan.FromSeconds(10);
        });
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            var scope = http.RequestServices.GetRequiredService<Operation>();
            http.Response.OnStarting(() =>
            {
                http.Response.Headers.CacheControl = "no-store";
                http.Response.Headers["X-Document-Scope"] = scope.Id.ToString(CultureInfo.InvariantCulture);
                http.Response.Headers["X-Document-Ms"] =
                    Stopwatch.GetElapsedTime(scope.Start).TotalMilliseconds.ToString("F3", CultureInfo.InvariantCulture);
                return Task.CompletedTask;
            });
            try { await next(http); }
            catch (Exception ex) when (ex is IOException or JsonException &&
                !http.RequestAborted.IsCancellationRequested && !http.Response.HasStarted)
            {
                http.Response.Clear();
                http.Response.StatusCode = 503;
            }
            finally { scope.Log(http.Response.StatusCode); }
        });
        Probe.Map(app);
        app.MapGet("/diagnostics", (Counters counters) =>
            Results.Json(counters.Snapshot(), DocumentJson.Default.Diagnostics)).RequireAuthorization();

        var routes = app.MapGroup("/documents/{id}").RequireAuthorization();
        routes.MapGet("", (HttpContext http, string id, Operation op) => op.Run(http, id));
        routes.MapPost("", (HttpContext http, string id, Operation op) => op.Run(http, id));
        routes.MapPut("", (HttpContext http, string id, Operation op) => op.Run(http, id));
        routes.MapDelete("", (HttpContext http, string id, Operation op) => op.Run(http, id));
        routes.MapPost("/analyze", (HttpContext http, string id, Operation op) => op.Run(http, id, "normal"));
        routes.MapPost("/analyze/{mode}", (HttpContext http, string id, string mode, Operation op) =>
            mode is "body" or "slow" ? op.Run(http, id, mode) : Task.FromResult<IResult>(Results.NotFound()));
    }
}

internal sealed class Operation(Counters counters, IHttpClientFactory clients, ILogger<Operation> logger) : IDisposable
{
    private const int Limit = 1024;
    private static readonly UTF8Encoding Strict = new(false, true);
    // Internal JSON only. Avoid expanding repeated ASCII punctuation past the
    // gateway's 4096-byte envelope. The user-facing response is text/plain.
    private static readonly DocumentJson Wire = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    });

    public long Start { get; } = Stopwatch.GetTimestamp();
    public int Id { get; } = Interlocked.Increment(ref counters.Created);
    public void Dispose() => Interlocked.Increment(ref counters.Disposed);
    public void Log(int status) => logger.Log(LogLevel.Information, new EventId(4601),
        new Receipt(Id, status), null, static (entry, _) => entry.ToString());

    public async Task<IResult> Run(HttpContext http, string id, string? analysis = null)
    {
        var subject = http.User.Identity?.Name;
        if (subject is not ("reader" or "editor")) return Results.StatusCode(403);
        if (id is not ("draft" or "other")) return Results.NotFound();
        var key = $"v1/state/doc-{subject}-{id}";
        var token = http.RequestAborted;
        var request = http.Request;
        using var client = clients.CreateClient("documents");
        if (analysis is not null || HttpMethods.IsGet(request.Method))
        {
            using var response = await client.GetAsync(key, token);
            if (response.StatusCode == HttpStatusCode.NotFound) return Results.NotFound();
            var row = await Read(response, token);
            if (analysis is not null) return await Analyze(client, row.Value, analysis, token);
            http.Response.Headers.ETag = Tag(row.Version);
            return Results.Text(row.Value, "text/plain", Encoding.UTF8);
        }

        long revision = 0;
        var creating = HttpMethods.IsPost(request.Method);
        if (!creating)
        {
            if (!request.Headers.TryGetValue("If-Match", out var fields)) return Results.StatusCode(428);
            if (fields.Count != 1 || fields[0] is not { Length: >= 3 and <= 18 } tag ||
                !long.TryParse(tag.AsSpan(1, tag.Length - 2), NumberStyles.None, CultureInfo.InvariantCulture, out revision)
                || revision is <= 0 or > 9_007_199_254_740_991 || tag != Tag(revision)) return Results.BadRequest();
        }
        else if (request.Headers.ContainsKey("If-Match")) return Results.BadRequest();

        if (HttpMethods.IsDelete(request.Method))
        {
            using var remove = new HttpRequestMessage(HttpMethod.Delete, key);
            remove.Headers.IfMatch.Add(new EntityTagHeaderValue(Tag(revision)));
            using var result = await client.SendAsync(remove, token);
            return Results.StatusCode(result.StatusCode switch
            {
                HttpStatusCode.NoContent => 204,
                HttpStatusCode.NotFound => 404,
                HttpStatusCode.Conflict => 409,
                _ => 503
            });
        }

        if (request.Headers.ContainsKey("Content-Encoding") ||
            !MediaTypeHeaderValue.TryParse(request.ContentType, out var type)) return Results.StatusCode(415);
        var multipart = string.Equals(type.MediaType, "multipart/form-data", StringComparison.OrdinalIgnoreCase);
        if (multipart && request.ContentLength is null) return Results.StatusCode(411);
        if (request.ContentLength > (multipart ? 2048 : Limit)) return Results.StatusCode(413);
        var bytes = new byte[Limit + 1];
        int length;
        if (multipart)
        {
            // Read only a bounded envelope. Never use a caller filename as a path or a key.
            request.EnableBuffering(bufferThreshold: 2048, bufferLimit: 2048);
            IFormCollection form;
            try { form = await request.ReadFormAsync(token); }
            catch (Exception ex) when (ex is InvalidDataException or IOException &&
                !token.IsCancellationRequested) { return Results.BadRequest(); }
            if (form.Count != 0 || form.Files.Count != 1 || form.Files[0].Name != "document")
                return Results.BadRequest();
            var file = form.Files[0];
            if (!MediaTypeHeaderValue.TryParse(file.ContentType, out type) || !IsText(type) ||
                file.Headers.ContainsKey("Content-Encoding")) return Results.StatusCode(415);
            if (file.Length > Limit) return Results.StatusCode(413);
            using var stream = file.OpenReadStream();
            length = await stream.ReadAtLeastAsync(bytes, bytes.Length, false, token);
        }
        else
        {
            if (!IsText(type)) return Results.StatusCode(415);
            length = await request.Body.ReadAtLeastAsync(bytes, bytes.Length, false, token);
        }
        if (length > Limit) return Results.StatusCode(413);
        string text;
        try { text = Strict.GetString(bytes, 0, length); }
        catch (DecoderFallbackException) { return Results.BadRequest(); }
        if (string.IsNullOrWhiteSpace(text) || text.Any(c => char.IsControl(c) && c is not ('\n' or '\t' or '\r')))
            return Results.BadRequest();

        using var saved = await client.PutAsJsonAsync(key, new Update(revision, text, 3600000), Wire.Update, token);
        if (saved.StatusCode == HttpStatusCode.Conflict) return Results.Conflict();
        var item = await Read(saved, token);
        if (item.Version <= revision || item.Value != text) throw new HttpRequestException();
        http.Response.Headers.ETag = Tag(item.Version);
        return Results.StatusCode(creating ? 201 : 200);
    }

    private static bool IsText(MediaTypeHeaderValue type) =>
        string.Equals(type.MediaType, "text/plain", StringComparison.OrdinalIgnoreCase) &&
        (type.CharSet is null || type.CharSet.Trim('"').Equals("utf-8", StringComparison.OrdinalIgnoreCase));

    private static string Tag(long version) => FormattableString.Invariant($"\"{version}\"");

    private static async Task<Document> Read(HttpResponseMessage response, CancellationToken token)
    {
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
        var row = await response.Content.ReadFromJsonAsync(Wire.Document, token);
        if (row is not { Version: > 0, Value.Length: > 0 } || Strict.GetByteCount(row.Value) > Limit)
            throw new HttpRequestException();
        return row;
    }

    private async Task<IResult> Analyze(HttpClient client, string text, string mode, CancellationToken owner)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(owner);
        deadline.CancelAfter(mode == "normal" ? 10000 : 1200);
        var token = deadline.Token;
        var path = mode == "normal" ? "v1/analyze" : "v1/analyze/" + mode;
        using var message = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent(text) };
        var receivedHeaders = false;
        int length = 0;
        var data = new byte[64];
        try
        {
            using var response = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, token);
            receivedHeaders = true;
            if (response.StatusCode != HttpStatusCode.OK) return Results.StatusCode(503);
            await using var stream = await response.Content.ReadAsStreamAsync(token);
            while (length < data.Length)
            {
                var count = await stream.ReadAsync(data.AsMemory(length), token);
                if (count == 0) break;
                length += count;
            }
            if (!data.AsSpan(0, length).SequenceEqual("review-required"u8)) return Results.StatusCode(502);
            return Results.Text("review-required");
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested && !owner.IsCancellationRequested)
        {
            // Only count the expected phase. A broken transport or timeout at
            // another boundary must not pass a controlled cancellation test.
            if (mode == "slow" && !receivedHeaders)
                Interlocked.Increment(ref counters.BeforeHeaders);
            else if (mode == "body" && receivedHeaders && data.AsSpan(0, length).SequenceEqual("review-"u8))
                Interlocked.Increment(ref counters.DuringBody);
            else return Results.StatusCode(504);
            return Results.StatusCode(499);
        }
    }
}

internal sealed class Counters
{
    public int Created, Disposed, Logged, BeforeHeaders, DuringBody;
    public Diagnostics Snapshot() => new(Created, Disposed, Created - Disposed, Logged, BeforeHeaders, DuringBody);
}

// The only sink counts a fixed event containing a scope number and status.
// No path, headers, document, exception, identity or framework log is formatted.
internal sealed class CountLog(Counters counters) : ILoggerProvider, ILogger
{
    public ILogger CreateLogger(string categoryName) => this;
    public void Dispose() { }
    public bool IsEnabled(LogLevel level) => level == LogLevel.Information;
    public IDisposable? BeginScope<T>(T state) where T : notnull => null;
    public void Log<T>(LogLevel level, EventId id, T state, Exception? error, Func<T, Exception?, string> formatter)
    {
        if (id.Id == 4601 && state is Receipt && error is null)
            Interlocked.Increment(ref counters.Logged);
    }
}

internal readonly record struct Receipt(int Scope, int Status);
internal sealed record Document(long Version, string Value);
internal sealed record Update(long Version, string Value, int TtlMs);
internal sealed record Diagnostics(int Created, int Disposed, int Active, int Logged,
    int CanceledBeforeHeaders, int CanceledDuringBody);

[JsonSerializable(typeof(Document)), JsonSerializable(typeof(Update)), JsonSerializable(typeof(Diagnostics))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class DocumentJson : JsonSerializerContext;
