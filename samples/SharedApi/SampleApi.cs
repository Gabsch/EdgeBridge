using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace EdgeBridge.Samples;

// This assembly has no dependency on either host. Both launchers use it unchanged.
public static class SampleApi
{
    public static void AddSampleApi(this IServiceCollection services)
    {
        services.AddRouting();
        services.AddScoped<RequestScope>();
    }

    public static void MapSampleApi(this WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            var scope = http.RequestServices.GetRequiredService<RequestScope>();
            http.Response.Headers["X-Sample-Scope"] = scope.Id.ToString();
            await Task.Yield();
            try
            {
                await next(http);
            }
            catch (SampleException)
            {
                http.Response.StatusCode = StatusCodes.Status500InternalServerError;
                await http.Response.WriteAsJsonAsync(new Issue("handled"), ApiJson.Default.Issue);
            }
        });

        app.MapGet("/api/reverse/{value}", (HttpContext http) => ReverseAsync(http));
        app.MapGet("/api/alive", (HttpContext http) =>
        {
            http.Response.StatusCode = StatusCodes.Status204NoContent;
            return Task.CompletedTask;
        });
        app.MapGet("/api/fault", (HttpContext _) => Task.FromException(new SampleException()));
    }

    private static async Task ReverseAsync(HttpContext http)
    {
        var scope = http.RequestServices.GetRequiredService<RequestScope>();
        var value = (string)http.Request.RouteValues["value"]!;
        if (value.Length > 40 || !value.All(char.IsAsciiLetterOrDigit))
        {
            http.Response.StatusCode = StatusCodes.Status400BadRequest;
            await http.Response.WriteAsJsonAsync(new Issue("invalid input"), ApiJson.Default.Issue);
            return;
        }
        var result = new string(value.Reverse().ToArray()).ToUpperInvariant();
        await http.Response.WriteAsJsonAsync(new Reply(value, result, scope.Id), ApiJson.Default.Reply);
    }

    private sealed class SampleException : Exception;
}

internal sealed class RequestScope : IDisposable
{
    private static int sequence;
    public int Id { get; } = Interlocked.Increment(ref sequence);

    // Independent evidence emitted by the service itself, after the handler has returned.
    public void Dispose() => Console.WriteLine($"SAMPLE_DISPOSED={Id}");
}

internal sealed record Reply(string Input, string Output, int Scope);
internal sealed record Issue(string Error);
[JsonSerializable(typeof(Reply))]
[JsonSerializable(typeof(Issue))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class ApiJson : JsonSerializerContext;
