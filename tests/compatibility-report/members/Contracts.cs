using System.Text.Json;
using System.Text.Json.Serialization;

namespace MemberFixture;

internal sealed record Leaf(string Value);
internal sealed record SkippedLeaf(string Value);
internal sealed class Folder
{
    public Folder? Parent { get; set; }
    public Leaf? MemberNameCanary { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public Leaf? Second { get; set; }
    public List<Leaf>? History { get; set; }
    public Leaf[]? Array { get; set; }
    public IReadOnlyDictionary<string, List<Leaf>>? Groups { get; set; }
    [JsonIgnore]
    public SkippedLeaf? Ignored { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenReading)]
    public SkippedLeaf? OutputOnly { get; set; }
    [JsonConverter(typeof(Alternate))]
    public SkippedLeaf? Converted { get; set; }
}

internal sealed class Alternate : JsonConverter<SkippedLeaf>
{
    public override SkippedLeaf Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options) =>
        new(reader.GetString()!);
    public override void Write(Utf8JsonWriter writer, SkippedLeaf value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value.Value);
}

[JsonSerializable(typeof(Folder), GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(Leaf), GenerationMode = JsonSourceGenerationMode.Serialization)]
[JsonSerializable(typeof(SkippedLeaf), GenerationMode = JsonSourceGenerationMode.Serialization)]
internal sealed partial class Mixed : JsonSerializerContext;

[JsonSerializable(typeof(Folder), GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(Leaf))]
internal sealed partial class Complete : JsonSerializerContext;
