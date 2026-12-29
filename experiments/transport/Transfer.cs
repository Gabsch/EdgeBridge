using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using EdgeBridge.AspNetCore;

namespace EdgeBridge.Hosting;

// Compiled only in the disposable single-threaded Worker. Copies supplied by
// Mono belong to the receiving side. No pointer or borrowed view crosses await.
public static partial class WorkerHost
{
    private static readonly Dictionary<string, byte[]?> slots = new(StringComparer.Ordinal);

    [JSImport("pull", "edgebridge")]
    private static partial Task RequestPull(string id);

    [JSImport("consume", "edgebridge")]
    private static partial byte[] Consume(string id);

    [JSImport("cancelPull", "edgebridge")]
    private static partial void CancelPull(string id);

    private static async Task<byte[]> Pull(string id, CancellationToken token)
    {
        using var registration = token.Register(() => CancelPull(id));
        try { await RequestPull(id); }
        catch (JSException) when (token.IsCancellationRequested)
        {
            throw new OperationCanceledException(token);
        }
        token.ThrowIfCancellationRequested();
        return Consume(id);
    }

    [JSExport]
    public static void StartBinary(string id, string wire, byte[] bytes, bool deferred)
    {
        slots.Add(id, null);
        Requests.Start(id, async aborted =>
        {
            var input = JsonSerializer.Deserialize(wire, WorkerWireJson.Default.FetchRequest)
                ?? throw new JsonException();
            if (input.Body.Length != 0 || bytes.Length > 65536 || (deferred && bytes.Length != 0))
                throw new JsonException();
            var request = input with { Body = bytes, Pull = deferred ? token => Pull(id, token) : null };
            var server = await Host.Value;
            var response = await server.DispatchForTransferAsync(id, request, aborted);
            aborted.ThrowIfCancellationRequested();
            if (!slots.ContainsKey(id)) throw new InvalidOperationException("Expired transfer.");
            slots[id] = response.Body;
            return JsonSerializer.Serialize(response with { Body = [] }, WorkerWireJson.Default.FetchReply);
        });
    }

    [JSExport]
    public static byte[] Take(string id) =>
        slots.Remove(id, out var value) && value != null ? value : throw new InvalidOperationException();

    [JSExport]
    public static string Metrics()
    {
        var budget = Host.Value.GetAwaiter().GetResult().ResponseBuffers;
        return $"{Requests.ActiveCount} {slots.Count} {budget.Live} {budget.Abandoned} {budget.Peak} " +
            $"{GC.GetTotalAllocatedBytes(true)} {GC.CollectionCount(0)} {GC.CollectionCount(1)} {GC.CollectionCount(2)}";
    }
}
