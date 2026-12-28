using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.EnvironmentVariables;
using Microsoft.Extensions.Configuration.Memory;
using Microsoft.Extensions.Configuration.CommandLine;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace ConfigCheck;

public static class Inventory
{
    // Do not dump configuration values, command line arguments or filesystem paths.
    public static string Capture(WebApplicationBuilder builder)
    {
        var config = builder.Configuration;
        var env = builder.Environment;
        var providers = config.Sources.Select(source => source switch
        {
            EnvironmentVariablesConfigurationSource vars => vars.Prefix switch
            {
                "ASPNETCORE_" => "aspnet",
                "DOTNET_" => "dotnet",
                "" or null => "environment",
                _ => "other"
            },
            FileConfigurationSource file when file.ReloadOnChange => file.Path switch
            {
                "appsettings.json" => "base",
                var path when path == $"appsettings.{env.EnvironmentName}.json" => "profile",
                var path when path == $"{env.ApplicationName}.settings.json" => "application",
                var path when path == $"{env.ApplicationName}.settings.{env.EnvironmentName}.json" => "applicationProfile",
                _ => "other"
            },
            MemoryConfigurationSource => "memory",
            ChainedConfigurationSource => "chained",
            CommandLineConfigurationSource => "command",
            _ => source.GetType().Name
        });
        var logging = builder.Services.Where(d => d.ServiceType == typeof(ILoggerProvider))
            .Select(d => d.ImplementationType?.Name ?? "factory");
        int Count<T>() => builder.Services.Count(d => d.ServiceType == typeof(T));
        return string.Join('|', string.Join(',', providers), string.Join(',', logging),
            env.EnvironmentName switch
            {
                "Production" or "Probe" or "Dotnet" or "Aspnet" => env.EnvironmentName,
                _ => "other"
            },
            env.ContentRootPath == "/" ? "root" : env.ContentRootPath == Directory.GetCurrentDirectory() ? "cwd" : "other",
            env.WebRootPath == null ? "absent" : env.WebRootPath == Path.Combine(env.ContentRootPath, "wwwroot") ? "wwwroot" : "other",
            Count<IServer>(), Count<IStartupFilter>(), Count<IHttpContextAccessor>(),
            Count<IConfiguration>(), Count<ILoggerFactory>(), Count<IHttpContextFactory>(),
            config["Order"] switch
            {
                "command" or "environment" or "applicationProfile" => config["Order"],
                null => "absent",
                _ => "other"
            },
            config["BaseOnly"] == "base", config["ProfileOnly"] == "profile",
            config["EnvOnly"] == "environment", config["DEPLOYMENT"] != null);
    }

    public static void Configure(WebApplicationBuilder builder, string? deployment, string? endpoint)
    {
        var profile = new Profile(Capture(builder));
        builder.Services.AddSingleton(profile);
        builder.Services.AddHelloApi();

        if (!int.TryParse(deployment, out int pageSize) || pageSize is < 11 or > 99 ||
            endpoint != "mock-" + deployment)
            throw new InvalidOperationException("Missing or invalid deployment fixture.");
        var stream = typeof(Inventory).Assembly.GetManifestResourceStream("PublicSettings")
            ?? throw new InvalidOperationException("Missing public asset.");
        builder.Configuration.AddJsonStream(stream);
        if (builder.Configuration["Catalog:Priority"] != "asset")
            throw new InvalidOperationException("Public asset unavailable.");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Catalog:Pagination:PageSize"] = deployment,
            ["ConnectionStrings:Catalog"] = endpoint,
            ["Catalog:Priority"] = "deployment"
        });
        if (builder.Configuration["Catalog:Priority"] != "deployment")
            throw new InvalidOperationException("Deployment precedence failure.");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Catalog:Priority"] = "application"
        });
        builder.Services.Configure<CatalogOptions>(builder.Configuration.GetSection("Catalog"));
    }

    public static void Map(WebApplication app)
    {
        app.MapGet("/inventory", (HttpContext http) =>
            Results.Text(http.RequestServices.GetRequiredService<Profile>().Inventory));
        app.MapGet("/reload", () => Results.Text(app.Configuration["Change"] switch
        {
            "before" => "unchanged",
            "after" => "updated",
            _ => "absent"
        }));
        app.MapGet("/config/{owner:int}/{expected:int}", Check);
    }

    private static async Task<IResult> Check(int owner, int expected, HttpContext http)
    {
        var services = http.RequestServices;
        var profile = services.GetRequiredService<Profile>();
        var original = services.GetRequiredService<IOptionsSnapshot<CatalogOptions>>().Value;
        var singleton = services.GetRequiredService<IOptions<CatalogOptions>>().Value;
        var config = services.GetRequiredService<IConfiguration>();
        bool Valid(CatalogOptions settings) => settings.Region == "public" &&
            settings.Priority == "application" && settings.Pagination.PageSize == expected &&
            settings.Pagination.MaxPages == 42;
        if (!Valid(original) || !Valid(singleton) || ReferenceEquals(singleton, original)
            || config.GetConnectionString("Catalog") != "mock-" + expected
            || config.GetConnectionString("AssetOnly") != "fixture"
            || config.GetConnectionString("Absent") != null
            || http.Request.Host.Value != "sample.invalid" || http.Request.Scheme != "http"
            || http.Connection.RemoteIpAddress?.ToString() == "192.0.2.1")
            return Results.StatusCode(500);

        original.Region = owner.ToString();
        if (Interlocked.Increment(ref profile.Arrived) == 8) profile.All.TrySetResult();
        await profile.All.Task.WaitAsync(TimeSpan.FromSeconds(4), http.RequestAborted);
        await Task.Yield();
        var current = services.GetRequiredService<IOptionsSnapshot<CatalogOptions>>().Value;
        if (!ReferenceEquals(current, original) || current.Region != owner.ToString() ||
            !Valid(singleton) || config["Catalog:Region"] != "public")
            return Results.StatusCode(500);
        return Results.Text(owner.ToString());
    }

    private sealed record Profile(string Inventory)
    {
        public int Arrived;
        public TaskCompletionSource All { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}

public sealed class CatalogOptions
{
    public string? Region { get; set; }
    public string? Priority { get; set; }
    public PagingOptions Pagination { get; set; } = new();
}

public sealed class PagingOptions
{
    public int PageSize { get; set; }
    public int MaxPages { get; set; }
}
