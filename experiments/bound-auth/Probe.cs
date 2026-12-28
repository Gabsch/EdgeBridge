using System.Net;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace IdentityCheck;

// This loopback fixture trusts exactly one configured verifier. The application
// receives no issuer credentials, session store or Data Protection keys.
public static class Probe
{
    internal const string Name = "Verifier";
    internal const string Cookie = "__Host-Authority";
    internal const string Issuer = "EdgeBridge.Loopback";

    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddHttpClient(Name, client =>
        {
            client.MaxResponseContentBufferSize = 128;
            client.Timeout = TimeSpan.FromSeconds(5);
        });
        builder.Services.AddAuthentication(Name)
            .AddScheme<AuthenticationSchemeOptions, Verifier>(Name, _ => { });
        builder.Services.AddAuthorization(options =>
            options.AddPolicy("edit", policy => policy.RequireRole("Editor")));
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            try { await next(http); }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException
                && !http.RequestAborted.IsCancellationRequested && !http.Response.HasStarted)
            {
                http.Response.Clear();
                http.Response.Headers.CacheControl = "no-store";
                http.Response.StatusCode = 503;
            }
        });
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapGet("/private", (HttpContext http) => Results.Text(http.User.Identity!.Name!))
            .RequireAuthorization();
        app.MapGet("/edit", (HttpContext http) => Results.Text(http.User.Identity!.Name!))
            .RequireAuthorization("edit");
        app.MapPost("/logout", Logout).RequireAuthorization();
    }

    private static async Task<IResult> Logout(HttpContext http, IHttpClientFactory factory)
    {
        // Test driver only. A deployment needs its own antiforgery policy.
        if (http.Request.Headers.ContainsKey("Origin") ||
            !http.Request.Headers["X-Local-Action"].Equals("logout")) return Results.BadRequest();
        using var client = factory.CreateClient(Name);
        using var content = new StringContent(http.Request.Cookies[Cookie]!);
        using var reply = await client.PostAsync("logout", content, http.RequestAborted);
        if (reply.StatusCode != HttpStatusCode.OK || reply.Headers.Contains("Set-Cookie") ||
            (await reply.Content.ReadAsByteArrayAsync(http.RequestAborted)).Length != 0)
            return Results.StatusCode(503);
        http.Response.Cookies.Delete(Cookie, new CookieOptions
        {
            Path = "/", Secure = true, HttpOnly = true, SameSite = SameSiteMode.Strict
        });
        return Results.NoContent();
    }
}

internal sealed class Verifier(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger,
    UrlEncoder encoder, IHttpClientFactory factory) :
    AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Cookies.TryGetValue(Probe.Cookie, out var value)) return AuthenticateResult.NoResult();
        // Reject ambiguous, quoted, encoded or noncanonical credentials. No caller
        // headers, forwarding metadata or other cookies cross this boundary.
        var candidates = Request.Headers.Cookie.SelectMany(line => (line ?? "").Split(';'))
            .Select(pair => pair.Trim()).Where(pair => pair.StartsWith(Probe.Cookie + "=",
                StringComparison.OrdinalIgnoreCase)).ToArray();
        if (candidates.Length != 1 || candidates[0] != Probe.Cookie + "=" + value ||
            value.Length is < 1 or > 4096 || value.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not '-' and not '_'))
            return AuthenticateResult.Fail("Invalid ticket.");

        using var client = factory.CreateClient(Probe.Name);
        using var body = new StringContent(value);
        using var reply = await client.PostAsync("verify", body, Context.RequestAborted);
        if (reply.Headers.Contains("Set-Cookie"))
            throw new HttpRequestException("Unexpected verifier cookie.");
        if (reply.StatusCode == HttpStatusCode.Unauthorized) return AuthenticateResult.Fail("Ticket refused.");
        if (reply.StatusCode != HttpStatusCode.OK ||
            !reply.Headers.TryGetValues("X-Verified-Issuer", out var issuer) || !issuer.SequenceEqual([Probe.Issuer]) ||
            !reply.Headers.TryGetValues("X-Verified-Audience", out var audience) || !audience.SequenceEqual(["EdgeBridge"]))
            throw new HttpRequestException("Untrusted verifier response.");
        var data = await reply.Content.ReadAsByteArrayAsync(Context.RequestAborted);
        var subject = data.AsSpan().SequenceEqual("reader"u8) ? "reader" :
            data.AsSpan().SequenceEqual("editor"u8) ? "editor" :
            data.AsSpan().SequenceEqual("short"u8) ? "short" :
            throw new HttpRequestException("Unknown test principal.");
        // Fixed synthetic subject mapping. Authorization remains an application decision.
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.Name, subject, ClaimValueTypes.String, Probe.Issuer),
            new Claim(ClaimTypes.Role, subject == "editor" ? "Editor" : "Reader", ClaimValueTypes.String, Probe.Issuer)
        ], Scheme.Name);
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name));
    }
}
