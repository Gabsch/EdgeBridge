using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;

namespace EdgeBridge.Compatibility;

// One graph per context, never per application. The same record can legitimately
// have metadata in a reader and only a writer in a separate context.
internal sealed class ReaderContracts
{
    private const string Metadata = "System.Text.Json.Serialization.Metadata.";
    private const string Services = Metadata + "JsonMetadataServices";
    private const string ObjectValues = Metadata + "JsonObjectInfoValues`1";
    private const string PropertyValues = Metadata + "JsonPropertyInfoValues`1";
    private sealed record Factory(int Method, bool Reader, bool WriterOnly);
    private sealed record Member(int Method, int Offset, string Parent, string Value);
    private readonly Dictionary<string, Factory?> objects = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string?> elements = new(StringComparer.Ordinal);
    private readonly List<Member> members = [];

    // Recognize the pinned generator's initializer sequences. A missing setter
    // or an indirect assignment is unknown, never evidence of a null initializer.
    internal sealed class Body(ReaderContracts graph, int method, MetadataReader reader, Types types)
    {
        private Instruction previous, before;
        private Target? producer;
        private string? factory, property, parent;
        private bool readerDelegate, explicitNull, writerDelegate, noConverter, included;

        internal void Step(Instruction instruction, Target? target)
        {
            if (target is { } call && instruction.Code != OpCodes.Ldftn && instruction.Code != OpCodes.Ldvirtftn)
            {
                if (call.Owner == ObjectValues) ObjectBinding(call);
                if (call.Owner == PropertyValues) PropertyBinding(call);
                if (call.Owner == Services) Record(call, instruction.Offset);
            }
            before = previous;
            previous = instruction;
            producer = target;
        }

        private void ObjectBinding(Target call)
        {
            if (call.Name == ".ctor")
            {
                factory = call.ClosedOwner;
                readerDelegate = explicitNull = writerDelegate = false;
            }
            if (factory == null || call.ClosedOwner != factory) return;
            if (call.Name == "set_PropertyMetadataInitializer")
            {
                explicitNull = previous.Code == OpCodes.Ldnull;
                readerDelegate = previous.Code == OpCodes.Newobj && producer?.Owner == "System.Func`2";
            }
            if (call.Name == "set_SerializeHandler")
                writerDelegate = previous.Code == OpCodes.Newobj && producer?.Owner == "System.Action`2";
        }

        private void PropertyBinding(Target call)
        {
            if (call.Name == ".ctor")
            {
                property = call.ClosedOwner;
                parent = null;
                noConverter = included = false;
            }
            if (property == null || call.ClosedOwner != property) return;
            // DeclaringType = typeof(T) gives an actual type token. No generated
            // method naming convention, application names or strings are needed.
            if (call.Name == "set_DeclaringType" && producer is { Owner:"System.Type", Name:"GetTypeFromHandle" }
                && before.Code == OpCodes.Ldtoken)
                parent = types.Name(reader, MetadataTokens.EntityHandle(before.Operand));
            if (call.Name == "set_Converter") noConverter = previous.Code == OpCodes.Ldnull;
            if (call.Name == "set_IgnoreCondition")
            {
                // Default Nullable<T> or an explicit Never / WhenWriting*.
                // Always and WhenReading cannot establish a reader dependency.
                included = before.Code == OpCodes.Initobj ||
                    (previous.Code == OpCodes.Newobj &&
                     producer?.ClosedOwner == "System.Nullable`1[System.Text.Json.Serialization.JsonIgnoreCondition]" &&
                     (before.Code == OpCodes.Ldc_I4_0 || before.Code == OpCodes.Ldc_I4_2 ||
                      before.Code == OpCodes.Ldc_I4_3 || before.Code == OpCodes.Ldc_I4_4));
            }
        }

        private void Record(Target call, int offset)
        {
            var args = call.Arguments;
            if (args.Length == 0) return;
            var model = args[0];
            if (call.Name == "CreateObjectInfo" && factory == ObjectValues + "[" + model + "]")
            {
                var value = new Factory(method, readerDelegate, explicitNull && writerDelegate);
                if (!graph.objects.TryAdd(model, value)) graph.objects[model] = null;
                factory = null;
            }
            else if (call.Name == "CreatePropertyInfo" && property == PropertyValues + "[" + model + "]")
            {
                if (parent != null && noConverter && included)
                    graph.members.Add(new(method, offset, parent, model));
                property = null;
            }
            else if (call.Name == "CreateArrayInfo" && args.Length == 1)
                graph.AddCollection(model + "[]", model);
            else if ((args.Length == 2 && call.Name is "CreateListInfo" or "CreateIEnumerableInfo" or
                      "CreateIListInfo" or "CreateICollectionInfo" or "CreateISetInfo") ||
                     (args.Length == 3 && call.Name is "CreateDictionaryInfo" or "CreateIDictionaryInfo" or
                      "CreateIReadOnlyDictionaryInfo"))
                graph.AddCollection(model, args[^1]);
        }
    }

    private void AddCollection(string collection, string element)
    {
        if (!elements.TryAdd(collection, element)) elements[collection] = null;
    }

    internal IEnumerable<object> Findings(int module, int type, string name, bool symbols)
    {
        foreach (var member in members)
        {
            if (objects.GetValueOrDefault(member.Parent) is not { Reader:true }) continue;
            var child = member.Value;
            int depth = 0;
            // Bound work even for cyclic or unfamiliar collection factories.
            while (depth < 32 && elements.GetValueOrDefault(child) is { } element)
            {
                child = element;
                depth++;
            }
            if (objects.GetValueOrDefault(child) is not { WriterOnly:true } writer) continue;
            yield return new
            {
                module, type, method = member.Method, ilOffset = member.Offset,
                writerMethod = writer.Method, collectionDepth = depth,
                context = symbols ? name : null, parent = symbols ? member.Parent : null,
                child = symbols ? child : null
            };
        }
    }
}
