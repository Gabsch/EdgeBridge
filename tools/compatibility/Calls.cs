using System.Buffers.Binary;
using System.Collections.Immutable;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;

namespace EdgeBridge.Compatibility;

// Decode signatures, including MethodSpec<T>. Never resolve or load a consumer assembly.
internal sealed class Types(Action<ImmutableArray<string>>? capture = null) : ISignatureTypeProvider<string, object?>
{
    public string Name(MetadataReader reader, EntityHandle handle) => handle.Kind switch
    {
        HandleKind.TypeDefinition => GetTypeFromDefinition(reader, (TypeDefinitionHandle)handle, 0),
        HandleKind.TypeReference => GetTypeFromReference(reader, (TypeReferenceHandle)handle, 0),
        HandleKind.TypeSpecification => GetTypeFromSpecification(reader, null, (TypeSpecificationHandle)handle, 0),
        _ => ""
    };

    private static string Named(MetadataReader r, StringHandle ns, StringHandle name) =>
        (ns.IsNil ? "" : r.GetString(ns) + ".") + r.GetString(name);

    public string GetTypeFromDefinition(MetadataReader r, TypeDefinitionHandle h, byte kind)
    {
        var t = r.GetTypeDefinition(h);
        return t.IsNested ? GetTypeFromDefinition(r, t.GetDeclaringType(), 0) + "+" + r.GetString(t.Name)
                          : Named(r, t.Namespace, t.Name);
    }

    public string GetTypeFromReference(MetadataReader r, TypeReferenceHandle h, byte kind)
    {
        var t = r.GetTypeReference(h);
        return t.ResolutionScope.Kind == HandleKind.TypeReference
            ? GetTypeFromReference(r, (TypeReferenceHandle)t.ResolutionScope, 0) + "+" + r.GetString(t.Name)
            : Named(r, t.Namespace, t.Name);
    }

    public string GetTypeFromSpecification(MetadataReader r, object? context, TypeSpecificationHandle h, byte kind)
        => r.GetTypeSpecification(h).DecodeSignature(this, context);
    public string GetGenericInstantiation(string type, ImmutableArray<string> args)
    {
        capture?.Invoke(args);
        return type + "[" + string.Join(",", args) + "]";
    }
    public string GetArrayType(string element, ArrayShape shape) => element + "[" + new string(',', shape.Rank - 1) + "]";
    public string GetSZArrayType(string element) => element + "[]";
    public string GetByReferenceType(string element) => element + "&";
    public string GetPointerType(string element) => element + "*";
    public string GetFunctionPointerType(MethodSignature<string> signature) => "fnptr";
    public string GetModifiedType(string modifier, string element, bool required) => element;
    public string GetPinnedType(string element) => element;
    public string GetGenericMethodParameter(object? context, int index) => "!!" + index;
    public string GetGenericTypeParameter(object? context, int index) =>
        context is ImmutableArray<string> args && index < args.Length ? args[index] : "!" + index;
    public string GetPrimitiveType(PrimitiveTypeCode code) => "System." + code;
}

internal readonly record struct Target(string Owner, string Name, MethodSignature<string> Signature,
    ImmutableArray<string> Arguments, MethodDefinitionHandle Local)
{
    public string? ClosedOwner { get; init; }
    public ImmutableArray<string> ClosedParameters { get; init; }

    internal static Target Decode(MetadataReader reader, Types types, EntityHandle h)
    {
        ImmutableArray<string> arguments = [];
        if (h.Kind == HandleKind.MethodSpecification)
        {
            var spec = reader.GetMethodSpecification((MethodSpecificationHandle)h);
            arguments = spec.DecodeSignature(types, null);
            h = spec.Method;
        }
        if (h.Kind == HandleKind.MethodDefinition)
        {
            var def = reader.GetMethodDefinition((MethodDefinitionHandle)h);
            return new(types.Name(reader, def.GetDeclaringType()), reader.GetString(def.Name),
                def.DecodeSignature(types, null), arguments, (MethodDefinitionHandle)h);
        }
        var reference = reader.GetMemberReference((MemberReferenceHandle)h);
        // A member reference on IFoo<T> still uses !0 for T. Bind that parameter
        // for the lookup on a class implementing e.g. IFoo<int>.
        ImmutableArray<string> parameters = [];
        var owner = reference.Parent.Kind == HandleKind.TypeSpecification
            ? new Types(p => parameters = p).Name(reader, reference.Parent)
            : types.Name(reader, reference.Parent);
        int args = owner.IndexOf('[');
        return new(args < 0 ? owner : owner[..args], reader.GetString(reference.Name),
            reference.DecodeMethodSignature(types, null), arguments, default)
        {
            ClosedOwner = args < 0 ? null : owner,
            ClosedParameters = args < 0 ? [] : reference.DecodeMethodSignature(types, parameters).ParameterTypes
        };
    }
}

internal readonly record struct Instruction(int Offset, OpCode Code, int Operand)
{
    // Step over every operand. Searching for call bytes would misinterpret strings,
    // branch tables, constants and metadata tokens as executable instructions.
    private static readonly Dictionary<ushort, OpCode> Codes = typeof(OpCodes).GetFields()
        .Where(f => f.FieldType == typeof(OpCode)).Select(f => (OpCode)f.GetValue(null)!)
        .ToDictionary(c => unchecked((ushort)c.Value));

    internal bool IsCall => Code == OpCodes.Call || Code == OpCodes.Callvirt || Code == OpCodes.Newobj ||
        Code == OpCodes.Ldftn || Code == OpCodes.Ldvirtftn;

    public static IEnumerable<Instruction> Read(byte[] il)
    {
        int position = 0;
        while (position < il.Length)
        {
            int offset = position;
            ushort op = il[position++];
            if (op == 0xfe) op = (ushort)(0xfe00 | il[position++]);
            var code = Codes[op];
            int length = code.OperandType switch
            {
                OperandType.InlineNone => 0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
                OperandType.InlineVar => 2,
                OperandType.InlineI8 or OperandType.InlineR => 8,
                OperandType.InlineSwitch => checked(4 + 4 * (int)BinaryPrimitives.ReadUInt32LittleEndian(il.AsSpan(position))),
                _ => 4
            };
            if (length > il.Length - position) throw new BadImageFormatException();
            int operand = length == 4 ? BinaryPrimitives.ReadInt32LittleEndian(il.AsSpan(position)) : 0;
            position += length;
            yield return new(offset, code, operand);
        }
    }
}
