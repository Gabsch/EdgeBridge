using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace StateCheck;

// Only the launcher selects the transport. The application holds no service credential.
// This is a fixed synthetic record shared by the test clients, never a public storage proxy.
public static class State
{
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddHttpClient("store", client =>
        {
            client.BaseAddress = new Uri("https://state.test/");
            client.Timeout = TimeSpan.FromSeconds(10);
            client.MaxResponseContentBufferSize = 4096;
        });
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            try { await next(http); }
            catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException
                && !http.RequestAborted.IsCancellationRequested && !http.Response.HasStarted)
            {
                http.Response.StatusCode = 503;
            }
        });
        app.MapGet("/record", (IHttpClientFactory factory, CancellationToken token) =>
            Record(factory, null, token));
        app.MapPut("/record/{version:long}/{value}", (long version, string value,
            IHttpClientFactory factory, CancellationToken token) =>
            Record(factory, new Write(version, value, 60000), token));
        app.MapPost("/permit", async (IHttpClientFactory factory, CancellationToken token) =>
        {
            using var client = factory.CreateClient("store");
            using var reply = await client.PostAsync("v1/quota/shared", null, token);
            return Results.StatusCode(reply.StatusCode switch
            {
                HttpStatusCode.OK => 200,
                HttpStatusCode.TooManyRequests => 429,
                _ => 503
            });
        });
    }

    private static async Task<IResult> Record(IHttpClientFactory factory, Write? write, CancellationToken token)
    {
        const string key = "v1/state/fixed";
        using var client = factory.CreateClient("store");
        using var reply = write is null ? await client.GetAsync(key, token) :
            await client.PutAsJsonAsync(key, write, StateJson.Default.Write, token);
        if (reply.StatusCode == HttpStatusCode.NotFound && write is null) return Results.NotFound();
        if (reply.StatusCode == HttpStatusCode.Conflict && write is not null) return Results.Conflict();
        if (reply.StatusCode != HttpStatusCode.OK) return Results.StatusCode(503);
        var item = await reply.Content.ReadFromJsonAsync(StateJson.Default.Entry, token);
        return item is { Version: > 0, Value: not null }
            ? Results.Json(item, StateJson.Default.Entry) : Results.StatusCode(503);
    }
}

internal record Write(long Version, string Value, int TtlMs);
internal record Entry(long Version, string Value);

[JsonSerializable(typeof(Write)), JsonSerializable(typeof(Entry))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class StateJson : JsonSerializerContext;
