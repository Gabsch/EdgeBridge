using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TicketCheck;

// Synthetic #51 application. No native sidecar. A fresh service grant per
// rollout lets the authority fence a stale Worker even if it kept its old keys.
public static class StoredTickets
{
    public static void Configure(IServiceCollection services)
    {
        services.AddHttpClient("tickets", client =>
        {
            client.Timeout = TimeSpan.FromSeconds(5);
            client.MaxResponseContentBufferSize = 4096;
        });
        services.AddOptions<CookieAuthenticationOptions>(CookieAuthenticationDefaults.AuthenticationScheme)
            .Configure<IDataProtectionProvider, IHttpClientFactory>((options, provider, factory) =>
            {
                options.SessionStore = new Store(provider.CreateProtector("TicketCheck.Stored.v1"), factory);
                options.ExpireTimeSpan = TimeSpan.FromMinutes(10);
            });
    }

    public static void Map(WebApplication app)
    {
        app.Use(async (http, next) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            // This local driver always issues a new handle. Never renew a
            // previously issued handle or replace an existing principal.
            if (http.Request.Path.StartsWithSegments("/issue") && http.Request.Headers.ContainsKey("Cookie"))
            {
                http.Response.StatusCode = 400;
                return;
            }
            try { await next(http); }
            catch (Exception ex) when (ex is HttpRequestException or JsonException or CryptographicException
                or OperationCanceledException && !http.RequestAborted.IsCancellationRequested && !http.Response.HasStarted)
            {
                http.Response.Clear();
                http.Response.Headers.CacheControl = "no-store";
                http.Response.StatusCode = 503;
            }
        });
        Probe.Map(app);
    }
}

// One immutable, purpose-bound record per login. The framework protects a
// reference in the cookie and enforces the ticket's own absolute expiration.
internal sealed class Store(IDataProtector protector, IHttpClientFactory factory) : ITicketStore
{
    private static string PathFor(string key) => Guid.TryParseExact(key, "N", out var id)
        ? "v1/state/t-" + id.ToString("N") : throw new CryptographicException();

    public Task<string> StoreAsync(AuthenticationTicket ticket) => StoreAsync(ticket, default);
    public Task<AuthenticationTicket?> RetrieveAsync(string key) => RetrieveAsync(key, default);
    public Task RemoveAsync(string key) => RemoveAsync(key, default);
    public Task RenewAsync(string key, AuthenticationTicket ticket) => throw new NotSupportedException();

    public async Task<string> StoreAsync(AuthenticationTicket ticket, CancellationToken token)
    {
        var key = Guid.NewGuid().ToString("N");
        var data = TicketSerializer.Default.Serialize(ticket);
        var value = Convert.ToBase64String(protector.CreateProtector(key).Protect(data));
        var remaining = (ticket.Properties.ExpiresUtc - DateTimeOffset.UtcNow)?.TotalMilliseconds;
        if (value.Length > 1024 || remaining is not (> 0 and <= 3600000)) throw new HttpRequestException();
        var body = new CreateRecord(0, value, checked((int)Math.Ceiling(remaining.Value)));
        using var client = factory.CreateClient("tickets");
        using var response = await client.PutAsJsonAsync(PathFor(key), body, TicketJson.Default.CreateRecord, token);
        var saved = await ReadAsync(response, token);
        if (saved.Value != value) throw new HttpRequestException();
        return key;
    }

    private static async Task<Record> ReadAsync(HttpResponseMessage response, CancellationToken token)
    {
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
        var record = await response.Content.ReadFromJsonAsync(TicketJson.Default.Record, token);
        if (record is not { Version: > 0, Value.Length: > 0 and <= 1024 }) throw new HttpRequestException();
        return record;
    }

    private async Task<(long Version, AuthenticationTicket Ticket)?> FindAsync(string key, CancellationToken token)
    {
        using var client = factory.CreateClient("tickets");
        using var response = await client.GetAsync(PathFor(key), token);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        var record = await ReadAsync(response, token);
        try
        {
            var bytes = protector.CreateProtector(key).Unprotect(Convert.FromBase64String(record.Value));
            var ticket = TicketSerializer.Default.Deserialize(bytes);
            if (ticket?.AuthenticationScheme != CookieAuthenticationDefaults.AuthenticationScheme)
                throw new CryptographicException();
            return (record.Version, ticket);
        }
        catch (FormatException) { throw new CryptographicException(); }
    }

    public async Task<AuthenticationTicket?> RetrieveAsync(string key, CancellationToken token)
        => (await FindAsync(key, token))?.Ticket;

    public async Task RemoveAsync(string key, CancellationToken token)
    {
        // Read again to obtain an authenticated revision without storing
        // mutable per-request data on the singleton ticket store.
        var existing = await FindAsync(key, token);
        if (existing is null) return;
        using var client = factory.CreateClient("tickets");
        using var request = new HttpRequestMessage(HttpMethod.Delete, PathFor(key));
        request.Headers.IfMatch.Add(new System.Net.Http.Headers.EntityTagHeaderValue(
            FormattableString.Invariant($"\"{existing.Value.Version}\"")));
        using var response = await client.SendAsync(request, token);
        if (response.StatusCode is not (HttpStatusCode.NoContent or HttpStatusCode.NotFound))
            throw new HttpRequestException();
    }
}

internal record Record(long Version, string Value);
internal record CreateRecord(long Version, string Value, int TtlMs);

[JsonSerializable(typeof(Record)), JsonSerializable(typeof(CreateRecord))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class TicketJson : JsonSerializerContext;
