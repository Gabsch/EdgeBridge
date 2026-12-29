"""Fresh workerd process per stage. Linux x64, time-stamped local datagrams only."""
import argparse
import hashlib
import http.client
import json
import os
import platform
from random import Random
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'benchmarks'))
import run

BASE = ['minimal', 'terminal-eager', 'terminal', 'routing', 'ok-eager', 'ok', 'diagnostics',
        'callbacks', 'disposal', 'binding-eager', 'binding']
VARIANTS = ['ok-eager', 'typed-eager', 'core-eager']
STAGES = BASE + ['routing-eager'] + VARIANTS[1:] + ['quiet/' + k for k in VARIANTS]
LABELS = ['mono', 'setup', 'ready', 'enter', 'adjacent', 'decoded', 'features', 'context',
          'handler', 'application', 'snapshot', 'finish', 'dispose', 'encoded', 'received']
STAMP = getattr(socket, 'SO_TIMESTAMPNS', 35)  # SO_TIMESTAMPNS_OLD on Linux x64
PREFIX = b'EB_CHECK '
FLAGS = ['new_module_registry', 'enable_request_signal']


def config(path, files, stage, node):
    quote = json.dumps
    trace = not stage.startswith('quiet/')
    mode = stage.removeprefix('quiet/')
    wrapper = f"""import {{createWorker}} from './index.js';
globalThis.probeMode = {quote(mode)};
globalThis.trace = {quote(trace)};
globalThis.emit = globalThis.trace ? k => console.log('EB_CHECK ' + k) : () => {{}};
const app = createWorker();
export default {{fetch(r,e,c) {{
  if (new URL(r.url).pathname === '/stats')
    return new Response(globalThis.probeStats(false));
  return app.fetch(r,e,c);
}}}};"""
    modules = [f'(name="front.mjs",esModule={quote(wrapper)})']
    for name in files:
        kind = 'wasm' if name.endswith('.wasm') else 'esModule'
        modules.append(f'(name="{name}",{kind}=embed "{name}")')
    origin = 'export default {fetch(r){return new Response(new URL(r.url).pathname.slice(4))}}'
    flags = FLAGS + (['nodejs_compat'] if node else [])
    settings = f'compatibilityDate="2026-01-01",compatibilityFlags={quote(flags)}'
    (path / 'bench.capnp').write_text(f'''using W = import "/workerd/workerd.capnp";
const config :W.Config = (services=[
  (name="echo",worker=({settings},modules=[(name="echo.mjs",esModule={quote(origin)})])),
  (name="app",worker=({settings},bindings=[(name="ORIGIN",service="echo")],
    modules=[{",".join(modules)}]))],
  sockets=[(name="http",address="127.0.0.1:0",http=(),service="app")]);''')


def marks(sock):
    entries = []
    while True:
        try:
            msg, controls, flags, _ = sock.recvmsg(8192, 256, socket.MSG_DONTWAIT)
        except BlockingIOError:
            return entries
        if flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC):
            raise ValueError('Truncated local event')
        if not msg.startswith(PREFIX):
            continue
        stamps = [v for level, kind, v in controls if level == socket.SOL_SOCKET and kind == STAMP]
        if len(stamps) != 1:
            raise ValueError('No unique kernel timestamp')
        sec, ns = struct.unpack('qq', stamps[0])
        entries.append((msg[len(PREFIX):].strip().decode('ascii'), sec * 10**9 + ns))


def verify_stats(stage, stats, n):
    mode = stage.removeprefix('quiet/')
    binding = mode.startswith('binding')
    callbacks = binding or mode in ('callbacks', 'disposal')
    scope = mode not in ('minimal', 'terminal', 'routing')
    for key, value in dict(active=0, live=0, collections=n, disposed=n, outgoing=n,
                           scopes=n if scope else 0, origins=n if mode.endswith('-eager') or binding else 0,
                           starting=n if callbacks else 0, completed=n if callbacks else 0,
                           asyncDisposals=n if binding or mode == 'disposal' else 0,
                           exchanges=n if binding else 0).items():
        if stats.get(key, None if key in ['active', 'live'] else 0) != value:
            raise ValueError(f'{stage} unexpected {key} count {stats.get(key)}')
    if (stats.get('events', 0) > 0) != (mode == 'diagnostics'):
        raise ValueError('Unexpected diagnostics')


