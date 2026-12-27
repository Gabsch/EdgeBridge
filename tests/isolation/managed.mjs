// Add diagnostics only to a disposable copy. The normal lab keeps its original ABI.
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const [, , src, dest] = process.argv;
for (const name of ['MonoLab.csproj', 'global.json', 'InProcessWasm.targets', 'main.js', 'worker.mjs', 'page.mjs', 'pack.mjs']) {
  copyFileSync(join(src, name), join(dest, name));
}
function change(name, replacements) {
  let text = readFileSync(join(src, name), 'utf8');
  for (const [anchor, replacement] of replacements) {
    const parts = text.split(anchor);
    assert.equal(parts.length, 2, 'Managed fixture anchor changed: ' + anchor);
    text = parts.join(replacement);
  }
  writeFileSync(join(dest, name), text);
}
change('Probe.cs', [
  ['return Transform(reply);', `var body = await RoundTrip("Resume" + input);
        if (body != "body-" + input) throw new InvalidOperationException("Crossed host response");
        return Transform(reply);`],
  ['public static void Main()', `[JSImport("disposed", "edgebridge")]
    internal static partial void Disposed(string key, int id);
    public static void Main()`]
]);
change('Server.cs', [
  ['var value = await TransformAsync(input);', 'scope.Key = input;\n        var value = await TransformAsync(input);'],
  ['public void Dispose() => Disposals++;', `public string? Key { get; set; }
    public void Dispose()
    {
        Disposals++;
        if (Key != null) Probe.Disposed(Key, Id);
    }`]
]);
