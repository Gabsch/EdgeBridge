using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Session;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;

namespace SessionCheck;

public static class SessionProbe
{
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddHttpClient("sessions", options =>
        {
            options.MaxResponseContentBufferSize = 4096;
            options.Timeout = TimeSpan.FromSeconds(5);
        });
        builder.Services.AddSession(options =>
        {
            options.Cookie.Name = "__Host-Session";
            options.Cookie.Path = "/";
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Strict;
            options.IdleTimeout = TimeSpan.FromSeconds(15);
            options.IOTimeout = TimeSpan.FromSeconds(5);
        });
        builder.Services.Replace(ServiceDescriptor.Singleton<ISessionStore, BoundStore>());
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            http.Response.OnStarting(() =>
            {
                http.Response.Headers.CacheControl = "no-store";
                if (http.Response.StatusCode >= 400) http.Response.Headers.Remove("Set-Cookie");
                return Task.CompletedTask;
            });
            await next(http);
        });
        app.UseSession();
        app.MapGet("/contract", async (HttpContext http, CancellationToken token) =>
        {
            var session = http.Session;
            try { session.SetString("draft", "too-early"); return Results.StatusCode(500); }
            catch (InvalidOperationException) { }
            await session.LoadAsync(token);
            await session.CommitAsync(token);
            try { session.SetString("draft", "too-late"); return Results.StatusCode(500); }
            catch (InvalidOperationException) { return Results.NoContent(); }
        });
        app.MapGet("/session", (HttpContext http, CancellationToken _) => Access(http, null, false));
        app.MapDelete("/session", (HttpContext http, CancellationToken _) => Access(http, null, false));
        app.MapPut("/session/{value}", (HttpContext http, string value) => Access(http, value, false));
        app.MapPut("/race/{value}", (HttpContext http, string value) => Access(http, value, true));
    }

    // One fixed two-request barrier per disposable test host. Both writers
    // must finish loading the same revision before either tries to commit.
    private static readonly TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static int arrivals;

    private static async Task<IResult> Access(HttpContext http, string? value, bool race)
    {
        if (value is not null && (value.Length > 40 || !value.All(c => char.IsAsciiLetterOrDigit(c) || c == '-')))
            return Results.BadRequest();
        var session = http.Session;
        var token = http.RequestAborted;
        var clear = HttpMethods.IsDelete(http.Request.Method);
        try
        {
            await session.LoadAsync(token);
            if (race)
            {
                if (Interlocked.Increment(ref arrivals) == 2) release.TrySetResult();
                await release.Task.WaitAsync(TimeSpan.FromSeconds(5), token);
            }
            if (clear) session.Clear();
            if (value is not null) session.SetString("draft", value);
            var result = session.GetString("draft") ?? "empty";
            // The default middleware logs finalization failures after the endpoint
            // has run. Observe storage failure before choosing an HTTP success.
            await session.CommitAsync(token);
            return clear ? Results.NoContent() : Results.Text(result);
        }
        catch (RevisionConflict) { return Results.StatusCode(409); }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or CryptographicException
            or FormatException or TimeoutException or OperationCanceledException && !token.IsCancellationRequested)
        {
            return Results.StatusCode(503);
        }
        finally
        {
            // A failed load, cancellation or partial edit must not cause
            // SessionMiddleware to renew or write during its own finally.
            BoundStore.End(session);
        }
    }
}

internal sealed class RevisionConflict : Exception;

