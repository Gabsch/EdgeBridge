using System.Collections.Concurrent;
using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

public static class BoundaryProbe
{
    private static readonly ConcurrentDictionary<string, string> Pending = new();
    private static int created, disposed;

    private sealed class Scope : IDisposable
    {
        public Scope() => Interlocked.Increment(ref created);
        public void Dispose() => Interlocked.Increment(ref disposed);
    }

    private sealed class Stamp : DelegatingHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            request.Headers.Add("X-Stamp", "yes");
            return base.SendAsync(request, token);
        }
    }

    public static void Configure(WebApplicationBuilder builder)
    {
        // The launcher alone chooses the loopback destination.
        int port = OperatingSystem.IsBrowser() ? 80 :
            int.Parse(Environment.GetEnvironmentVariable("EDGEBRIDGE_PROBE_PORT")
                ?? throw new InvalidOperationException("Missing loopback listener."));
        var origin = new Uri($"http://127.0.0.1:{port}/probe/");
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddScoped<Scope>();
        builder.Services.AddTransient<Stamp>();
        foreach (var name in new[] { "probe", "second", "short" })
        {
            builder.Services.AddHttpClient(name, client =>
            {
                client.BaseAddress = origin;
                client.DefaultRequestHeaders.Add("X-Client", name);
                client.Timeout = TimeSpan.FromMilliseconds(name == "short" ? 300 : 15_000);
            }).AddHttpMessageHandler<Stamp>();
        }
    }

    public static void Map(WebApplication app)
    {
        app.MapGet("/stage/{key}", (string key) => Results.Text(Pending.GetValueOrDefault(key, "absent")));
        app.MapGet("/counts", () => Results.Text($"{created}/{disposed}/{Pending.Count}"));
        app.MapGet("/verify/{mode}/{key}", Verify);
    }

    private static async Task<IResult> VerifyCapacity(IHttpClientFactory factory, CancellationToken token)
    {
        using var first = factory.CreateClient("probe");
        using var second = factory.CreateClient("second");
        var held = new HttpResponseMessage?[8];
        async Task<HttpResponseMessage> Open(int slot)
        {
            var client = slot % 2 == 0 ? first : second;
            var name = slot % 2 == 0 ? "probe" : "second";
            using var request = new HttpRequestMessage(HttpMethod.Get, $"capacity/Slot{slot}/{name}");
            request.Headers.Add("X-Key", $"Slot{slot}");
            return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        }

        try
        {
            await Task.WhenAll(Enumerable.Range(0, held.Length).Select(async slot =>
            {
                held[slot] = await Open(slot);
                held[slot]!.EnsureSuccessStatusCode();
            }));
            try
            {
                using var ninth = await Open(8);
                return Results.StatusCode(500);
            }
            catch (HttpRequestException)
            {
                // Release the first client's slot and immediately reuse it on the other client.
                held[0]!.Dispose();
                using var replacement = await Open(9);
                replacement.EnsureSuccessStatusCode();
                return Results.Text("replaced");
            }
        }
        finally
        {
            foreach (var response in held) response?.Dispose();
        }
    }

    private static async Task<IResult> Verify(string mode, string key, HttpContext http)
    {
        if (key.Length > 40 || !key.All(char.IsAsciiLetterOrDigit) ||
            mode is not ("fast" or "slow" or "pair" or "post" or "status" or "retry" or "partial" or
                "discard" or "foreign" or "capacity" or "timeout" or "token" or "drop" or "dropbody" or "deadline"))
            return Results.BadRequest();

        // Applications can change this diagnostic value. It cannot identify an I/O owner.
        http.TraceIdentifier = "shared-diagnostic-id";
        var factory = http.RequestServices.GetRequiredService<IHttpClientFactory>();
        _ = http.RequestServices.GetRequiredService<Scope>();
        if (!Pending.TryAdd(key, "started")) return Results.Conflict();
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
        var token = lifetime.Token;

        async Task<string> Call(string name, string kind)
        {
            using var client = factory.CreateClient(name);
            var id = $"{kind}/{key}/{name}";
            using var request = new HttpRequestMessage(kind == "post" ? HttpMethod.Post : HttpMethod.Get, id);
            request.Headers.Add("X-Key", key);
            if (kind == "post")
            {
                request.Content = new ByteArrayContent([0, 1, 127, 128, 255]);
                request.Content.Headers.ContentType = new("application/octet-stream");
            }

            var completion = kind == "again" ? HttpCompletionOption.ResponseContentRead : HttpCompletionOption.ResponseHeadersRead;
            using var response = await client.SendAsync(request, completion, token);
            var status = kind switch
            {
                "status" => HttpStatusCode.Conflict,
                "retry" => HttpStatusCode.ServiceUnavailable,
                _ => HttpStatusCode.OK
            };
            if (response.StatusCode != status || response.Headers.GetValues("X-Reply").Single() != id ||
                response.Content.Headers.ContentType?.MediaType != "application/octet-stream")
                throw new InvalidDataException("Response metadata mismatch.");

            using var stream = await response.Content.ReadAsStreamAsync(token);
            var buffer = new byte[211];
            int total = 0;
            int read;
            while ((read = await stream.ReadAsync(buffer, token)) > 0)
            {
                for (int i = 0; i < read; i++)
                {
                    int offset = total + i;
                    if (buffer[i] != (byte)((offset + id[offset % id.Length]) % 256))
                        throw new InvalidDataException("Response bytes mismatch.");
                }
                if (total == 0)
                {
                    if (kind == "discard") return id;
                    if (kind == "token") lifetime.CancelAfter(200);
                    if (kind is "partial" or "dropbody") Pending[key] = "reading";
                }
                total += read;
            }
            if (total != 4117) throw new InvalidDataException("Response length mismatch.");
            return id;
        }

        try
        {
            if (mode == "capacity")
                return OperatingSystem.IsBrowser() ? await VerifyCapacity(factory, token) : Results.NotFound();
            if (mode == "foreign")
            {
                // Negatively test a different port only inside the isolated binding harness.
                if (!OperatingSystem.IsBrowser()) return Results.NotFound();
                using var client = factory.CreateClient("probe");
                try
                {
                    using var response = await client.GetAsync("http://127.0.0.1:81/probe/foreign", token);
                    return Results.StatusCode(500);
                }
                catch (HttpRequestException) { return Results.Text("refused"); }
            }
            if (mode == "pair")
                return Results.Text(string.Join("|", await Task.WhenAll(Call("probe", mode), Call("second", mode))));
            if (mode is "retry" or "discard")
            {
                await Call("probe", mode);
                return Results.Text(await Call("probe", "again"));
            }
            return Results.Text(await Call(mode == "timeout" ? "short" : "probe", mode));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested || mode == "timeout")
        {
            return Results.Text("canceled", statusCode: 422);
        }
        finally { Pending.TryRemove(key, out _); }
    }
}
