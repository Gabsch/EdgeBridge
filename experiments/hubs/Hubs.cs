using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;

namespace HubCheck;

public static class Hubs
{
    internal static int Connections, Disconnects, Calls;
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddRouting();
        builder.Services.AddSignalR().AddJsonProtocol(o =>
            o.PayloadSerializerOptions.TypeInfoResolverChain.Insert(0, HubJson.Default));
    }

    public static void Map(WebApplication app)
    {
        app.MapGet("/", () => Results.Content("<!doctype html><title>Loopback</title>","text/html"));
        app.MapGet("/counts", () => Results.Text($"{Volatile.Read(ref Connections)},{Volatile.Read(ref Disconnects)},{Volatile.Read(ref Calls)}"));
        app.MapHub<CounterHub>("/probe", options =>
        {
            options.Transports = HttpTransportType.LongPolling;
            options.LongPolling.PollTimeout = TimeSpan.FromSeconds(2);
        });
    }
}
public sealed class CounterHub : Hub
{
    public override Task OnConnectedAsync()
    {
        Interlocked.Increment(ref Hubs.Connections);
        return base.OnConnectedAsync();
    }
    public override Task OnDisconnectedAsync(Exception? error)
    {
        Interlocked.Increment(ref Hubs.Disconnects);
        return base.OnDisconnectedAsync(error);
    }
    public async Task<int> Add(int amount)
    {
        var count = Context.Items.TryGetValue("count", out var last) ? (int)last! : 0;
        var total = checked(count + amount);
        Context.Items["count"] = total;
        Interlocked.Increment(ref Hubs.Calls);
        await Clients.Caller.SendAsync("Updated", total);
        return total;
    }
}

[System.Text.Json.Serialization.JsonSerializable(typeof(int))]
[System.Text.Json.Serialization.JsonSerializable(typeof(string))]
internal partial class HubJson : System.Text.Json.Serialization.JsonSerializerContext;
