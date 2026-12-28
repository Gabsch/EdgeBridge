using EdgeBridge.Hosting;
using TicketCheck;

WorkerHost.Configure(builder =>
{
    Ring.Install(builder.Services, new WorkerCipher());
    Probe.Configure(builder);
    StoredTickets.Configure(builder.Services);
    builder.Services.AddEdgeBridgeHttpClient("tickets", new Uri("https://state.test/"));
}, StoredTickets.Map);
