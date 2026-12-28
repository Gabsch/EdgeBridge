using EdgeBridge.Hosting;
using SessionCheck;
using TicketCheck;

WorkerHost.Configure(builder =>
{
    Ring.Install(builder.Services, new WorkerCipher());
    SessionProbe.Configure(builder);
    builder.Services.AddEdgeBridgeHttpClient("sessions", new Uri("https://state.test/"));
}, SessionProbe.Map);
