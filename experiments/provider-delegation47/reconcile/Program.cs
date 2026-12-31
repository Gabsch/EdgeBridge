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

// All policy and state transitions are managed. Tick is elapsed milliseconds
// on a clock persisted by the host. A delayed alarm uses its actual arrival.
static Decision Decide(Wake input)
{
    var (s, tick, signal) = input;
    Decision Stay(ActionKind action) => new(s.Revision, action, s);
    Decision Step(ActionKind action, Snapshot next) =>
        new(s.Revision, action, next with { Revision = s.Revision + 1 });
    Decision Review() => Step(ActionKind.Stop, s with { Phase = Phase.Review, WakeAt = null });
    bool CurrentOperation() => s.Operation is not null && signal.Operation == s.Operation;
    bool ProofMatches() => CurrentOperation() && s.Attempt > 0 && s.ProofRevision is > 0 &&
                           signal.Revision == s.ProofRevision;

    if (s.Phase is Phase.Review or Phase.Done)
        return Stay(signal.Kind == EventKind.Timer ? ActionKind.Wait : ActionKind.Reject);
    if (s.Deadline is long deadline && tick >= deadline)
        return Review();

    switch (signal.Kind)
    {
        case EventKind.Approval:
            if (s.Phase != Phase.Waiting || signal.Revision != s.Revision || signal.Subject != "reserve-one")
                return Stay(ActionKind.Reject);
            return Step(ActionKind.Schedule, s with
            {
                Phase = Phase.Pending, Operation = $"job7/{s.Revision}/reserve-one", WakeAt = tick + 250
            });
        case EventKind.RequestReview:
            // Only the trusted host may deliver an operator decision. A
            // management event targets the latest state, not the last issue.
            if (s.Phase is not (Phase.Pending or Phase.Reconciling) ||
                !CurrentOperation() || signal.Revision != s.Revision)
                return Stay(ActionKind.Reject);
            return Review();
        case EventKind.Acknowledged:
            if (s.Phase is not (Phase.Pending or Phase.Reconciling) ||
                !ProofMatches() || signal.Receipt is not > 0)
                return Stay(ActionKind.Reject);
            return Step(ActionKind.Finish, s with
            {
                Phase = Phase.Done, Receipt = signal.Receipt, WakeAt = null
            });
        case EventKind.Missing:
        case EventKind.Unavailable:
            // Neither observation authorizes sending the effect again.
            return s.Phase == Phase.Reconciling && s.LookupStarted && ProofMatches()
                ? Review() : Stay(ActionKind.Reject);
        case EventKind.Timer:
            break;
        default:
            return Stay(ActionKind.Reject);
    }

    if (s.Phase == Phase.New) return Step(ActionKind.Ask, s with { Phase = Phase.Waiting });
    if (s.WakeAt is not long due || tick < due) return Stay(ActionKind.Wait);
    if (s.Phase == Phase.Pending && s.Attempt < 2)
    {
        // Persist the attempt and its next alarm before making the effectful call.
        long next = tick + 300;
        return Step(ActionKind.Issue, s with
        {
            Attempt = s.Attempt + 1, WakeAt = next, ProofRevision = s.Revision + 1,
            Deadline = s.Attempt == 1 ? next + 3400 : null
        });
    }
    if (s.Phase == Phase.Pending && s.Attempt == 2 && s.Deadline is long end)
        return Step(ActionKind.Reconcile, s with
        {
            Phase = Phase.Reconciling, WakeAt = Math.Min(end, due + 900)
        });
    if (s.Phase == Phase.Reconciling && !s.LookupStarted && s.Deadline.HasValue)
        return Step(ActionKind.Lookup, s with { LookupStarted = true, WakeAt = s.Deadline });
    return Stay(ActionKind.Wait);
}

enum Phase { New, Waiting, Pending, Reconciling, Done, Review }
enum EventKind { Timer, Approval, Acknowledged, Missing, Unavailable, RequestReview }
enum ActionKind { Ask, Reject, Schedule, Wait, Issue, Finish, Reconcile, Lookup, Stop }
record Snapshot(int Revision, Phase Phase, string? Operation, long? WakeAt, int Attempt,
                int? ProofRevision, long? Deadline, bool LookupStarted, int? Receipt);
record Signal(EventKind Kind, int? Revision, string? Subject, string? Operation, int? Receipt);
record Wake(Snapshot State, long Tick, Signal Signal);
record Decision(int Expected, ActionKind Action, Snapshot Next);
record Answer(Guid Assembly, Decision Decision);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, UseStringEnumConverter = true)]
[JsonSerializable(typeof(Wake))]
[JsonSerializable(typeof(Answer))]
internal partial class WakeJson : JsonSerializerContext { }
