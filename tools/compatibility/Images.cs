using System.Buffers.Binary;
using System.Collections.Immutable;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;

namespace EdgeBridge.Compatibility;

// Read metadata and method bodies only. Never load a target into the CLR.
internal sealed class Image : IDisposable
{
    private readonly PEReader? pe;
    private readonly MetadataReaderProvider? webcil;
    private readonly List<(int Rva, ReadOnlyMemory<byte> Data)> sections = [];

    public MetadataReader Metadata { get; }
    internal int EntryPoint { get; }

    public Image(byte[] bytes)
    {
        try
        {
            CorFlags flags;
            if (bytes.AsSpan().StartsWith("MZ"u8))
            {
                pe = new PEReader(new MemoryStream(bytes, writable: false));
                var cli = pe.PEHeaders.CorHeader ?? throw new BadImageFormatException();
                flags = cli.Flags;
                EntryPoint = cli.EntryPointTokenOrRelativeVirtualAddress;
                Metadata = pe.GetMetadataReader();
            }
            else
            {
                var payload = Unwrap(bytes);
                var header = payload.Span;
                // WebCIL 0.0 header, followed by the virtual and raw extents of each section.
                if (header.Length < 28 || !header.StartsWith("WbIL\0\0\0\0"u8))
                    throw new BadImageFormatException();
                int count = BinaryPrimitives.ReadUInt16LittleEndian(header[8..]);
                int previousRaw = 28 + count * 16;
                long previousRva = 0;
                if (count is 0 or > 96 || header.Length < previousRaw)
                    throw new BadImageFormatException();
                for (int i = 0; i < count; i++)
                {
                    var row = header[(28 + 16 * i)..];
                    int size = Int(row), rva = Int(row[4..]), length = Int(row[8..]), offset = Int(row[12..]);
                    if (size <= 0 || rva <= 0 || rva < previousRva || offset < previousRaw ||
                        length <= 0 || length > payload.Length - offset)
                        throw new BadImageFormatException();
                    previousRaw = offset + length;
                    previousRva = (long)rva + size;
                    sections.Add((rva, payload.Slice(offset, Math.Min(size, length))));
                }
                var cli = Map(Int(header[12..]));
                if (Int(header[16..]) != 72 || cli.Length < 72 || Int(cli) != 72)
                    throw new BadImageFormatException();
                flags = (CorFlags)Int(cli[16..]);
                EntryPoint = Int(cli[20..]);
                var metadata = Map(Int(cli[8..]));
                int sizeOfMetadata = Int(cli[12..]);
                if (sizeOfMetadata <= 0 || sizeOfMetadata > metadata.Length)
                    throw new BadImageFormatException();
                webcil = MetadataReaderProvider.FromMetadataImage(ImmutableArray.Create(metadata[..sizeOfMetadata]));
                Metadata = webcil.GetMetadataReader();
            }
            int rowId = EntryPoint & 0x00ffffff;
            if ((flags & CorFlags.NativeEntryPoint) != 0 || !Metadata.IsAssembly ||
                EntryPoint != 0 && (EntryPoint >> 24 != (int)TableIndex.MethodDef ||
                    rowId == 0 || rowId > Metadata.MethodDefinitions.Count))
                throw new BadImageFormatException();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public unsafe byte[]? IL(MethodDefinition method)
    {
        int rva = method.RelativeVirtualAddress;
        if (rva == 0) return null;
        if (pe != null) return pe.GetMethodBody(rva).GetILBytes();

        // BlobReader takes a pointer. Pin only the checked section remainder
        // and copy the IL before leaving the fixed block.
        var body = Map(rva);
        fixed (byte* start = body)
            return MethodBodyBlock.Create(new BlobReader(start, body.Length)).GetILBytes();
    }

    private ReadOnlySpan<byte> Map(int rva)
    {
        foreach (var section in sections)
            if (rva >= section.Rva && rva - section.Rva < section.Data.Length)
                return section.Data.Span[(rva - section.Rva)..];
        throw new BadImageFormatException();
    }

    // The pinned SDK emits a WebAssembly wrapper with two passive segments.
    // The first contains the little-endian payload length and alignment bytes.
    private static ReadOnlyMemory<byte> Unwrap(ReadOnlyMemory<byte> wasm)
    {
        if (!wasm.Span.StartsWith("\0asm\u0001\0\0\0"u8)) throw new BadImageFormatException();
        wasm = wasm[8..];
        ReadOnlyMemory<byte> payload = default;
        while (!wasm.IsEmpty)
        {
            byte id = wasm.Span[0];
            wasm = wasm[1..];
            var section = Chunk(ref wasm);
            if (id != 11) continue;
            if (!payload.IsEmpty || Number(ref section) != 2 || Number(ref section) != 1)
                throw new BadImageFormatException();
            var size = Chunk(ref section);
            if (size.Length is < 4 or > 7 || Number(ref section) != 1)
                throw new BadImageFormatException();
            payload = Chunk(ref section);
            if (!section.IsEmpty || payload.IsEmpty || Int(size.Span) != payload.Length)
                throw new BadImageFormatException();
        }
        return payload;
    }

    private static int Int(ReadOnlySpan<byte> data) => BinaryPrimitives.ReadInt32LittleEndian(data);

    private static ReadOnlyMemory<byte> Chunk(ref ReadOnlyMemory<byte> data)
    {
        int length = Number(ref data);
        if (length > data.Length) throw new BadImageFormatException();
        var result = data[..length];
        data = data[length..];
        return result;
    }

    private static int Number(ref ReadOnlyMemory<byte> data)
    {
        int value = 0;
        for (int shift = 0; shift <= 28; shift += 7)
        {
            if (data.IsEmpty) throw new BadImageFormatException();
            byte b = data.Span[0];
            data = data[1..];
            if (shift == 28 && b > 7) throw new BadImageFormatException();
            value |= (b & 127) << shift;
            if (b < 128) return value;
        }
        throw new BadImageFormatException();
    }

    public void Dispose()
    {
        pe?.Dispose();
        webcil?.Dispose();
    }
}
