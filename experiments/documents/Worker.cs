using DocumentCheck;
using EdgeBridge.Hosting;

WorkerHost.Configure(builder =>
{
    Documents.Configure(builder);
    // One bound authority. The gateway chooses separate services and credentials.
    var origin = new Uri("https://authority.test/");
    builder.Services.AddEdgeBridgeHttpClient("Verifier", origin);
    builder.Services.AddEdgeBridgeHttpClient("documents", origin);
}, Documents.Map);
