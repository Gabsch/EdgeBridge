using System.Text;
using System.Text.Json.Serialization;
using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

internal static class ResponseBudgetTests
{
    private const int BodyLimit = 256 * 1024;
    private const int ReservationLimit = 3 * BodyLimit;

    public static async Task RunAsync()
    {
        var server = new FetchServer(maxReservationBytes: ReservationLimit);
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.ConfigureHttpJsonOptions(options =>
            options.SerializerOptions.TypeInfoResolverChain.Insert(0, BudgetJson.Default));
        await using var app = builder.Build();
        Func<HttpContext, Task> handle = _ => Task.CompletedTask;
        app.Run(http => handle(http));
        await app.StartAsync();

        int requestId = 0;
        Task<FetchReply> Run(Func<HttpContext, Task> action)
        {
            handle = action;
            return server.DispatchAsync($"budget-{++requestId}", new FetchRequest(1, "GET", "https", "/", "", "/", "",
                new(), [], false), default);
        }

        Task<FetchReply> Json(string message) => Run(http => Results.Ok(new BudgetGreeting(message)).ExecuteAsync(http));

        // With this JSON shape the old writer first rejected 87,377 ASCII characters.
        const int envelope = 14; // {"message":""}
        foreach (int length in new[] { 87_376, 87_377, 90_000, 245_000, BodyLimit - envelope })
        {
            var message = new string('a', length);
            var reply = await Json(message);
            Check(reply.Status == 200 && reply.Body.AsSpan().SequenceEqual(
                Encoding.UTF8.GetBytes("{\"message\":\"" + message + "\"}")), $"JSON body of {length} characters");
        }
        var escaped = await Json(new string('\u0001', 43_688));
        Check(escaped.Body.AsSpan().SequenceEqual(Encoding.UTF8.GetBytes(
            "{\"message\":\"" + string.Concat(Enumerable.Repeat("\\u0001", 43_688)) + "\"}")), "Escaped JSON body");
        await ExpectLimit(() => Json(new string('a', BodyLimit - envelope + 1)));
        // The text encoder asks for the next segment even after its final
        // Advance. A hint alone must not count as another committed byte.
        Task<FetchReply> Text(int size) =>
            Run(http => Results.Text(new string('x', size), "text/plain", Encoding.UTF8).ExecuteAsync(http));
        foreach (int length in new[] { BodyLimit - 6, BodyLimit - 5, BodyLimit })
        {
            var text = await Text(length);
            Check(text.Body.Length == length && !text.Body.AsSpan().ContainsAnyExcept((byte)'x'),
                "UTF-8 response at the committed limit");
        }
        await ExpectLimit(() => Text(BodyLimit + 1));
        await ExpectLimit(() => Json(new string('\u0001', 43_689)));

        var mixed = await Run(async http =>
        {
            await http.Response.Body.WriteAsync(new byte[] { 1, 2 });
            var writer = http.Response.BodyWriter;
            var memory = writer.GetMemory(ReservationLimit);
            Check(memory.Length == ReservationLimit && writer.UnflushedBytes == 0, "Reservation changed length");
            memory.Span[..(BodyLimit - 2)].Fill(3);
            writer.Advance(BodyLimit - 2);
            Check(writer.UnflushedBytes == BodyLimit - 2, "Unflushed body length");
            await writer.FlushAsync();
            Check(writer.UnflushedBytes == 0, "Flush after reservation");
        });
        Check(mixed.Body.Length == BodyLimit && mixed.Body[0] == 1 && mixed.Body[1] == 2 &&
            !mixed.Body.AsSpan(2).ContainsAnyExcept((byte)3), "Combined Stream and BodyWriter bytes");

        foreach (int hint in new[] { ReservationLimit + 1, int.MaxValue })
            await ExpectLimit(() => Run(http =>
            {
                http.Response.BodyWriter.GetMemory(hint);
                return Task.CompletedTask;
            }));

        bool overrunCaught = false, finished = false;
        await ExpectLimit(() => Run(async http =>
        {
            http.Response.OnCompleted(() => { finished = true; return Task.CompletedTask; });
            await http.Response.Body.WriteAsync(new byte[] { 1 });
            var writer = http.Response.BodyWriter;
            writer.GetSpan(BodyLimit).Fill(2);
            try { writer.Advance(BodyLimit); }
            catch (InvalidOperationException) { overrunCaught = true; }
        }));
        Check(overrunCaught && finished, "A caught overrun must fault the response and run cleanup");

        var fault = new IOException("Abandoned reservation");
        try
        {
            await Run(http =>
            {
                var writer = http.Response.BodyWriter;
                writer.GetSpan(ReservationLimit).Fill(42);
                writer.Complete(fault);
                return Task.CompletedTask;
            });
            throw new Exception("Abandoned writer fault was swallowed");
        }
        catch (IOException error) when (ReferenceEquals(error, fault)) { }

        var recovered = await Run(http =>
        {
            var writer = http.Response.BodyWriter;
            var span = writer.GetSpan(ReservationLimit);
            Check(!span.ContainsAnyExcept((byte)0), "Previous response exposed through scratch buffer");
            span[0] = 4;
            writer.Advance(1);
            return Task.CompletedTask;
        });
        Check(recovered.Body.AsSpan().SequenceEqual(new byte[] { 4 }), "Recovery after writer failure");

        var tail = await Run(http =>
        {
            var writer = http.Response.BodyWriter;
            writer.GetSpan(ReservationLimit)[0] = 9;
            writer.Advance(BodyLimit - 4095);
            var span = writer.GetSpan(4096);
            Check(span.Length is >= 4096 and <= 8192, "Unbounded clearing for a small tail reservation");
            span[..4095].Fill(1);
            writer.Advance(4095);
            return Task.CompletedTask;
        });
        Check(tail.Body.Length == BodyLimit && tail.Body[0] == 9 && tail.Body[^1] == 1, "Tail reservation bytes");

        // Hold one reservation across another dispatch. Replacing an uncommitted
        // reservation with a direct write must discard the temporary bytes.
        var first = await Run(async http =>
        {
            var writer = http.Response.BodyWriter;
            writer.GetMemory(ReservationLimit).Span[0] = 5;
            var second = await Run(other =>
            {
                var inner = other.Response.BodyWriter;
                var span = inner.GetSpan(ReservationLimit);
                Check(span[0] == 0, "Overlapping reservations shared storage");
                span[0] = 6;
                inner.Advance(1);
                inner.GetSpan(ReservationLimit)[0] = 7;
                inner.GetSpan(1)[0] = 8;
                inner.Advance(1);
                return Task.CompletedTask;
            });
            Check(second.Body.AsSpan().SequenceEqual(new byte[] { 6, 8 }), "Replacement reservation");
            writer.Advance(1);
        });
        Check(first.Body.AsSpan().SequenceEqual(new byte[] { 5 }), "Outstanding reservation was overwritten");
        await app.StopAsync();
        Console.WriteLine("PASS bounded response reservations, JSON, committed bytes and fault cleanup");
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static async Task ExpectLimit(Func<Task> run)
    {
        try { await run(); }
        catch (InvalidOperationException error) when (error.Message == "Response body exceeds limit.") { return; }
        throw new Exception("Expected a response budget failure");
    }
}

internal sealed record BudgetGreeting(string Message);

[JsonSerializable(typeof(BudgetGreeting))]
internal partial class BudgetJson : JsonSerializerContext;
