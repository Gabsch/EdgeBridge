using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace EdgeBridge.Samples;

public interface ISampleIo
{
    Task<string> ExchangeAsync(string value, CancellationToken aborted);
}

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
            try
            {
                await Task.Yield();
                http.RequestAborted.ThrowIfCancellationRequested();
                await next(http);
            }
            catch (OperationCanceledException) when (http.RequestAborted.IsCancellationRequested)
            {
                Console.WriteLine($"SAMPLE_CANCELED={scope.Id}");
                http.Response.StatusCode = StatusCodes.Status499ClientClosedRequest;
            }
            catch (SampleException)
            {
                http.Response.StatusCode = StatusCodes.Status500InternalServerError;
                await http.Response.WriteAsJsonAsync(new Issue("handled"), ApiJson.Default.Issue);
            }
            finally
            {
                if (!ReferenceEquals(scope, http.RequestServices.GetRequiredService<RequestScope>()))
                    throw new InvalidOperationException("Request scope changed while awaiting the handler.");
            }
        });

        app.MapGet("/api/reverse/{value}", (HttpContext http) => ReverseAsync(http));
        app.MapGet("/api/io/{value}", (HttpContext http) => IoAsync(http));
        app.MapGet("/api/completion-fault", (HttpContext http) =>
        {
            http.Response.OnCompleted(() => throw new SampleException());
            return Task.CompletedTask;
        });
        app.MapGet("/api/alive", (HttpContext http) =>
        {
            http.Response.StatusCode = StatusCodes.Status204NoContent;
            return Task.CompletedTask;
        });
        app.MapGet("/api/fault", (HttpContext _) => Task.FromException(new SampleException()));
    }

    private static async Task IoAsync(HttpContext http)
    {
        var value = await GetValueAsync(http);
        if (value is null) return;
        var io = http.RequestServices.GetService<ISampleIo>();
        if (io is null)
        {
            http.Response.StatusCode = StatusCodes.Status501NotImplemented;
            return;
        }

        var scope = http.RequestServices.GetRequiredService<RequestScope>();
        string output;
        try
        {
            output = await io.ExchangeAsync(value, http.RequestAborted);
        }
        catch (IOException)
        {
            http.RequestAborted.ThrowIfCancellationRequested();
            http.Response.StatusCode = StatusCodes.Status502BadGateway;
            return;
        }
        await http.Response.WriteAsJsonAsync(new Reply(value, output, scope.Id), ApiJson.Default.Reply);
    }

    private static async Task<string?> GetValueAsync(HttpContext http)
    {
        var value = (string)http.Request.RouteValues["value"]!;
        if (value.Length > 40 || !value.All(char.IsAsciiLetterOrDigit))
        {
            http.Response.StatusCode = StatusCodes.Status400BadRequest;
            await http.Response.WriteAsJsonAsync(new Issue("invalid input"), ApiJson.Default.Issue);
            return null;
        }
        return value;
    }

    private static async Task ReverseAsync(HttpContext http)
    {
        var scope = http.RequestServices.GetRequiredService<RequestScope>();
        var value = await GetValueAsync(http);
        if (value is null) return;
        var result = new string(value.Reverse().ToArray()).ToUpperInvariant();
        await http.Response.WriteAsJsonAsync(new Reply(value, result, scope.Id), ApiJson.Default.Reply);
    }

    private sealed class SampleException : Exception;
}

internal sealed class RequestScope : IDisposable
{
    private static int sequence;
    public int Id { get; } = Interlocked.Increment(ref sequence);

    public RequestScope() => Console.WriteLine($"SAMPLE_CREATED={Id}");

    // Independent evidence emitted by the service itself, after the handler has returned.
    public void Dispose() => Console.WriteLine($"SAMPLE_DISPOSED={Id}");
}

internal sealed record Reply(string Input, string Output, int Scope);
internal sealed record Issue(string Error);
[JsonSerializable(typeof(Reply))]
[JsonSerializable(typeof(Issue))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class ApiJson : JsonSerializerContext;
