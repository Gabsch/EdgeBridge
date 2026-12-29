using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace CornerStore;

public static class QuoteApi
{
    public static void AddQuotes(this IServiceCollection services)
    {
        services.AddRouting();
        services.AddScoped<QuoteScope>();
        services.ConfigureHttpJsonOptions(options =>
            options.SerializerOptions.TypeInfoResolverChain.Insert(0, QuoteJson.Default));
    }

    public static void MapQuotes(this WebApplication app)
    {
        app.Use(async (context, next) =>
        {
            if (context.Request.Method == "POST")
            {
                var scope = context.RequestServices.GetRequiredService<QuoteScope>();
                scope.Trace = context.Request.Headers["X-Trace"].ToString();
                if (scope.Trace.Length == 0)
                {
                    context.Response.StatusCode = 400;
                    return;
                }
            }
            await next(context);
        });
        app.Use(async (context, next) =>
        {
            if (context.Request.Method == "POST")
            {
                var scope = context.RequestServices.GetRequiredService<QuoteScope>();
                context.Response.Headers["X-Trace"] = scope.Trace;
            }
            await next(context);
        });
        app.MapPost("/quote/{sku}", async (string sku, Order order, QuoteScope scope) =>
        {
            await Task.Yield();
            return Results.Ok(new Receipt(sku, scope.Trace, order.Quantity * order.UnitPrice));
        });
        app.MapGet("/counts", () => Results.Ok(new Counts(QuoteScope.Opened, QuoteScope.Disposed)));
    }
}

public sealed class QuoteScope : IDisposable
{
    public static int Opened;
    public static int Disposed;
    public string Trace { get; set; } = "";

    public QuoteScope() => Interlocked.Increment(ref Opened);
    public void Dispose() => Interlocked.Increment(ref Disposed);
}

public sealed record Order(int Quantity, int UnitPrice);
public sealed record Receipt(string Sku, string Trace, int Total);
public sealed record Counts(int Opened, int Disposed);

[JsonSerializable(typeof(Order))]
[JsonSerializable(typeof(Receipt))]
[JsonSerializable(typeof(Counts))]
[JsonSerializable(typeof(Microsoft.AspNetCore.Mvc.ProblemDetails))]
[JsonSerializable(typeof(HttpValidationProblemDetails))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class QuoteJson : JsonSerializerContext;
