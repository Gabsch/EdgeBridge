using TicketCheck;

var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Logging.ClearProviders();
try { Ring.Install(builder.Services, new NativeCipher()); }
catch (InvalidOperationException) { return 78; }
Probe.Configure(builder);
await using var app = builder.Build();
Probe.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
return 0;
