"""Split the first SDK request at acknowledged loopback checkpoints. Linux only."""
import argparse
import asyncio
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import run

TARGETS = ['stock', 'marked']
MARKS = ['admit', 'noop', 'runtime', 'entry', 'exports', 'host']
HOST = ['enter', 'adjacent', 'builder', 'services', 'build', 'configure', 'start']
DETAILED = MARKS[:-1] + HOST + ['host']
CLOCKS = ['wallNs', 'cpuNs', 'leaderNs']
LOCAL = '127.0.0.1'


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Expected exactly one occurrence of {old!r}')
    return text.replace(old, new)


def instrument(source, managed=False):
    # Only initialization emits markers. The transport is still the SDK default.
    markers = [
        ("stage = 'mono';", "await checkpoint('admit');\n    await checkpoint('noop');"),
        ("stage = 'timers';", "await checkpoint('runtime');"),
        ("stage = 'exports';", "await checkpoint('entry');"),
        ("stage = 'aspnet';", "await checkpoint('exports');"),
        ("stage = 'body-transport';", "await checkpoint('host');"),
    ]
    for anchor, code in markers:
        source = once(source, anchor, code + '\n    ' + anchor)
    source = once(source, 'channel.bind(host);',
                  "channel.bind(host);\n    if (channel.binary) throw Error('Expected base64-v1');")
    if managed:
        source = once(source, 'loadRuntime({...imports, hostStarted()',
                      'loadRuntime({...imports, checkpoint, hostStarted()')
    return """import { env } from 'cloudflare:workers';
async function checkpoint(stage) {
  const ack = await env.METER.fetch('http://meter.invalid/' + stage);
  if (ack.status !== 204) throw Error('Invalid startup checkpoint');
}
""" + source


def comparable_loader(path):
    source = path.read_text()
    prefix, data = source.split('/*json-start*/')
    data, suffix = data.split('/*json-end*/')
    config = json.loads(data)
    assets = config['resources']
    del assets['hash']
    # The extra JS import and awaits can change trimming, including two system
    # images. Keep the application, loader code and other resources identical.
    for item in assets['coreAssembly'] + assets['assembly']:
        if item['virtualPath'] in {'System.Private.CoreLib.wasm',
                                   'System.Runtime.InteropServices.JavaScript.wasm',
                                   'CornerStore.Worker.wasm', 'EdgeBridge.AspNetCore.wasm'}:
            del item['hash'], item['name']
    return prefix, config, suffix


def check_modules(stock, marked):
    names = {p.name for p in stock.iterdir()}
    if names != {p.name for p in marked.iterdir()}:
        raise ValueError('Different module lists')
    for name in names - {'dotnet.js', 'assemblies.js'}:
        if (stock / name).read_bytes() != (marked / name).read_bytes():
            raise ValueError(f'Unexpected module difference in {name}')
    if comparable_loader(stock / 'dotnet.js') != comparable_loader(marked / 'dotnet.js'):
        raise ValueError('Unexpected difference in SDK loader or application')


def prepare(bundle, root, managed=None):
    metadata = {}
    hashes = {}
    for target in TARGETS:
        path = root / target
        path.mkdir()
        origin = managed if managed and target == 'marked' else bundle
        metadata[target] = run.prepare(origin, 'aspnet', path)
        if 'export const bodyTransport' in (path / 'assemblies.js').read_text():
            raise ValueError('Rebuild with the SDK default transport')
    if managed is None and metadata['stock'] != metadata['marked']:
        raise ValueError('Input bundle changed')
    if managed:
        for key in ('flags', 'date', 'runtime', 'package'):
            if metadata['stock'][key] != metadata['marked'][key]:
                raise ValueError('Bundle settings differ')
        check_modules(root / 'stock', root / 'marked')
    for target in TARGETS:
        entry = root / target / 'index.js'
        if target == 'marked':
            entry.write_text(instrument(entry.read_text(), managed is not None))
        hashes[target] = hashlib.sha256(entry.read_bytes()).hexdigest()
    return metadata, hashes


