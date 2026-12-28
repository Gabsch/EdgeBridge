using EdgeBridge.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Primitives;

internal static class HeaderTests
{
    public static async Task Run()
    {
        var server = new FetchServer(maxRequestBytes: 4, maxHeaderBytes: 38, maxHeaderCount: 2);
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.Services.AddSingleton<IServer>(server);
        await using var app = builder.Build();
        int calls = 0;
        int status = 200;
        string? received = null;
        var outgoing = new Dictionary<string, string[]>();
        app.Run(async http =>
        {
            calls++;
            received = http.Request.Headers["Content-Length"].ToString();
            http.Response.StatusCode = status;
            // A replaceable header collection can retain empty arrays and case variants.
            http.Features.GetRequiredFeature<IHttpResponseFeature>().Headers = new HeaderDictionary(
                outgoing.ToDictionary(pair => pair.Key, pair => new StringValues(pair.Value)));
            await http.Response.Body.WriteAsync(new byte[] { 1 });
        });
        await app.StartAsync();
        var request = new FetchRequest(1, "POST", "https", "/", "", "/", "", new(), [1], true);
        async Task Reject(Dictionary<string, string[]> headers, int expected)
        {
            int before = calls;
            var reply = await server.DispatchAsync("bad-input", request with { Headers = headers }, default);
            if (reply.Status != expected || calls != before)
                throw new Exception($"Expected {expected} before dispatch, got {reply.Status}");
        }
        async Task Fail(Dictionary<string, string[]> headers, string method = "POST")
        {
            outgoing = headers;
            try { await server.DispatchAsync("bad-response", request with { Method = method }, default); }
            catch (InvalidOperationException) { return; }
            throw new Exception($"Published invalid response headers with {method} {status}");
        }

        string[][] malformed = [[], [""], ["1", "1"], ["1, 1"], ["+1"], ["-1"], [" 1"],
            ["1 "], ["1\0"], ["1\0x"], ["9223372036854775808"]];
        foreach (var values in malformed)
        {
            await Reject(new() { ["Content-Length"] = values }, 400);
            await Fail(new() { ["CONTENT-LENGTH"] = values });
        }
        var duplicate = new Dictionary<string, string[]> { ["content-length"] = ["1"], ["Content-Length"] = ["1"] };
        await Reject(duplicate, 400);
        await Reject(new() { ["Content-Length"] = ["9223372036854775807"] }, 413);
        await Reject(new() { ["Content-Length"] = ["0002"] }, 400);
        await Fail(new() { ["Content-Length"] = ["0002"] });
        foreach (var (method, code, expected) in new (string, int, string?)[]
        {
            ("POST", 200, "1"), ("HEAD", 200, "2"), ("POST", 304, "2"),
            ("POST", 204, null), ("POST", 205, "0")
        })
        {
            status = code;
            await Fail(new() { ["content-length"] = ["+1"] }, method);
            await Fail(duplicate, method);
            bool suppress = method == "HEAD" || code != 200;
            outgoing = new() { ["content-length"] = [suppress ? "0002" : "0001"] };
            var input = request with { Method = method, Headers = new() { ["Content-Length"] = ["0001"] } };
            var result = await server.DispatchAsync("length", input, default);
            if (result.Body.Length != (suppress ? 0 : 1) || received != "1" ||
                result.Headers.GetValueOrDefault("content-length")?.Single() != expected)
                throw new Exception($"Incorrect Content-Length for {method} {code}");
        }
        outgoing = new();
        if ((await server.DispatchAsync("absent", request, default)).Headers.ContainsKey("Content-Length"))
            throw new Exception("Invented Content-Length on 205");

        // Each X line costs 5 bytes plus its UTF-8 value. Charge original
        // lengths before removing leading zeros, suppressing or resetting them.
        var exact = new Dictionary<string, string[]> { ["X"] = [new string('é', 7), new string('é', 7)] };
        outgoing = exact;
        var ok = await server.DispatchAsync("at-limit", request with { Headers = exact }, default);
        if (!ok.Headers["X"].SequenceEqual(exact["X"])) throw new Exception("Exact header limit");
        foreach (var excess in new Dictionary<string, string[]>[]
        {
            new() { ["X"] = [new string('é', 7), new string('é', 7) + "a"] },
            new() { ["X"] = ["", "", ""] },
            new() { ["X"] = ["", ""], ["Y"] = [] },
            new() { ["content-length"] = [new string('0', 20) + "1"] }
        })
        {
            await Reject(excess, 431);
            await Fail(excess);
        }
        await app.StopAsync();
    }
}
