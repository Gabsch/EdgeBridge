// Disposable loopback experiment. Never expose its synthetic sign-in endpoint.
using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Xml.Linq;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Net.Http.Headers;

const string Scheme = CookieAuthenticationDefaults.AuthenticationScheme;
const string Cookie = "__Host-Authority";
const string Issuer = "EdgeBridge.Loopback";

try
{
    if (!OperatingSystem.IsLinux() || args is not [string command] ||
        command is not ("prepare" or "rotate" or "revoke-old" or "serve")) return 78;
    var root = Environment.GetEnvironmentVariable("AUTH_ROOT");
    var password = Environment.GetEnvironmentVariable("AUTH_CERT_PASSWORD");
    var application = Environment.GetEnvironmentVariable("AUTH_APP") ?? "EdgeBridge";
    if (string.IsNullOrWhiteSpace(root) || !Path.IsPathFullyQualified(root) || !Directory.Exists(root) ||
        File.GetUnixFileMode(root) != (UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute) ||
        string.IsNullOrWhiteSpace(password) || password.Length < 32 || application.Length is < 1 or > 64 ||
        !application.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-')) return 78;
    var ring = new DirectoryInfo(Path.Combine(root, "ring"));
    var sessions = Path.Combine(root, "sessions");
    var pfx = Path.Combine(root, "disposable.pfx");
    var lease = Path.Combine(root, "lease");
    if (command == "prepare")
    {
        if (Directory.EnumerateFileSystemEntries(root).Any()) return 78;
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest("CN=Loopback only", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var fresh = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddHours(1));
        using var file = new FileStream(pfx, new FileStreamOptions
        {
            Access = FileAccess.Write, Mode = FileMode.CreateNew,
            UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite
        });
        file.Write(fresh.Export(X509ContentType.Pfx, password));
        ring.Create();
        Directory.CreateDirectory(sessions);
        File.Create(lease).Dispose();
    }
    if (!ring.Exists || !Directory.Exists(sessions)) return 78;

    // Data Protection caches are per process. Require all serving processes to
    // release their shared lock before a local maintenance command may proceed.
    using var held = File.Open(lease, FileMode.Open, FileAccess.Read, command == "serve" ? FileShare.Read : FileShare.None);
    using var cert = X509CertificateLoader.LoadPkcs12FromFile(pfx, password, X509KeyStorageFlags.EphemeralKeySet);
    if (!cert.HasPrivateKey || DateTime.UtcNow < cert.NotBefore.ToUniversalTime() ||
        DateTime.UtcNow >= cert.NotAfter.ToUniversalTime()) return 78;
    foreach (var file in ring.EnumerateFiles("key-*.xml"))
        if (!XDocument.Load(file.FullName).Descendants().Any(n => n.Name.LocalName == "encryptedSecret")) return 78;

    var builder = WebApplication.CreateBuilder();
    builder.Configuration.Sources.Clear();
    builder.Logging.ClearProviders();
    builder.WebHost.ConfigureKestrel(options =>
    {
        options.Listen(IPAddress.Loopback, 0);
        options.Limits.MaxRequestBodySize = 4096;
    });
    builder.Services.AddDataProtection().SetApplicationName(application)
        .PersistKeysToFileSystem(ring).ProtectKeysWithCertificate(cert)
        .UnprotectKeysWithAnyCertificate(cert).DisableAutomaticKeyGeneration();
    builder.Services.AddAuthentication(Scheme).AddCookie(Scheme, options =>
    {
        options.Cookie.Name = Cookie;
        options.Cookie.Path = "/";
        options.Cookie.HttpOnly = true;
        options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
        options.Cookie.SameSite = Microsoft.AspNetCore.Http.SameSiteMode.Strict;
        options.SlidingExpiration = false;
        options.ExpireTimeSpan = TimeSpan.FromMinutes(10);
    });
    builder.Services.AddOptions<CookieAuthenticationOptions>(Scheme)
        .Configure<IDataProtectionProvider>((options, provider) =>
            options.SessionStore = new Sessions(sessions, provider.CreateProtector("Authority.Sessions.v1")));
    await using var app = builder.Build();
    var manager = app.Services.GetRequiredService<IKeyManager>();
    var now = DateTimeOffset.UtcNow;
    var keys = manager.GetAllKeys().Where(k => !k.IsRevoked).OrderByDescending(k => k.ActivationDate).ToArray();
    if (command == "prepare" || command == "rotate")
    {
        if (command == "rotate" && (keys.Length == 0 || keys[0].ActivationDate >= now)) return 78;
        manager.CreateNewKey(now, now.AddDays(30));
        return 0;
    }
    if (keys.Length == 0 || keys[0].ActivationDate > now || keys[0].ExpirationDate <= now ||
        keys.Any(k => k.CreateEncryptor() is null)) return 78;
    if (command == "revoke-old")
    {
        if (keys.Length < 2) return 78;
        foreach (var previous in keys.Skip(1)) manager.RevokeKey(previous.KeyId, "Loopback rollover");
        return 0;
    }

    static byte[] Credential(string name)
    {
        var client = Environment.GetEnvironmentVariable(name);
        if (client is not { Length: >= 32 and <= 128 } ||
            !client.All(c => char.IsAsciiLetterOrDigit(c) || "-_+/=".Contains(c)))
            throw new InvalidOperationException();
        return Encoding.ASCII.GetBytes("Bearer " + client);
    }
    var verifier = Credential("AUTH_CLIENT");
    var issuer = Credential("AUTH_ISSUER_CLIENT");
    if (CryptographicOperations.FixedTimeEquals(verifier, issuer)) return 78;
    app.UseRouting();
    app.Use(async (http, next) =>
    {
        var request = http.Request;
        http.Response.Headers.CacheControl = "no-store";
        var issuing = http.GetEndpoint()?.Metadata.GetMetadata<Issuance>() is not null;
        var expected = issuing ? issuer : verifier;
        if (request.Headers.Authorization.Count != 1 ||
            !CryptographicOperations.FixedTimeEquals(expected, Encoding.UTF8.GetBytes(request.Headers.Authorization.ToString())))
        {
            http.Response.StatusCode = 403;
            return;
        }
        // Only the explicit UTF-8 body may supply a user credential.
        if (request.Headers.ContainsKey(HeaderNames.Cookie))
        {
            http.Response.StatusCode = 400;
            return;
        }
        try
        {
            if (!issuing)
            {
                using var input = new MemoryStream();
                await request.Body.CopyToAsync(input, http.RequestAborted);
                var value = Encoding.UTF8.GetString(input.ToArray());
                if (value.Length == 0 || !value.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
                {
                    http.Response.StatusCode = 401;
                    return;
                }
                request.Headers.Cookie = Cookie + "=" + value;
            }
            await next();
        }
        catch (BadHttpRequestException error) when (!http.Response.HasStarted)
        {
            http.Response.StatusCode = error.StatusCode;
        }
        catch (Exception error) when (!http.Response.HasStarted &&
            error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            http.Response.Headers.Remove(HeaderNames.SetCookie);
            http.Response.StatusCode = 503;
        }
    });
    app.UseAuthentication();
    app.MapPost("/issue/{kind}", async (HttpContext http, string kind) =>
    {
        if (kind is not ("reader" or "editor" or "short")) return Results.NotFound();
        if (DateTimeOffset.UtcNow >= keys[0].ExpirationDate || DateTime.UtcNow >= cert.NotAfter.ToUniversalTime())
            return Results.StatusCode(503);
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.Name, kind), new Claim("iss", Issuer), new Claim("aud", application)
        ], Scheme);
        var properties = new AuthenticationProperties();
        if (kind == "short") properties.ExpiresUtc = DateTimeOffset.UtcNow.AddSeconds(5);
        await http.SignInAsync(Scheme, new ClaimsPrincipal(identity), properties);
        var header = SetCookieHeaderValue.Parse(http.Response.Headers.SetCookie.Single());
        http.Response.Headers.Remove(HeaderNames.SetCookie);
        return Results.Text(header.Value.ToString());
    }).WithMetadata(new Issuance());
    foreach (var route in new[] { "/verify", "/logout" })
        app.MapPost(route, async (HttpContext http) =>
        {
            if (http.User.Identity?.IsAuthenticated != true ||
                !http.User.HasClaim("iss", Issuer) || !http.User.HasClaim("aud", application) ||
                http.User.Identity.Name is not ("reader" or "editor" or "short")) return Results.Unauthorized();
            if (route == "/verify")
            {
                http.Response.Headers["X-Verified-Issuer"] = Issuer;
                http.Response.Headers["X-Verified-Audience"] = application;
                return Results.Text(http.User.Identity.Name);
            }
            await http.SignOutAsync(Scheme);
            http.Response.Headers.Remove(HeaderNames.SetCookie);
            return Results.Ok();
        });
    await app.StartAsync();
    Console.WriteLine(new Uri(app.Urls.Single()).Port);
    await app.WaitForShutdownAsync();
    return 0;
}
catch
{
    // Do not write secrets or paths from startup exceptions.
    return 78;
}