def trial(binary, path, files, stage, node, block):
    config(path, files, stage, node)
    rx, tx = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
    rx.setsockopt(socket.SOL_SOCKET, STAMP, 1)
    with rx, tx, run.worker(binary, path, trace=tx) as (pid, port, listen):
        client = http.client.HTTPConnection('127.0.0.1', port, timeout=run.TIMEOUT)
        row = dict(block=block, node=node, stage=stage, listen=listen)
        try:
            client.connect()
            for i, key in enumerate(['Case000000', 'Case000001']):
                cpu = run.metrics(pid)['cpuNs']
                mono = run.now()
                start = time.time_ns()
                client.request('GET', '/hello', headers={'X-Key': key})
                response = client.getresponse()
                data = response.read()
                end = time.time_ns()
                elapsed = run.now() - mono
                cpu = run.metrics(pid)['cpuNs'] - cpu
                if (response.status != 200 or response.getheader('content-type') != 'application/json; charset=utf-8'
                        or data != ('{"message":"Hello ' + key + '"}').encode()):
                    raise ValueError(f'{stage} invalid response {response.status}')
                if abs(elapsed - (end - start)) > 1_000_000:
                    raise ValueError('Realtime clock drift')
                events = marks(rx)
                if stage.startswith('quiet/'):
                    if events:
                        raise ValueError('Markers in control')
                else:
                    events.append(('received', end))
                    names = LABELS if i == 0 else LABELS[3:]
                    if [e[0] for e in events] != names:
                        raise ValueError(f'Unexpected marker order: {[e[0] for e in events]}')
                    boundaries = [start] + [e[1] for e in events]
                    row['repeat' if i else 'first'] = [b-a for a,b in zip(boundaries, boundaries[1:])]
                row['reuse' if i else 'cold'] = [end-start, cpu]
            client.request('GET', '/stats')
            stats = client.getresponse()
            if stats.status != 200:
                raise ValueError('Missing counters')
            verify_stats(stage, json.loads(stats.read()), 2)
            return row
        finally:
            client.close()


def prepare(bundle, path):
    raw = (bundle/'manifest.json').read_bytes()
    m = json.loads(raw)
    if (m['main'] != 'Lifecycle.Worker' or m['mode'] != 'consumer' or
            m['compatibilityDate'] != '2026-01-01' or m['compatibilityFlags'] != FLAGS):
        raise ValueError('Wrong workload or settings')
    if len(m['files']) != 13 or m['files'][0]['name'] != 'index.js':
        raise ValueError('Unexpected bundle layout')
    files = []
    for item in m['files']:
        name = item['name']
        if not re.fullmatch(r'[\w.-]+', name) or (path/name).exists():
            raise ValueError('Invalid module')
        contents = (bundle/'server'/name).read_bytes()
        if len(contents) != item['bytes'] or hashlib.sha256(contents).hexdigest() != item['sha256']:
            raise ValueError('Invalid module identity')
        (path/name).write_bytes(contents)
        files.append(name)
    return files, hashlib.sha256(raw).hexdigest()


def regex(binary, path, files, node, stage):
    # Separate untimed diagnostic. Only emit a constant when Tick reports the
    # specific ASP.NET Core placeholder. Never record the exception text.
    config(path, files, 'quiet/' + stage, node)
    entry = path / 'index.js'
    original = entry.read_bytes()
    target = b'            completion.reject(error);'
    if original.count(target) != 1:
        raise ValueError('Unexpected scheduler error path')
    entry.write_bytes(original.replace(target, b"""
            if (String(error).includes('Microsoft.AspNetCore.Routing.Constraints.RegexErrorStubRouteConstraint'))
              console.log('EB_CHECK regexStub');
            completion.reject(error);"""))
    rx, tx = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
    rx.setsockopt(socket.SOL_SOCKET, STAMP, 1)
    results = []
    try:
        with rx, tx, run.worker(binary, path, trace=tx) as (_, port, _):
            client = http.client.HTTPConnection('127.0.0.1', port, timeout=run.TIMEOUT)
            try:
                for code in ('XX', 'ZZ'):
                    client.request('GET', '/sku/' + code, headers={'X-Key': 'Case000000'})
                    res = client.getresponse()
                    body = res.read()
                    if body != (b'{"message":"Hello Case000000"}' if res.status == 200 else b''):
                        raise ValueError('Regex response mismatch')
                    markers = [key for key, _ in marks(rx)]
                    if markers != (['regexStub'] if res.status == 500 else []):
                        raise ValueError('Unexpected regex failure')
                    results.append(res.status)
            finally:
                client.close()
    finally:
        entry.write_bytes(original)
    return results


def constraints(binary, path, files):
    return [[regex(binary, path, files, node, stage)
             for stage in ['regex-eager', 'core-regex-eager']] for node in [False, True]]


