"""Build the marked SDK diagnostic in a disposable export of HEAD."""
import subprocess
import sys
import tempfile
from pathlib import Path

from sdk import once

ROOT = Path(__file__).resolve().parents[2]


def instrument(source):
    anchor = '    [JSImport("hostStarted", "edgebridge")]'
    source = once(source, anchor, '''    [JSImport("checkpoint", "edgebridge")]
    private static partial Task Checkpoint(string stage);

''' + anchor)
    def marks(names):
        return [f'await Checkpoint("{name}");' for name in names]

    for anchor, before, after in [
        ('var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });',
         ['enter', 'adjacent'], ['builder']),
        ('var app = builder.Build();', ['services'], ['build']),
        ('await app.StartAsync();', ['configure'], ['start']),
    ]:
        indent = ' ' * (12 if 'await app' in anchor else 8)
        source = once(source, anchor, ('\n' + indent).join(marks(before) + [anchor] + marks(after)))
    return source


def build(dest):
    if dest.exists():
        raise ValueError('Provide a fresh output directory')
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)
        with tempfile.TemporaryFile() as archive:
            subprocess.run(['git', 'archive', 'HEAD'], cwd=ROOT, stdout=archive, check=True)
            archive.seek(0)
            subprocess.run(['tar', '-xf', '-'], cwd=path, stdin=archive, check=True)
        host = path / 'src/EdgeBridge.Runtime.Mono/WorkerHost.cs'
        host.write_text(instrument(host.read_text()))
        subprocess.run(['bash', 'benchmarks/build.sh', str(dest)], check=True, cwd=path)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 -B benchmarks/startup/host.py NEW_BUNDLE_ROOT')
    build(Path(sys.argv[1]).resolve())
