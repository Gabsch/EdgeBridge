using ConfigCheck;

// Capture the empty native builder before registering anything. Run the
// application with the full defaults, including its stock host filter.
var empty = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { Args = args });
Console.WriteLine("EMPTY=" + Inventory.Capture(empty));
var builder = WebApplication.CreateBuilder(args);
Console.WriteLine("DEFAULT=" + Inventory.Capture(builder));
builder.WebHost.UseUrls("http://127.0.0.1:0");
Inventory.Configure(builder, builder.Configuration["DEPLOYMENT"], builder.Configuration["PUBLIC_ENDPOINT"]);
builder.Logging.ClearProviders();
var app = builder.Build();
Inventory.Map(app);
await app.StartAsync();
Console.WriteLine("READY=" + new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
