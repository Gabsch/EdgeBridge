#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace EdgeBridge.Hosting;

public static partial class WorkerHost
{
    private sealed record BindingOrigin(Uri Address);

    /// <summary>
    /// Select HTTP_ORIGIN as the primary handler of a named client, after the application's
    /// AddHttpClient registration. All such clients share one configured authority.
    /// Supports asynchronous calls within an active request. No cookie jar, automatic
    /// redirects, upgrades, raw sockets or protocol negotiation. Dispose every response.
    /// </summary>
    public static IHttpClientBuilder AddEdgeBridgeHttpClient(this IServiceCollection services,
        string name, Uri origin)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(origin);
        if (!origin.IsAbsoluteUri || origin.Host.Length == 0 || origin.UserInfo.Length != 0 ||
            origin.PathAndQuery != "/" || origin.Fragment.Length != 0 ||
            !(origin.Scheme == "https" || (origin.Scheme == "http" &&
                origin.Host is "localhost" or "127.0.0.1" or "[::1]")))
            throw new ArgumentException("Expected an HTTPS origin or loopback HTTP origin.", nameof(origin));

        var prior = services.FirstOrDefault(d => d.ServiceType == typeof(BindingOrigin));
        if (prior is null) services.AddSingleton(new BindingOrigin(origin));
        else if (prior.ImplementationInstance is not BindingOrigin known || known.Address != origin)
            throw new InvalidOperationException("HTTP_ORIGIN supports one origin per Worker.");

