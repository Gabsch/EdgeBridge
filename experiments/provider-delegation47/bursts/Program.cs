using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

WorkerHost.Configure(builder =>
{
    builder.Services.AddRouting();
    builder.Services.AddEdgeBridgeHttpClient("fixture", new Uri("https://synthetic.invalid/"));
}, Reads.Map);

static class Reads
{
    private static int starts, ends;
    internal static void Map(WebApplication app)
    {
        app.MapGet("/identity", () => Results.Text($"{typeof(Reads).Module.ModuleVersionId} {starts} {ends}"));
        app.MapGet("/run/{name}/{salt:int}/{chunk:int}", async (HttpContext http, string name, int salt, int chunk) =>
        {
            if (salt is < 1 or > 10000 || chunk is not (32768 or 4096 or 997)) { http.Response.StatusCode = 400; return; }
            var value = await Consume(http, name, salt, chunk);
            await http.Response.WriteAsync(value);
        });
        app.MapGet("/group/{salt:int}", async (HttpContext http, int salt) =>
        {
            string[] tasks = ["fixed", "fixedFragments", "declaredPause", "declaredFault",
                "truncated", "headerOver", "during", "fixed"];
            var work = tasks.Select((n, i) => Consume(http, n, salt + i, 32768));
            var values = await Task.WhenAll(work);
            await http.Response.WriteAsync(string.Join("|", values));
        });
    }

    private static long Allocation()
    {
        try { return GC.GetAllocatedBytesForCurrentThread(); }
        catch (NotSupportedException) { return -1; }
    }

    private static async Task<string> Consume(HttpContext http, string name, int salt, int chunk)
    {
        starts++;
        var startBytes = Allocation();
        int status = 0, accepted = 0, errors = 0, blocks = 0, largest = 0;
        long declared = -1;
        string result = "eof";
        bool pending = false;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            var token = timeout.Token;
            using var client = http.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient("fixture");
            string path = $"{name}/{salt}";
            var open = client.GetAsync(path, HttpCompletionOption.ResponseHeadersRead, token);
            if (name == "before")
            {
                await Task.Delay(80, http.RequestAborted);
                pending = !open.IsCompleted;
                timeout.Cancel();
            }
            using var response = await open;
            status = (int)response.StatusCode;
            if (response.Headers.GetValues("X-Task").Single() != path) throw new InvalidDataException();
            declared = response.Content.Headers.ContentLength ?? -1;
            using var stream = await response.Content.ReadAsStreamAsync(token);
            var bytes = new byte[chunk];
            for (;;)
            {
                var read = stream.ReadAsync(bytes.AsMemory(), token);
                if (blocks == 1 && (name == "during" || name == "declaredPause"))
                {
                    await Task.Delay(80, http.RequestAborted);
                    pending = !read.IsCompleted;
                    timeout.Cancel();
                }
                int n = await read;
                if (n == 0) break;
                largest = Math.Max(largest, n);
                blocks++;
                for (int j = 0; j < n; j++)
                {
                    int i = accepted + j;
                    if (bytes[j] != (byte)(salt + i*31 + (i >> 8)*17 + (i >> 16)*71)) errors++;
                }
                accepted += n;
            }
        }
        catch (OperationCanceledException) { result = "canceled"; }
        catch (HttpRequestException) { result = "http-error"; }
        catch (IOException) { result = "io-error"; }
        finally { ends++; }
        long endBytes = Allocation();
        long allocated = startBytes < 0 || endBytes < startBytes ? -1 : endBytes - startBytes;
        return FormattableString.Invariant($"{name} {salt} {chunk} {result} {status} {declared} {accepted} {blocks} {largest} {errors} {(pending ? 1 : 0)} {allocated}");
    }
}
