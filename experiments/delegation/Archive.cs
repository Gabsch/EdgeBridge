using System.Buffers;
using System.IO.Compression;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace ArchiveCheck;

// Deliberately narrow contract. Return one interoperable gzip member for a
// bounded in-memory export. No HTTP content negotiation or stream semantics.
public interface IArchive { void Compress(byte[] input, IBufferWriter<byte> output); }

public sealed class FrameworkArchive : IArchive
{
    public void Compress(byte[] input, IBufferWriter<byte> output)
    {
        using var buffer = new MemoryStream();
        using (var stream = new GZipStream(buffer, CompressionLevel.Optimal, leaveOpen:true))
            stream.Write(input);
        Archive.Copy(buffer.GetBuffer().AsSpan(0, checked((int)buffer.Length)), output);
    }
}

public static class Archive
{
    public static void Copy(ReadOnlySpan<byte> data, IBufferWriter<byte> output)
    {
        if (data.IsEmpty) return;
        data.CopyTo(output.GetSpan(data.Length));
        output.Advance(data.Length);
    }

    public static void Map(WebApplication app)
    {
        app.MapPost("/export", async (HttpContext http) =>
        {
            using var buffer = new MemoryStream();
            await http.Request.Body.CopyToAsync(buffer, http.RequestAborted);
            http.RequestAborted.ThrowIfCancellationRequested();
            var service = http.RequestServices.GetRequiredService<IArchive>();
            var input = buffer.ToArray();
            // A raw empty write differs across the two providers. Reproduce
            // that case separately, and test the application's explicit 204.
            if (input.Length == 0 && !http.Request.Query.ContainsKey("control"))
            {
                http.Response.StatusCode = 204;
                return;
            }
            var output = http.Response.BodyWriter;
            long before = GC.GetTotalAllocatedBytes(precise:true);
            service.Compress(input, output);
            var allocated = GC.GetTotalAllocatedBytes(precise:true) - before;
            http.Response.Headers["X-Managed-Allocation"] = allocated.ToString();
            http.Response.ContentType = "application/gzip";
            await output.FlushAsync(http.RequestAborted);
        });
    }
}