        services.AddHttpContextAccessor();
        return services.AddHttpClient(name, client => client.BaseAddress ??= origin)
            .ConfigurePrimaryHttpMessageHandler(sp =>
                new OwnerHandler(sp.GetRequiredService<IHttpContextAccessor>(), origin));
    }

    [JSImport("http", "edgebridge")]
    internal static partial void Http(string owner, string exchange, string op, string value);

    [JSImport("httpCancel", "edgebridge")]
    internal static partial void HttpCancel(string owner, string exchange);

    // A Mono import may be running on another invocation's stack. Post
    // synchronously and resume only from the owning invocation's reply.
    private static readonly Dictionary<(string Owner, string Exchange), TaskCompletionSource<string?>> PendingHttp = new();

    [JSExport]
    public static void HttpReply(string owner, string exchange, string? value)
    {
        if (PendingHttp.Remove((owner, exchange), out var reply)) reply.TrySetResult(value);
    }

    // IHttpClientFactory pools the handler in its own scope. Resolve the real
    // request's identity for each send, even for an already-created client.
    private static RequestOrigin CurrentOwner(IHttpContextAccessor accessor) =>
        accessor.HttpContext?.RequestServices.GetRequiredService<RequestOrigin>()
        ?? throw new InvalidOperationException("HTTP_ORIGIN requires an active Worker request.");

    // Share the eight slots across named clients in this request, including
    // uploads still being serialized and responses whose body is unread.
    private sealed partial class RequestOrigin : IDisposable
    {
        private int activeHttp;

        public string ReserveHttp()
        {
            var id = Id ?? throw new InvalidOperationException("Missing Worker invocation.");
            if (Interlocked.Increment(ref activeHttp) <= 8) return id;
            ReleaseHttp();
            throw new HttpRequestException("HTTP_ORIGIN permits eight active exchanges per request.");
        }

        public void ReleaseHttp() => Interlocked.Decrement(ref activeHttp);

        public void Dispose()
        {
            var id = Id;
            Id = null;
            // A disposed stream can release its slot before its final reply.
            if (id is null || PendingHttp.Count == 0) return;
            List<string>? abandoned = null;
            foreach (var (key, _) in PendingHttp)
                if (key.Owner == id) (abandoned ??= []).Add(key.Exchange);
            if (abandoned is not null)
                foreach (var exchange in abandoned) HttpReply(id, exchange, null);
        }
    }

    private sealed class OwnerHandler(IHttpContextAccessor accessor, Uri origin) : HttpMessageHandler
    {
        private const int RequestLimit = 65536;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            var owner = CurrentOwner(accessor);
            var uri = request.RequestUri;
            if (uri is null || !uri.IsAbsoluteUri || uri.Scheme != origin.Scheme ||
                !uri.IdnHost.Equals(origin.IdnHost, StringComparison.OrdinalIgnoreCase) || uri.Port != origin.Port ||
                uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 || Encoding.UTF8.GetByteCount(uri.AbsoluteUri) > 8192)
                throw new HttpRequestException("Request URI outside the configured HTTP_ORIGIN contract.");
            if (request.VersionPolicy != HttpVersionPolicy.RequestVersionOrLower)
                throw new HttpRequestException("HTTP_ORIGIN cannot guarantee an HTTP protocol version.");
            var method = request.Method.Method;
            if (method is not ("GET" or "HEAD" or "POST" or "PUT" or "PATCH" or "DELETE" or "OPTIONS") ||
                (method is "GET" or "HEAD" && request.Content is not null))
                throw new HttpRequestException("Unsupported HTTP_ORIGIN method or body.");

            var stream = new OwnerStream(accessor, owner);
            try
            {
                var headers = RequestHeaders(request);
                var body = request.Content is null ? null : await BufferAsync(request.Content, token);
                var wire = JsonSerializer.Serialize(new OriginRequest(method, uri.AbsoluteUri, headers, body),
                    OriginJson.Default.OriginRequest);
                var raw = await stream.CallAsync("open", wire, token);
                var result = JsonSerializer.Deserialize(raw, OriginJson.Default.OriginResponse);
                if (result?.Headers is null || result.Status is < 200 or > 599)
                    throw new HttpRequestException("Invalid HTTP_ORIGIN response.");
                var response = new HttpResponseMessage((HttpStatusCode)result.Status)
                {
                    RequestMessage = request,
                    Content = new StreamContent(stream)
                };
                foreach (var (name, values) in result.Headers)
                {
                    if (name.Equals("Content-Encoding", StringComparison.OrdinalIgnoreCase) &&
                        !values.All(s => s.Equals("identity", StringComparison.OrdinalIgnoreCase)))
                        throw new HttpRequestException("Encoded HTTP_ORIGIN responses are unsupported.");
                    if (!response.Headers.TryAddWithoutValidation(name, values) &&
                        !response.Content.Headers.TryAddWithoutValidation(name, values))
                        throw new HttpRequestException("Invalid HTTP_ORIGIN response header.");
                }
                return response;
            }
            catch
            {
                stream.Dispose();
                throw;
            }
        }

        private static Dictionary<string, string[]> RequestHeaders(HttpRequestMessage request)
        {
            var fields = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
            int remaining = 16384, count = 0;
            void Append(HttpHeaders headers)
            {
                foreach (var (name, values) in headers.NonValidated)
                {
                    if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) continue;
                    if (name.ToLowerInvariant() is "host" or "connection" or "keep-alive" or "upgrade" or
                        "proxy-connection" or "proxy-authorization" or "transfer-encoding" or "te" or "trailer")
                        throw new HttpRequestException("Unsupported HTTP_ORIGIN transport header.");
                    foreach (var value in values)
                    {
                        if (++count > 100 || value.Length > remaining || name.Length > remaining ||
                            (remaining -= Encoding.UTF8.GetByteCount(name) + Encoding.UTF8.GetByteCount(value) + 4) < 0 ||
                            value.AsSpan().ContainsAny('\r', '\n', '\0'))
                            throw new HttpRequestException("Invalid or oversized HTTP_ORIGIN headers.");
                    }
                    if (!fields.TryAdd(name, values.ToArray()))
                        throw new HttpRequestException("Duplicate HTTP_ORIGIN header.");
                }
            }
            Append(request.Headers);
            if (request.Content is not null) Append(request.Content.Headers);
            return fields;
        }

        private static async Task<string> BufferAsync(HttpContent content, CancellationToken token)
        {
            var length = content.Headers.ContentLength;
            if (length is < 0 or > RequestLimit) throw new HttpRequestException("HTTP_ORIGIN request too large.");
            // A non-expandable destination also bounds content of unknown length.
            var bytes = new byte[(int)(length ?? RequestLimit)];
            using var buffer = new MemoryStream(bytes, writable: true);
            buffer.SetLength(0);
            try { await content.CopyToAsync(buffer, token); }
            catch (NotSupportedException error)
            {
                throw new HttpRequestException("HTTP_ORIGIN request exceeds its body budget.", error);
            }
            if (length.HasValue && length != buffer.Length)
                throw new HttpRequestException("HTTP_ORIGIN request length mismatch.");
            return Convert.ToBase64String(bytes, 0, (int)buffer.Length);
        }
    }

    // One exchange per response. No Worker I/O object crosses into managed
    // code. Read only on demand and let disposal cancel unread host bytes.
    private sealed class OwnerStream(IHttpContextAccessor accessor, RequestOrigin scope) : Stream
    {
        private readonly string exchange = Guid.NewGuid().ToString("N");
        private readonly string owner = scope.ReserveHttp();
        private ReadOnlyMemory<byte> chunk;
        private int remaining = 262144;
        private bool started, disposed, reading, eof;

        public async Task<string> CallAsync(string op, string value, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (scope.Id != owner) throw new HttpRequestException("Inactive HTTP_ORIGIN request.");
            using var registration = token.UnsafeRegister(static s => ((OwnerStream)s!).Dispose(), this);
            var reply = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
            PendingHttp.Add((owner, exchange), reply);
            try
            {
                started = true;
                Http(owner, exchange, op, value);
            }
            catch (Exception error)
            {
                PendingHttp.Remove((owner, exchange));
                token.ThrowIfCancellationRequested();
                throw new HttpRequestException("HTTP_ORIGIN post failed.", error);
            }
            var result = await reply.Task;
            token.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(disposed, this);
            return result ?? throw new HttpRequestException("HTTP_ORIGIN exchange failed.");
        }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (reading || CurrentOwner(accessor) != scope)
                throw new InvalidOperationException("Concurrent or cross-owner HTTP_ORIGIN read.");
            reading = true;
            try
            {
                token.ThrowIfCancellationRequested();
                if (eof || buffer.IsEmpty) return 0;
                if (chunk.IsEmpty)
                {
                    var value = await CallAsync("read", "", token);
                    if (value.Length == 0)
                    {
                        eof = true;
                        scope.ReleaseHttp();
                        return 0;
                    }
                    if (value.Length > 43692) throw new IOException("Oversized HTTP_ORIGIN chunk.");
                    chunk = Convert.FromBase64String(value);
                    if (chunk.Length is 0 or > 32768 || (remaining -= chunk.Length) < 0)
                        throw new IOException("HTTP_ORIGIN response exceeds its body budget.");
                }
                var count = Math.Min(buffer.Length, chunk.Length);
                chunk[..count].CopyTo(buffer);
                chunk = chunk[count..];
                return count;
            }
            catch
            {
                Dispose();
                throw;
            }
            finally { reading = false; }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !disposed)
            {
                disposed = true;
                chunk = default;
                if (!eof)
                {
                    scope.ReleaseHttp();
                    if (started) HttpCancel(owner, exchange);
                }
            }
            base.Dispose(disposing);
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken token) =>
            ReadAsync(buffer.AsMemory(offset, count), token).AsTask();
        public override bool CanRead => !disposed;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException("Use ReadAsync.");
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void Flush() => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}

internal sealed record OriginRequest(string Method, string Url, Dictionary<string, string[]> Headers, string? Body);
internal sealed record OriginResponse(int Status, Dictionary<string, string[]> Headers);

[JsonSerializable(typeof(OriginRequest))]
[JsonSerializable(typeof(OriginResponse))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class OriginJson : JsonSerializerContext;
