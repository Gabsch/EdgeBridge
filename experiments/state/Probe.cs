using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace LifetimeCheck;

// Synthetic loopback fixture. The test driver issues a fixed principal, with no identity input.
public static class Probe
{
    private const string Scheme = CookieAuthenticationDefaults.AuthenticationScheme;

    private sealed class LocalState : IHostedService
    {
        public int Starts, Stops, Hits;
        public Task StartAsync(CancellationToken _) { Starts++; return Task.CompletedTask; }
        public Task StopAsync(CancellationToken _) { Stops++; return Task.CompletedTask; }
    }

    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        var services = builder.Services;
        services.AddHelloApi();
        services.AddMemoryCache();
        services.AddDistributedMemoryCache();
        services.AddSingleton<LocalState>();
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<LocalState>());
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.AddFixedWindowLimiter("once", lease =>
            {
                lease.PermitLimit = 1;
                lease.Window = TimeSpan.FromMinutes(5);
                lease.QueueLimit = 0;
            });
        });

        services.AddAuthentication(Scheme).AddCookie(options =>
        {
            options.Cookie.Name = "__Host-EdgeProbe";
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.HttpOnly = true;
            options.Cookie.SameSite = SameSiteMode.Strict;
            options.Cookie.Path = "/";
            options.SlidingExpiration = false;
            options.Events.OnRedirectToLogin = ctx =>
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return Task.CompletedTask;
            };
        });
        services.AddAuthorization();
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            try { await next(http); }
            catch (Exception ex) when (ex.GetBaseException() is PlatformNotSupportedException platform &&
                platform.Message.Contains("Aes", StringComparison.OrdinalIgnoreCase) && !http.Response.HasStarted)
            {
                http.Response.Clear();
                http.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
                await http.Response.WriteAsync("aes-unavailable");
            }
        });
        // Keep public lifetime checks independent from the cryptographic capability.
        app.Map("/public", branch =>
        {
            branch.UseRouting();
            branch.UseRateLimiter();
            branch.UseEndpoints(routes =>
            {
                routes.MapGet("/state", Inspect);
                routes.MapGet("/protection", (HttpContext http) =>
                {
                    var protector = http.RequestServices.GetRequiredService<IDataProtectionProvider>()
                        .CreateProtector("LifetimeCheck.RoundTrip");
                    return Results.Text(protector.Unprotect(protector.Protect("synthetic")) == "synthetic" ? "ok" : "failed");
                });
                routes.MapGet("/limit", () => Results.Text("admitted")).RequireRateLimiting("once");
            });
        });
        app.UseRouting();
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapGet("/private", (HttpContext http) =>
            http.User.Identity?.Name == "synthetic" ? Results.Text("accepted") : Results.Unauthorized())
            .RequireAuthorization();
        app.MapPost("/issue", async (HttpContext http) =>
        {
            var identity = new ClaimsIdentity([new Claim(ClaimTypes.Name, "synthetic")], Scheme);
            await http.SignInAsync(Scheme, new ClaimsPrincipal(identity));
            return Results.Text("issued");
        });
    }

    public static bool Stopped(IServiceProvider services)
    {
        var state = services.GetRequiredService<LocalState>();
        return state.Starts == 1 && state.Stops == 1;
    }

    private static async Task Inspect(HttpContext http)
    {
        var services = http.RequestServices;
        var state = services.GetRequiredService<LocalState>();
        var cache = services.GetRequiredService<IMemoryCache>();
        var sessionStore = services.GetRequiredService<IDistributedCache>();
        int memory = cache.Get<int>("hit") + 1;
        cache.Set("hit", memory);
        var prior = await sessionStore.GetStringAsync("hit", http.RequestAborted);
        int store = prior is null ? 1 : int.Parse(prior) + 1;
        await sessionStore.SetStringAsync("hit", store.ToString(), http.RequestAborted);
        await http.Response.WriteAsync($"{state.Starts}/{state.Stops}/{Interlocked.Increment(ref state.Hits)}/{memory}/{store}");
    }
}
