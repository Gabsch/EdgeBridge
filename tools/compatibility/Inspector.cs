using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace EdgeBridge.Compatibility;

// A path is a *possible* call chain. Include method groups, async lowering and
// visible interface implementations. Never describe a static edge as an invocation.
internal sealed class Inspector
{
    private sealed class Method(int module, MethodDefinitionHandle handle, Target target)
    {
        internal readonly int Module = module;
        internal readonly MethodDefinitionHandle Handle = handle;
        internal readonly Target Target = target;
        internal readonly HashSet<Method> Edges = [];
        internal readonly List<(int Offset, Observation Observation)> Sites = [];
        internal Method? Parent;
        internal bool Linked;
        internal string Symbol => Target.Owner + "::" + Target.Name;
    }

    // Inventory all selected contexts, independently of call-graph roots.
    // The .NET 10 generator assigns delegates or null in an object factory.
    // Never infer that a particular serializer dispatches to a writer at runtime.
    private sealed class Context(int module, int token, string name)
    {
        internal int Accessors;
        internal readonly ReaderContracts Contracts = new();
        internal IEnumerable<object> ReaderRisks(bool symbols) => Contracts.Findings(module + 1, token, name, symbols);
        private int factories, properties, writers, unresolved;

        internal void Inspect(Target call, OpCode previous, Target? producer)
        {
            const string metadata = "System.Text.Json.Serialization.Metadata.";
            if (call is { Owner: metadata + "JsonMetadataServices", Name: "CreateObjectInfo" })
                factories++;
            if (call.Owner != metadata + "JsonObjectInfoValues`1" || previous == OpCodes.Ldnull ||
                call.Name is not ("set_PropertyMetadataInitializer" or "set_SerializeHandler")) return;
            bool writer = call.Name == "set_SerializeHandler";
            if (previous != OpCodes.Newobj || producer?.Owner != (writer ? "System.Action`2" : "System.Func`2"))
                unresolved++;
            else if (writer) writers++;
            else properties++;
        }

        internal object Describe(bool symbols) => new
        {
            module = module + 1, type = token, symbol = symbols ? name : null, typedAccessors = Accessors,
            objectFactories = factories, propertyInitializers = properties, objectWriters = writers,
            unresolvedBindings = unresolved
        };
    }

    private readonly Dictionary<(int, TypeDefinitionHandle), Context> inventory = [];
    private readonly Types types = new();
    private readonly List<Method> methods = [];
    private readonly List<Method> roots = [];
    private readonly Dictionary<(int, MethodDefinitionHandle), Method> local = [];
    private readonly Dictionary<(string Owner, string Name, int Arity), List<Method>> index = [];
    private readonly Dictionary<string, List<string>> implementations = new(StringComparer.Ordinal);
    private readonly HashSet<string> contexts = new(StringComparer.Ordinal);

    private void Index(Image image, int module)
    {
        var reader = image.Metadata;
        foreach (var handle in reader.TypeDefinitions)
        {
            var def = reader.GetTypeDefinition(handle);
            var owner = types.Name(reader, handle);
            var context = !def.BaseType.IsNil && types.Name(reader, def.BaseType) ==
                "System.Text.Json.Serialization.JsonSerializerContext";
            if (context)
            {
                contexts.Add(owner);
                inventory.Add((module, handle), new(module, MetadataTokens.GetToken(handle), owner));
            }
            foreach (var impl in def.GetInterfaceImplementations())
            {
                string implemented = types.Name(reader, reader.GetInterfaceImplementation(impl).Interface);
                if (!implementations.TryGetValue(implemented, out var matches))
                    implementations[implemented] = matches = [];
                matches.Add(owner);
            }
            foreach (var h in def.GetMethods())
            {
                var target = Target.Decode(reader, types, h);
                if (context && target.Name.StartsWith("get_", StringComparison.Ordinal) &&
                    Rules.IsTypeInfo(target.Signature.ReturnType))
                    inventory[(module, handle)].Accessors++;
                var method = new Method(module, h, target);
                methods.Add(method);
                if (methods.Count > 100_000) throw new InvalidDataException();
                local.Add((module, h), method);
                if (MetadataTokens.GetToken(h) == image.EntryPoint) roots.Add(method);
                var key = (owner, target.Name, target.Signature.ParameterTypes.Length);
                if (!index.TryGetValue(key, out var list)) index[key] = list = [];
                list.Add(method);
            }
        }
        if (image.EntryPoint != 0 && !roots.Any(m => m.Module == module))
            throw new BadImageFormatException();
    }

    private void Link(Method source, Target call, bool virtualCall)
    {
        void Match(string owner, bool implementation = false)
        {
            var sig = call.Signature;
            if (index.TryGetValue((owner, call.Name, sig.ParameterTypes.Length), out var candidates))
                foreach (var candidate in candidates)
                    if (candidate.Target.Signature.GenericParameterCount == sig.GenericParameterCount &&
                        candidate.Target.Signature.ParameterTypes.SequenceEqual(implementation && call.ClosedOwner != null
                            ? call.ClosedParameters : sig.ParameterTypes))
                        source.Edges.Add(candidate);
        }
        if (call.Local.IsNil) Match(call.Owner);
        else source.Edges.Add(local[(source.Module, call.Local)]);
        if (virtualCall && implementations.TryGetValue(call.ClosedOwner ?? call.Owner, out var possible))
            foreach (var type in possible) Match(type, true);
    }

