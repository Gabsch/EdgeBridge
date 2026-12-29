using EdgeBridge.Hosting;
using RazorProbe;
using TicketCheck;

WorkerHost.Configure(builder =>
{
    Ring.Install(builder.Services, new WorkerCipher());
    Site.Configure(builder);
}, Site.Map);
