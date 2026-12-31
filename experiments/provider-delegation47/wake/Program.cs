using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using System.Text.Json;
using System.Text.Json.Serialization;

WorkerHost.Configure(builder => builder.Services.AddRouting(), app =>
{
    app.MapPost("/wake", async (HttpContext http) =>
    {
        var input = await JsonSerializer.DeserializeAsync(http.Request.Body, WakeJson.Default.Wake, http.RequestAborted)
            ?? throw new InvalidDataException("A single wake is required.");
        var result = new Answer(typeof(Answer).Module.ModuleVersionId, Decide(input));
        http.Response.ContentType = "application/json";
        await http.Response.WriteAsync(JsonSerializer.Serialize(result, WakeJson.Default.Answer), http.RequestAborted);
    });
});

// No timers, I/O or retained process state. A wake produces exactly one typed instruction.
static Decision Decide(Wake input)
{
    var (s, tick, signal) = input;
    Decision Stay(ActionKind action) => new(s.Revision, action, s.Operation, s.WakeAt, s.Receipt);

    if (signal.Kind == EventKind.Approval)
    {
        if (s.Phase != Phase.Waiting || signal.Revision != s.Revision || signal.Subject != "reserve-one")
            return Stay(ActionKind.Reject);
        return new(s.Revision, ActionKind.Schedule, $"job7/{s.Revision}/reserve-one", tick + 1, null);
    }

    if (signal.Kind == EventKind.Acknowledged)
    {
        if (s.Phase != Phase.Pending || s.Attempt == 0 || signal.Revision != s.Revision ||
            signal.Operation != s.Operation || signal.Receipt is not > 0)
            return Stay(ActionKind.Reject);
        return new(s.Revision, ActionKind.Finish, s.Operation, null, signal.Receipt);
    }

    if (signal.Kind != EventKind.Timer) return Stay(ActionKind.Reject);
    return s.Phase switch
    {
        Phase.New => new(s.Revision, ActionKind.Ask, null, null, null),
        Phase.Pending when s.WakeAt <= tick && s.Attempt < 2 =>
            new(s.Revision, ActionKind.Issue, s.Operation, tick + 5, null),
        Phase.Pending when s.WakeAt <= tick =>
            new(s.Revision, ActionKind.Reconcile, s.Operation, null, null),
        _ => Stay(ActionKind.Wait)
    };
}

enum Phase { New, Waiting, Pending, Done, Review }
enum EventKind { Timer, Approval, Acknowledged }
enum ActionKind { Ask, Reject, Schedule, Wait, Issue, Finish, Reconcile }
record Snapshot(int Revision, Phase Phase, string? Operation, int? WakeAt, int Attempt, int? Receipt);
record Signal(EventKind Kind, int? Revision, string? Subject, string? Operation, int? Receipt);
record Wake(Snapshot State, int Tick, Signal Signal);
record Decision(int Expected, ActionKind Action, string? Operation, int? WakeAt, int? Receipt);
record Answer(Guid Assembly, Decision Decision);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, UseStringEnumConverter = true)]
[JsonSerializable(typeof(Wake))]
[JsonSerializable(typeof(Answer))]
internal partial class WakeJson : JsonSerializerContext { }