    private void Inspect(Image image, Method method)
    {
        var reader = image.Metadata;
        var definition = reader.GetMethodDefinition(method.Handle);
        var il = image.IL(definition);
        if (il is null) return;
        inventory.TryGetValue((method.Module, definition.GetDeclaringType()), out var context);
        var body = context == null ? null : new ReaderContracts.Body(context.Contracts,
            MetadataTokens.GetToken(method.Handle), reader, types);
        OpCode previous = default;
        Target? producer = null;
        foreach (var instruction in Instruction.Read(il))
        {
            if (instruction.IsCall)
            {
                var call = Target.Decode(reader, types, MetadataTokens.EntityHandle(instruction.Operand));
                body?.Step(instruction, call);
                Link(method, call, instruction.Code == OpCodes.Callvirt || instruction.Code == OpCodes.Ldvirtftn);
                // Start<TStateMachine> retains the actual state-machine type even when the
                // linker drops attributes. This distinguishes overloads and async lambdas.
                if (call.Name == "Start" && call.Arguments.Length == 1 &&
                    call.Owner.StartsWith("System.Runtime.CompilerServices.Async", StringComparison.Ordinal) &&
                    call.Owner.Contains("MethodBuilder", StringComparison.Ordinal))
                {
                    var stateType = call.Arguments[0].Split('[')[0];
                    if (index.TryGetValue((stateType, "MoveNext", 0), out var steps))
                        foreach (var step in steps.Where(s => s.Module == method.Module)) method.Edges.Add(step);
                }
                // ldnull before ldftn is a delegate receiver, not an options argument.
                bool capture = instruction.Code == OpCodes.Ldftn || instruction.Code == OpCodes.Ldvirtftn;
                if (!capture) context?.Inspect(call, previous, producer);
                // Constructor chaining does not allocate. The generated Default
                // singleton and other static fields can be initialized in .cctor.
                bool allocation = instruction.Code == OpCodes.Newobj && method.Target.Name != ".cctor";
                var match = Rules.Match(call, capture ? default : previous, capture ? null : producer, contexts, allocation);
                if (match is not null) method.Sites.Add((instruction.Offset, match));
                producer = capture ? null : call;
            }
            else
            {
                body?.Step(instruction, null);
                producer = null;
            }
            previous = instruction.Code;
        }
    }

    public object Scan(Image[] images, bool symbols, string? root)
    {
        for (int i = 0; i < images.Length; i++) Index(images[i], i);
        foreach (var method in methods) Inspect(images[method.Module], method);
        if (root != null)
        {
            roots.Clear();
            roots.Add(methods.Single(m => m.Symbol == root));
        }
        var pending = new Queue<Method>(roots);
        foreach (var m in roots) m.Linked = true;
        while (pending.TryDequeue(out var method))
        {
            foreach (var child in method.Edges)
            {
                if (child.Linked) continue;
                child.Linked = true;
                child.Parent = method;
                pending.Enqueue(child);
            }
        }

        List<string>? Path(Method m)
        {
            if (!symbols || !m.Linked) return null;
            var path = new List<string>();
            for (Method? current = m; current is not null; current = current.Parent) path.Add(current.Symbol);
            path.Reverse();
            return path;
        }

        var findings = methods.SelectMany(m => m.Sites.Select(s => new
        {
            module = m.Module + 1, method = MetadataTokens.GetToken(m.Handle), ilOffset = s.Offset,
            symbol = symbols ? m.Symbol : null, path = Path(m),
            reachability = m.Linked ? "possible" : "unlinked",
            feature = s.Observation.Feature, api = s.Observation.Api,
            contract = s.Observation.Contract, anonymous = s.Observation.Anonymous,
            directContextAccessor = s.Observation.DirectContextAccessor
        })).ToArray();
        return new
        {
            images = images.Length, roots = roots.Count, methods = methods.Count,
            possibleMethods = methods.Count(m => m.Linked),
            contextTypes = inventory.Count, typedAccessors = inventory.Values.Sum(c => c.Accessors), findings,
            readerRisks = inventory.Values.SelectMany(c => c.ReaderRisks(symbols)).ToArray(),
            contextInventory = inventory.Values.Select(c => c.Describe(symbols)).ToArray()
        };
    }

    private static int Main()
    {
        var images = new List<Image>();
        try
        {
            using var input = JsonDocument.Parse(Console.OpenStandardInput());
            var options = input.RootElement;
            foreach (var bytes in options.GetProperty("images").EnumerateArray())
                images.Add(new Image(bytes.GetBytesFromBase64()));
            var result = new Inspector().Scan(images.ToArray(), options.GetProperty("symbols").GetBoolean(),
                options.GetProperty("root").GetString());
            Console.WriteLine(JsonSerializer.Serialize(result, new JsonSerializerOptions
            {
                DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
            }));
            return 0;
        }
        catch (Exception)
        {
            Console.Error.WriteLine("Cannot inspect the selected managed images or locate a unique root.");
            return 1;
        }
        finally { foreach (var image in images) image.Dispose(); }
    }
}
