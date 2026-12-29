using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace RazorProbe;

public sealed class Stamp
{
    public Guid Id { get; } = Guid.NewGuid();
}

public static class Site
{
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddRouting();
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddScoped<Stamp>();
        builder.Services.AddRazorComponents();
    }

    public static void Map(WebApplication app)
    {
        app.UseAntiforgery();
        app.MapRazorComponents<Root>();
    }
}
