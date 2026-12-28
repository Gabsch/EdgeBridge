using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using LifetimeCheck;
using Microsoft.AspNetCore.DataProtection;

if (args is ["prepare"])
{
    using var rsa = RSA.Create(2048);
    var request = new CertificateRequest("CN=Loopback only", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
    using var fresh = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddHours(1));
    File.WriteAllBytes("temporary.pfx", fresh.Export(X509ContentType.Pfx));
    return 0;
}
if (args is not [string ring, string identity] || !Directory.Exists(ring) ||
    !File.Exists("temporary.pfx") || string.IsNullOrWhiteSpace(identity))
    return 78;

using var certificate = X509CertificateLoader.LoadPkcs12FromFile("temporary.pfx", null, X509KeyStorageFlags.EphemeralKeySet);
var builder = WebApplication.CreateBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Services.AddDataProtection().SetApplicationName(identity)
    .PersistKeysToFileSystem(new DirectoryInfo(ring))
    .ProtectKeysWithCertificate(certificate)
    .UnprotectKeysWithAnyCertificate(certificate);
Probe.Configure(builder);
await using var app = builder.Build();
Probe.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
return Probe.Stopped(app.Services) ? 0 : 1;