internal sealed class BoundStore(IHttpClientFactory factory, ILoggerFactory logger, IDataProtectionProvider protection)
    : ISessionStore
{
    public ISession Create(string sessionKey, TimeSpan idleTimeout, TimeSpan ioTimeout,
        Func<bool> tryEstablishSession, bool isNewSessionKey)
    {
        var cache = new SessionCache(factory, sessionKey, idleTimeout,
            protection.CreateProtector("SessionCheck.Record.v1", sessionKey));
        var session = new DistributedSession(cache, sessionKey, idleTimeout, ioTimeout,
            tryEstablishSession, logger, isNewSessionKey);
        return new OneCommit(session);
    }

    internal static void End(ISession session) => ((OneCommit)session).End();

    // Exactly one explicit attempt. Neither a conflict nor an ambiguous failure
    // may become an unconditional second write during middleware cleanup.
    private sealed class OneCommit(ISession session) : ISession
    {
        private bool loaded, attempted;
        public void End() => attempted = true;
        private ISession Active => loaded && !attempted ? session :
            throw new InvalidOperationException("Access session data between LoadAsync and CommitAsync.");
        public string Id => Active.Id;
        public bool IsAvailable => Active.IsAvailable;
        public IEnumerable<string> Keys => Active.Keys;
        public async Task LoadAsync(CancellationToken token = default)
        {
            if (attempted) throw new InvalidOperationException("Session already committed.");
            await session.LoadAsync(token);
            loaded = true;
        }
        public Task CommitAsync(CancellationToken token = default)
        {
            if (attempted || !loaded) return Task.CompletedTask;
            attempted = true;
            return session.CommitAsync(token);
        }
        public void Clear() => Active.Clear();
        public void Remove(string key) => Active.Remove(key);
        public void Set(string key, byte[] value) => Active.Set(key, value);
        public bool TryGetValue(string key, [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out byte[]? value)
            => Active.TryGetValue(key, out value);
    }
}

// One cache view for one framework session on one request. Never register as
// a general IDistributedCache. Only the asynchronous session operations apply.
internal sealed class SessionCache(IHttpClientFactory factory, string sessionKey, TimeSpan idle,
    IDataProtector protector) : IDistributedCache
{
    private readonly string path = "v1/state/s-" + Guid.ParseExact(sessionKey, "D").ToString("N");
    private bool loaded;
    private Snapshot? current;

    private void Check(string key)
    {
        if (key != sessionKey) throw new InvalidOperationException();
    }

    public async Task<byte[]?> GetAsync(string key, CancellationToken token = default)
    {
        Check(key);
        if (!loaded)
        {
            using var client = factory.CreateClient("sessions");
            using var response = await client.GetAsync(path, token);
            if (response.StatusCode != HttpStatusCode.NotFound)
            {
                if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
                var item = await response.Content.ReadFromJsonAsync(StateJson.Default.Snapshot, token);
                if (item is not { Version: > 0, Value.Length: > 0 }) throw new HttpRequestException();
                current = item;
            }
            loaded = true;
        }
        return current is null ? null : protector.Unprotect(Convert.FromBase64String(current.Value));
    }

    public Task SetAsync(string key, byte[] value, DistributedCacheEntryOptions options, CancellationToken token = default)
    {
        Check(key);
        if (!loaded || options.SlidingExpiration != idle || options.AbsoluteExpiration is not null ||
            options.AbsoluteExpirationRelativeToNow is not null) throw new NotSupportedException();
        return WriteAsync(Convert.ToBase64String(protector.Protect(value)), token);
    }

    public async Task RefreshAsync(string key, CancellationToken token = default)
    {
        Check(key);
        // Renew only an existing version. An expired or replaced record cannot
        // be resurrected by another request finishing an earlier read.
        if (current is null) return;
        using var client = factory.CreateClient("sessions");
        using var request = new HttpRequestMessage(HttpMethod.Post, path.Replace("/state/", "/refresh/"));
        request.Headers.IfMatch.Add(new System.Net.Http.Headers.EntityTagHeaderValue(
            FormattableString.Invariant($"\"{current.Version}\"")));
        request.Headers.Add("X-State-TTL-Ms", checked((int)idle.TotalMilliseconds).ToString(
            System.Globalization.CultureInfo.InvariantCulture));
        using var response = await client.SendAsync(request, token);
        if (response.StatusCode == HttpStatusCode.Conflict) throw new RevisionConflict();
        if (response.StatusCode != HttpStatusCode.NoContent) throw new HttpRequestException();
    }

    private async Task WriteAsync(string value, CancellationToken token)
    {
        var write = new Mutation(current?.Version ?? 0, value, checked((int)idle.TotalMilliseconds));
        using var client = factory.CreateClient("sessions");
        using var response = await client.PutAsJsonAsync(path, write, StateJson.Default.Mutation, token);
        if (response.StatusCode == HttpStatusCode.Conflict) throw new RevisionConflict();
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
        var result = await response.Content.ReadFromJsonAsync(StateJson.Default.Snapshot, token);
        if (result is null || result.Version <= write.Version || result.Value != value) throw new HttpRequestException();
        current = result;
    }

    public byte[]? Get(string key) => throw new NotSupportedException();
    public void Set(string key, byte[] value, DistributedCacheEntryOptions options) => throw new NotSupportedException();
    public void Refresh(string key) => throw new NotSupportedException();
    public void Remove(string key) => throw new NotSupportedException();
    public Task RemoveAsync(string key, CancellationToken token = default) => throw new NotSupportedException();
}

internal record Snapshot(long Version, string Value);
internal record Mutation(long Version, string Value, int TtlMs);

[JsonSerializable(typeof(Mutation)), JsonSerializable(typeof(Snapshot))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class StateJson : JsonSerializerContext;