def order(block):
    # Reverse the relative order of every comparison in the next block.
    stages = STAGES.copy()
    Random(2600 + block // 2).shuffle(stages)
    return stages[::-1] if block % 2 else stages


def measure(bundle, blocks):
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        raise ValueError('Linux x64 socket timestamps required')
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as scratch:
        path = Path(scratch)
        files, manifest = prepare(bundle, path)
        report = dict(schema=1, blocks=blocks, labels=LABELS, flags=FLAGS, manifest=manifest,
                      workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                      python=platform.python_version(), system=platform.system(), machine=platform.machine(),
                      regex=constraints(binary, path, files), trials=[])
        for block in range(blocks):
            for i, stage in enumerate(order(block)):
                for node in ([False, True] if (i + block // 2) % 2 else [True, False]):
                    report['trials'].append(trial(binary, path, files, stage, node, block))
            print(f'Completed {block+1}/{blocks} blocks', file=sys.stderr, flush=True)
        return report


def validate(report):
    rows, blocks = report['trials'], report['blocks']
    if (report['schema'] != 1 or report['labels'] != LABELS or report['flags'] != FLAGS
            or not re.fullmatch('[a-f0-9]{64}', report['manifest']) or type(blocks) is not int
            or report['system'] != 'Linux' or report['machine'] != 'x86_64'
            or blocks < 2 or blocks % 2 or len(rows) != blocks * 2 * len(STAGES)):
        raise ValueError('Incomplete measurements')
    if report['regex'] != [[[200, 404], [500, 500]]] * 2:
        raise ValueError('Review the routing constraint controls')
    expected = [(b, stage, node) for b in range(blocks) for i, stage in enumerate(order(b))
                for node in ([False, True] if (i+b//2) % 2 else [True, False])]
    if [(r['block'], r['stage'], r['node']) for r in rows] != expected:
        raise ValueError('Missing or unordered trial')
    for row in rows:
        if type(row['listen']) is not int or row['listen'] <= 0:
            raise ValueError('Missing startup')
        for label, marker, count in [('cold', 'first', len(LABELS)), ('reuse', 'repeat', len(LABELS)-3)]:
            if len(row[label]) != 2 or any(type(n) is not int or n <= 0 for n in row[label]):
                raise ValueError('Missing request sample')
            if row['stage'].startswith('quiet/'):
                if marker in row:
                    raise ValueError('Unexpected control interval')
            elif (len(row[marker]) != count or sum(row[marker]) != row[label][0]
                  or any(type(n) is not int or n <= 0 for n in row[marker])):
                raise ValueError('Intervals do not cover the request')


def summarize(report):
    validate(report)
    for node in [False, True]:
        print('nodejs_compat', node, 'medians in ms')
        groups = {stage: [r for r in report['trials'] if r['node'] == node and r['stage'] == stage]
                  for stage in STAGES}
        print('stage, first wall, CPU, reuse wall, CPU, dispatch wall')
        for stage, group in groups.items():
            series = [[*r['cold'], *r['reuse']] + ([sum(r['first'][3:])] if 'first' in r else [])
                      for r in group]
            print(stage, *(f'{median(col)/1e6:.2f}' for col in zip(*series, strict=True)))
        primary = groups['ok-eager']
        times = [r['first'][3:] for r in primary]
        share = median((a[2]+a[5])/sum(a) for a in times)
        print(f'Decode + pre-handler median share {share:.1%}, largest decode {sum(max(a)==a[2] for a in times)}')
        print('Second decode ms', round(median(r['repeat'][2] for r in primary)/1e6, 3))
        for stage in VARIANTS:
            print(stage, 'intervals', {name: round(median(col)/1e6, 3) for name, col in
                  zip(LABELS, zip(*(r['first'] for r in groups[stage]), strict=True), strict=True)})
        for stage, control in [('quiet/typed-eager','quiet/ok-eager'), ('quiet/core-eager','quiet/ok-eager'),
                               ('ok-eager', 'quiet/ok-eager')]:
            for i, clock in enumerate(['wall', 'CPU']):
                changes = [(a['cold'][i] - b['cold'][i])/1e6
                           for a,b in zip(groups[stage], groups[control], strict=True)]
                print(stage, 'vs', control, clock, f'{median(changes):+.2f} ms, '
                      f'lower in {sum(c < 0 for c in changes)}/{len(changes)}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='Instrumented bundle or saved JSON record')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--blocks', type=int, default=8)
    args = parser.parse_args()
    if args.output is None:
        summarize(json.loads(args.input.read_text()))
    elif args.blocks < 2 or args.blocks % 2 or args.output.exists():
        parser.error('Supply a positive even block count and a new output file')
    else:
        result = measure(args.input, args.blocks)
        validate(result)
        with args.output.open('x') as out:
            run.save(result, out)
        summarize(result)
