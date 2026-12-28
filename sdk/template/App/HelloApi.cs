using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace EdgeBridgeStarter;

public static class HelloApi
{
    public static void AddHelloApi(this IServiceCollection services)
    {
        services.AddRouting();
        services.ConfigureHttpJsonOptions(o =>
            o.SerializerOptions.TypeInfoResolverChain.Insert(0, HelloJson.Default));
    }

    public static void MapHelloApi(this WebApplication app)
    {
        app.MapGet("/hello/{name}", (string name) => Results.Ok(new Greeting($"Hello {name}")));
    }
}

public sealed record Greeting(string Message);

[JsonSerializable(typeof(Greeting))]
[JsonSerializable(typeof(Microsoft.AspNetCore.Mvc.ProblemDetails))]
[JsonSerializable(typeof(HttpValidationProblemDetails))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class HelloJson : JsonSerializerContext;