// Select credentials from the routed endpoint, never from a caller's path prefix.
sealed class Issuance { }

// One Linux filesystem shared by all native authorities. Only authenticated
// cookie handles reach this store. Bind each protected record to its own handle.
sealed class Sessions(string directory, IDataProtector protector) : ITicketStore
{
    private string Location(string key) => Path.Combine(directory, Guid.ParseExact(key, "N").ToString("N"));

    public async Task<string> StoreAsync(AuthenticationTicket ticket)
    {
        var key = Guid.NewGuid().ToString("N");
        var data = protector.CreateProtector(key).Protect(TicketSerializer.Default.Serialize(ticket));
        await using var stream = new FileStream(Location(key), FileMode.CreateNew, FileAccess.Write, FileShare.None);
        await stream.WriteAsync(data);
        return key;
    }

    public async Task<AuthenticationTicket?> RetrieveAsync(string key)
    {
        try
        {
            var data = await File.ReadAllBytesAsync(Location(key));
            return TicketSerializer.Default.Deserialize(protector.CreateProtector(key).Unprotect(data));
        }
        catch (FileNotFoundException) { return null; }
    }

    public Task RemoveAsync(string key)
    {
        File.Delete(Location(key));
        return Task.CompletedTask;
    }

    // Issuance always starts a new session. Sliding expiration is disabled.
    public Task RenewAsync(string key, AuthenticationTicket ticket) => throw new NotSupportedException();
}
