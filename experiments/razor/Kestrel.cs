using RazorProbe;
using TicketCheck;

var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.WebHost.UseStaticWebAssets();
builder.Logging.ClearProviders();
Ring.Install(builder.Services, new NativeCipher());
Site.Configure(builder);
await using var app = builder.Build();
if (!args.Contains("--without-assets")) app.MapStaticAssets();
Site.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
