using EdgeBridge.Hosting;
using TicketCheck;

WorkerHost.Configure(builder =>
{
    Ring.Install(builder.Services, new WorkerCipher());
    Probe.Configure(builder);
}, Probe.Map);
