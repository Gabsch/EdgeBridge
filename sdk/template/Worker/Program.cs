using EdgeBridge.Hosting;
using EdgeBridgeStarter;

WorkerHost.Configure(
    builder => builder.Services.AddHelloApi(),
    app => app.MapHelloApi());