def point(pid):
    # schedstat field 1 is the CPU time of the thread with TID == PID.
    wall = run.now()
    leader = int(Path(f'/proc/{pid}/task/{pid}/schedstat').read_text().split()[0])
    return [wall, run.metrics(pid)['cpuNs'], leader]


def delta(start, end):
    return [b - a for a, b in zip(start, end, strict=True)]


async def trial(binary, directory, target, pair, expected_marks):
    marks = {}
    errors = []

    async def meter(reader, writer):
        try:
            async with asyncio.timeout(run.TIMEOUT):
                header = await reader.readuntil(b'\r\n\r\n')
                mark = expected_marks[len(marks)]
                if header.split(b'\r\n', 1)[0] != f'GET /{mark} HTTP/1.1'.encode():
                    raise ValueError('Unexpected checkpoint')
                marks[mark] = point(pid)
                writer.write(b'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n')
                await writer.drain()
        except Exception as exc:
            errors.append(type(exc).__name__)
        finally:
            writer.close()

    async with await asyncio.start_server(meter, LOCAL, 0) as listener:
        if target == 'marked':
            port = listener.sockets[0].getsockname()[1]
            config = directory / 'bench.capnp'
            original = config.read_text()
            config.write_text(once(original, 'worker=(', 'worker=(bindings=[(name="METER",service="meter")],'))
            config.write_text(once(config.read_text(), 'services=[',
                f'services=[(name="meter",external=(address="{LOCAL}:{port}",http=())),'))
        try:
            with run.worker(binary, directory) as (pid, port, listen):
                ready = run.metrics(pid)
                reader, writer = await asyncio.wait_for(asyncio.open_connection(LOCAL, port), run.TIMEOUT)
                row = dict(pair=pair, target=target, listenNs=listen, readyCpuNs=ready['cpuNs'])
                try:
                    for i, label in enumerate(['first', 'second']):
                        wire, expected = run.request(2 * pair + i)
                        start = point(pid)
                        writer.write(wire)
                        result = await run.response(reader, expected, start[0])
                        end = point(pid)
                        if type(result) is not int or result <= 0 or errors:
                            raise RuntimeError(f'{target} {label} failed: {result}, {errors}')
                        if list(marks) != (expected_marks if target == 'marked' else []):
                            raise RuntimeError('Unexpected checkpoint sequence')
                        row[label] = delta(start, end)
                        if i == 0 and target == 'marked':
                            boundaries = [start, *marks.values(), end]
                            row['parts'] = {name: delta(a, b) for name, a, b in
                                            zip(expected_marks + ['dispatch'], boundaries[:-1], boundaries[1:], strict=True)}
                finally:
                    writer.close()
                    await writer.wait_closed()
        finally:
            if target == 'marked':
                config.write_text(original)
    return row


def order(pair):
    return TARGETS[::-1] if pair % 2 else TARGETS


def intervals(report):
    return (DETAILED if 'hostBundle' in report else MARKS) + ['dispatch']


