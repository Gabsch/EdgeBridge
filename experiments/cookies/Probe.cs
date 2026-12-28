using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TicketCheck;

// Synthetic identities, issued unconditionally to the local driver. Never deploy this fixture.
public static class Probe
{
    private const string Scheme = CookieAuthenticationDefaults.AuthenticationScheme;

    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddAuthentication(Scheme).AddCookie(options =>
        {
            options.Cookie.Name = "__Host-EdgeTicket";
            options.Cookie.Path = "/";
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Strict;
            options.Cookie.HttpOnly = true;
            options.SlidingExpiration = false;
            options.Events.OnRedirectToLogin = ctx =>
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return Task.CompletedTask;
            };
            options.Events.OnRedirectToAccessDenied = ctx =>
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                return Task.CompletedTask;
            };
        });
        builder.Services.AddAuthorization(options =>
            options.AddPolicy("edit", policy => policy.RequireRole("Editor")));
    }

    public static void Map(WebApplication app)
    {
        app.UseAuthentication();
        app.UseAuthorization();
        // Same application, credentials and provider. Only the purpose varies.
        // Keep this separate from cookie authentication and its ticket framing.
        var provider = app.Services.GetRequiredService<IDataProtectionProvider>();
        var expected = provider.CreateProtector("TicketCheck.Document");
        var unrelated = provider.CreateProtector("TicketCheck.Other");
        app.MapGet("/protect", () => Results.Text(expected.Protect("synthetic")));
        app.MapGet("/verify", (HttpContext http) => Verify(http, expected));
        app.MapGet("/different-purpose", (HttpContext http) => Verify(http, unrelated));
        app.MapPost("/issue/{kind}", Issue);
        app.MapGet("/private", (HttpContext http) => Results.Text(http.User.Identity!.Name!))
            .RequireAuthorization();
        app.MapGet("/edit", (HttpContext http) => Results.Text(http.User.Identity!.Name!))
            .RequireAuthorization("edit");
        app.MapPost("/logout", async (HttpContext http) =>
        {
            await http.SignOutAsync(Scheme);
            return Results.Text("signed out");
        }).RequireAuthorization();

        // Both identities must be authenticated concurrently before either may reply.
        var pair = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int arrived = 0;
        app.MapGet("/pair", async (HttpContext http) =>
        {
            if (Interlocked.Increment(ref arrived) == 2) pair.TrySetResult();
            await pair.Task.WaitAsync(TimeSpan.FromSeconds(5), http.RequestAborted);
            return Results.Text(http.User.Identity!.Name!);
        }).RequireAuthorization();
    }

    private static IResult Verify(HttpContext http, IDataProtector protector)
    {
        var proof = http.Request.Headers["X-Synthetic-Proof"].ToString();
        if (proof.Length == 0) return Results.BadRequest();
        try
        {
            return protector.Unprotect(proof) == "synthetic"
                ? Results.Text("verified") : Results.StatusCode(500);
        }
        catch (CryptographicException) { return Results.Unauthorized(); }
    }

    private static async Task<IResult> Issue(HttpContext http, string kind)
    {
        if (kind is not ("reader" or "editor" or "short")) return Results.NotFound();
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.Name, kind),
            new Claim(ClaimTypes.Role, kind == "editor" ? "Editor" : "Reader")
        ], Scheme);
        var properties = new AuthenticationProperties();
        if (kind == "short") properties.ExpiresUtc = DateTimeOffset.UtcNow.AddSeconds(4);
        await http.SignInAsync(Scheme, new ClaimsPrincipal(identity), properties);
        return Results.Text("issued");
    }
}
