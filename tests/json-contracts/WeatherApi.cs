using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace ContractCheck;

public static class WeatherApi
{
    public static void AddWeatherApi(this IServiceCollection services) => services.AddRouting();

    public static void MapWeatherApi(this WebApplication app)
    {
        if (JsonSerializer.IsReflectionEnabledByDefault)
            throw new InvalidOperationException("The contract test requires reflection defaults disabled.");

        app.MapPost("/forecast", RoundTrip);
        app.MapGet("/order", CheckOrder);
    }

    private static async Task RoundTrip(HttpContext http)
    {
        Forecast forecast;
        try
        {
            forecast = await JsonSerializer.DeserializeAsync(http.Request.Body, Readers.Default.Forecast,
                http.RequestAborted) ?? throw new JsonException();
        }
        catch (JsonException)
        {
            http.Response.StatusCode = 400;
            await http.Response.WriteAsync("invalid forecast");
            return;
        }

        // Compare both generated writers with the metadata reference before returning the bytes.
        var expected = JsonSerializer.SerializeToUtf8Bytes(forecast, Readers.Default.Forecast);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(forecast, Writers.Default.Forecast);
        var shared = JsonSerializer.SerializeToUtf8Bytes(forecast, ExplicitShared.Default.Forecast);
        if (!expected.AsSpan().SequenceEqual(bytes) || !expected.AsSpan().SequenceEqual(shared) ||
            JsonSerializer.Deserialize(bytes, Readers.Default.Forecast) != forecast)
            throw new InvalidOperationException("Forecast bytes or values changed.");

        http.Response.ContentType = "application/json";
        await http.Response.Body.WriteAsync(bytes, http.RequestAborted);
    }

    private static Task CheckOrder(HttpContext http)
    {
        // The optional member makes an empty fixture an insufficient read test.
        var populated = """{"Override":{"Unit":"C","Advisory":null}}"""u8;
        var expected = new Snapshot(new Settings("C", null));
        if (JsonSerializer.Deserialize("{}"u8, WriteFirst.Default.Snapshot) != new Snapshot() ||
            JsonSerializer.Deserialize(populated, ReadFirst.Default.Snapshot) != expected ||
            JsonSerializer.Deserialize(populated, ExplicitShared.Default.Snapshot) != expected)
            throw new InvalidOperationException("Snapshot control failed.");

        try
        {
            JsonSerializer.Deserialize(populated, WriteFirst.Default.Snapshot);
        }
        catch (InvalidOperationException failure) when (
            failure.Message.Contains(nameof(WriteFirst)) && failure.Message.Contains(nameof(Settings)))
        {
            return http.Response.WriteAsync("WriteFirst missing Settings metadata");
        }
        throw new InvalidOperationException("Revisit the order control on this SDK.");
    }
}

internal sealed record Settings(
    string Unit,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Advisory,
    string? Note = null);
internal sealed record Forecast(int Degrees, Settings? Override = null);
internal sealed record Snapshot(Settings? Override = null);

[JsonSourceGenerationOptions(GenerationMode = JsonSourceGenerationMode.Metadata,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    AllowDuplicateProperties = false,
    PropertyNameCaseInsensitive = false,
    RespectNullableAnnotations = true,
    RespectRequiredConstructorParameters = true,
    UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow)]
[JsonSerializable(typeof(Forecast))]
internal sealed partial class Readers : JsonSerializerContext;

[JsonSourceGenerationOptions(GenerationMode = JsonSourceGenerationMode.Serialization,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(Forecast))]
internal sealed partial class Writers : JsonSerializerContext;

// Same two registrations in opposite order on the pinned .NET 10 generator.
[JsonSerializable(typeof(Snapshot), GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(Forecast), GenerationMode = JsonSourceGenerationMode.Serialization)]
internal sealed partial class ReadFirst : JsonSerializerContext;

[JsonSerializable(typeof(Forecast), GenerationMode = JsonSourceGenerationMode.Serialization)]
[JsonSerializable(typeof(Snapshot), GenerationMode = JsonSourceGenerationMode.Metadata)]
internal sealed partial class WriteFirst : JsonSerializerContext;

[JsonSourceGenerationOptions(DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(Forecast), GenerationMode = JsonSourceGenerationMode.Serialization)]
[JsonSerializable(typeof(Snapshot), GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(Settings), GenerationMode = JsonSourceGenerationMode.Metadata | JsonSourceGenerationMode.Serialization)]
internal sealed partial class ExplicitShared : JsonSerializerContext;