def validate(report):
    pairs, rows = report['pairs'], report['trials']
    if (report['schema'] != 1 or report['clocks'] != CLOCKS or type(pairs) is not int
            or pairs < 1 or len(rows) != pairs * 2 or report['transport'] != 'base64-v1'):
        raise ValueError('Invalid startup report')
    if 'hostBundle' in report:
        digest = report['hostBundle']['digest']
        if any(report['hostBundle'][k] != report['bundle'][k] for k in ('flags', 'date', 'runtime', 'package')):
            raise ValueError('Invalid host bundle settings')
        if digest == report['bundle']['digest'] or not re.fullmatch('[a-f0-9]{64}', digest):
            raise ValueError('Expected separately instrumented managed bundle')
    hashes = report['entrySha256']
    if (hashes['stock'] == hashes['marked'] or
            not all(re.fullmatch('[a-f0-9]{64}', value)
                    for value in (hashes['stock'], hashes['marked'], report['bundle']['digest']))):
        raise ValueError('Invalid bundle or entry identity')
    for i, row in enumerate(rows):
        if row['pair'] != i // 2 or row['target'] != order(i // 2)[i % 2]:
            raise ValueError('Incomplete pair or unexpected order')
        parts = row.get('parts', {})
        if list(parts) != (intervals(report) if row['target'] == 'marked' else []):
            raise ValueError('Missing or unordered stage')
        if any(type(n) is not int or n <= 0 for n in (row['listenNs'], row['readyCpuNs'])):
            raise ValueError('Invalid ready measurement')
        for sample in (row['first'], row['second'], *parts.values()):
            if (len(sample) != len(CLOCKS) or sample[0] == 0 or
                    any(type(n) is not int or n < 0 for n in sample)):
                raise ValueError('Failed or missing sample')
        if 0 in row['first'] or 0 in row['second']:
            raise ValueError('Missing request CPU time')
        if parts and [sum(axis) for axis in zip(*parts.values())] != row['first']:
            raise ValueError('Stage totals do not reconcile')


def summarize(report):
    validate(report)
    rows = report['trials']
    stock, marked = [[row for row in rows if row['target'] == target] for target in TARGETS]

    def show(label, samples):
        values = [median(axis) / 1e6 for axis in zip(*samples)]
        print(f'{label:24s}', *(f'{value:9.3f}' for value in values))

    print(f'{len(marked)} pairs, median ms     wall       CPU    leader')
    for trials in [stock, marked]:
        show(trials[0]['target'] + ' listen', [[row['listenNs'], row['readyCpuNs']] for row in trials])
    for key in ['first', 'second']:
        show('stock ' + key, [row[key] for row in stock])
        show('marked ' + key, [row[key] for row in marked])
        show('paired change ' + key, [delta(s[key], m[key]) for s, m in zip(stock, marked)])
    parts = intervals(report)
    for part in parts:
        show(part, [row['parts'][part] for row in marked])
    if 'hostBundle' in report:
        parts = ['builder', 'services', 'build', 'configure', 'start']
        print('Largest managed interval among', parts)
        for axis, key in enumerate(CLOCKS[:2]):
            winners = [max(parts, key=lambda p: row['parts'][p][axis]) for row in marked]
            print(key, {p: winners.count(p) for p in parts})
        return
    for axis, key in enumerate(CLOCKS[:2]):
        share = median((row['parts']['host'][axis] + row['parts']['dispatch'][axis])
                       / row['first'][axis] for row in marked)
        print(key, f'host + dispatch median share {share:.1%}')
        print(key, 'largest phase counts', {part: sum(
            max(parts, key=lambda p: row['parts'][p][axis]) == part for row in marked)
            for part in parts})


async def measure(bundle, pairs, managed=None):
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        metadata, hashes = prepare(bundle, root, managed)
        rows = []
        report = dict(schema=1, pairs=pairs, transport='base64-v1', clocks=CLOCKS,
                      workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                      system=platform.system(), machine=platform.machine(),
                      python=platform.python_version(), affinity=len(os.sched_getaffinity(0)),
                      bundle=metadata['stock'], entrySha256=hashes, trials=rows)
        if managed:
            report['hostBundle'] = metadata['marked']
        for pair in range(pairs):
            for target in order(pair):
                rows.append(await trial(binary, root / target, target, pair, intervals(report)[:-1]))
        validate(report)
        return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='Benchmark bundle root or saved startup JSON')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--pairs', type=int, default=18)
    parser.add_argument('--host', type=Path, help='Separate build from host.py with managed checkpoints')
    args = parser.parse_args()
    if not args.output:
        summarize(json.loads(args.input.read_text()))
    elif args.pairs < 1 or args.output.exists():
        parser.error('Supply a positive pair count and a new output file')
    else:
        report = asyncio.run(measure(args.input, args.pairs, args.host))
        with args.output.open('x') as out:
            run.save(report, out)
        summarize(report)
