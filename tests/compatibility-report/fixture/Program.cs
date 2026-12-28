using System.Text.Json;
using System.Text.Json.Serialization;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Fixture;

// Compile only. Inspecting a consumer must never require starting its host.
public static class Program
{
    public static void Main()
    {
        if (Environment.GetEnvironmentVariable("EDGEBRIDGE_FIXTURE_RUN") != "1")
            throw new InvalidOperationException("The compatibility report ran the consumer.");

        var builder = WebApplication.CreateBuilder();
        builder.Configuration["Synthetic:Token"] = "EDGE_REPORT_CANARY_9287";
        builder.Services.AddHttpClient("analysis", client => client.BaseAddress = new Uri("https://analysis.invalid/"));
        builder.Services.AddDistributedMemoryCache();
        builder.Services.AddSession();
        builder.Services.AddAuthentication("fixture").AddCookie("fixture");
        builder.Services.AddAuthorization();
        builder.Services.AddHostedService<Lifecycle>();
        var app = builder.Build();
        app.UseSession();
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapPost("/documents", (RequestDelegate)Documents.UploadAsync).RequireAuthorization();
        app.MapGet("/async", (RequestDelegate)(async http =>
        {
            await Task.Yield();
            await http.Response.WriteAsync(await Documents.Overload(7));
        }));
        app.Run();
    }
}

public static class Documents
{
    public static async Task UploadAsync(HttpContext http)
    {
        _ = http.Request.HasJsonContentType();
        var form = await http.Request.ReadFormAsync(http.RequestAborted);
        IFormFile file = form.Files.Single();
        var factory = http.RequestServices.GetRequiredService<IHttpClientFactory>();
        var result = await AnalyzeAsync(factory, file.Length, http.RequestAborted);
        http.Session.SetString("last", NonJson.Serialize(file.Length));
        // Explicit metadata can still be paired with new setup on each request.
        var wire = new ReportJson(new JsonSerializerOptions { WriteIndented = true });
        var payload = JsonSerializer.Serialize(result, wire.UploadResult);
        await http.Response.WriteAsync(payload, http.RequestAborted);
    }

    public static async Task<string> Overload(int value)
    {
        await Task.Yield();
        return RevisionStamp.WithMetadata(value);
    }

    public static async Task<string> Overload(string unused)
    {
        await Task.Yield();
        return JsonSerializer.Serialize(new { unused });
    }

    private static async Task<UploadResult> AnalyzeAsync(IHttpClientFactory factory, long length, CancellationToken token)
    {
        using var client = factory.CreateClient("analysis");
        using var response = await client.GetAsync("status", token);
        return new UploadResult(RevisionStamp.Create(length), response.IsSuccessStatusCode);
    }
}

public static class RevisionStamp
{
    public static string Create(long length) =>
        JsonSerializer.Serialize(new { Length = length, Version = 1 }, JsonSerializerOptions.Default);

    public static string WithMetadata(long length) =>
        JsonSerializer.Serialize(new RevisionInput(length, 1), ReportJson.Default.RevisionInput);

    // This overload exists in the assembly but has no reachable caller.
    public static string Unused(UploadResult result) => JsonSerializer.Serialize(result);
}

internal static class NonJson
{
    public static string Serialize(long length) => length.ToString(System.Globalization.CultureInfo.InvariantCulture);
}

// Additional explicit roots exercise delegates, closed interfaces and JSON-only clients.
internal static class Controls
{
    private static readonly ReportJson Shared = new(new JsonSerializerOptions());
    public static string Cached(UploadResult value) => JsonSerializer.Serialize(value, Shared.UploadResult);
    public static string Fresh(UploadResult value) =>
        JsonSerializer.Serialize(value, new ReportJson().UploadResult);

    public static string Capture()
    {
        Func<int, JsonSerializerOptions?, string> serialize = JsonSerializer.Serialize;
        return serialize(7, new JsonSerializerOptions());
    }

    public static string ThroughInterface(IWriter<long> writer) => writer.Write(7);
    public static Task<UploadResult?> Fetch(HttpClient client) => client.GetFromJsonAsync<UploadResult>("status");
}

internal interface IWriter<T> { string Write(T value); }
internal sealed class Writer : IWriter<long>
{
    public string Write(long value) => JsonSerializer.Serialize(new { value });
}

public sealed record UploadResult(string Revision, bool Ready);
public sealed record RevisionInput(long Length, int Version);

[JsonSerializable(typeof(UploadResult))]
[JsonSerializable(typeof(RevisionInput))]
internal partial class ReportJson : JsonSerializerContext;

internal sealed class Lifecycle : IHostedService
{
    public Task StartAsync(CancellationToken token) => Task.CompletedTask;
    public Task StopAsync(CancellationToken token) => Task.CompletedTask;
}

// Same record, opposite generation choices. Neither context is reached by Main.
[JsonSourceGenerationOptions(GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(RevisionInput))]
internal partial class ReadContext : JsonSerializerContext
{
    // An indirect assignment gives no evidence that the writer is non-null.
    internal static System.Text.Json.Serialization.Metadata.JsonObjectInfoValues<RevisionInput>
        Indirect(Action<Utf8JsonWriter, RevisionInput>? writer) => new() { SerializeHandler = writer };
}

[JsonSourceGenerationOptions(GenerationMode = JsonSourceGenerationMode.Serialization)]
[JsonSerializable(typeof(RevisionInput))]
internal partial class WriteContext : JsonSerializerContext;
