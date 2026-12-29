"""Linux loopback benchmark. One workerd process per trial, no application instrumentation."""
import argparse
import asyncio
import ctypes
import hashlib
import json
import os
import platform
import re
import select
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

TARGETS = ['js', 'mono', 'aspnet']
WIDTH = 8
WARMUP = 16
TIMEOUT = 15
now = time.perf_counter_ns


def save(report, out):
    # Keep trial arrays compact and put each trial on its own line for review.
    metadata = {k: v for k, v in report.items() if k != 'trials'}
    out.write(json.dumps(metadata, indent=2)[:-2] + ',\n  "trials": [\n')
    out.write(',\n'.join('    ' + json.dumps(row, separators=(',', ':'))
                        for row in report['trials']))
    out.write('\n  ]\n}\n')


def prepare(root, target, scratch):
    bundle = root / target
    manifest = json.loads((bundle / 'manifest.json').read_text())
    profiles = {'js': ('js', None), 'mono': ('mono', 'MonoLab'),
                'aspnet': ('consumer', 'CornerStore.Worker'),
                'transport': ('consumer', 'TransportCheck.Worker')}
    if (manifest['mode'], manifest.get('main')) != profiles[target]:
        raise ValueError(f'Wrong workload in {target}')
    modules = []
    digest = hashlib.sha256()
    size = 0
    for item in manifest['files']:
        name = item['name']
        if not re.fullmatch(r'[\w.-]+', name) or (scratch / name).exists():
            raise ValueError('Invalid module name')
        data = (bundle / 'server' / name).read_bytes()
        if len(data) != item['bytes'] or hashlib.sha256(data).hexdigest() != item['sha256']:
            raise ValueError('Bundle no longer matches manifest')
        digest.update((name + '\0' + item['sha256']).encode())
        size += len(data)
        (scratch / name).write_bytes(data)
        kind = 'wasm' if name.endswith('.wasm') else 'esModule'
        modules.append(f'(name="{name}",{kind}=embed "{name}")')
    if (manifest['entry'] != 'index.js' or manifest['files'][0]['name'] != 'index.js'
            or size != manifest['raw']):
        raise ValueError('Unexpected bundle layout')
    flags = manifest['compatibilityFlags']
    date = manifest['compatibilityDate']
    (scratch / 'bench.capnp').write_text(f'''using W = import "/workerd/workerd.capnp";
const config :W.Config = (services=[(name="app",worker=(
  compatibilityDate={json.dumps(date)},compatibilityFlags={json.dumps(flags)},
  modules=[{",".join(modules)}]))],
  sockets=[(name="http",address="127.0.0.1:0",http=(),service="app")]);''')
    return dict(raw=size, gzipSum=manifest['gzipSum'], modules=len(modules),
                assemblies=len(manifest['assemblies']), digest=digest.hexdigest(),
                flags=flags, date=date, runtime=manifest.get('version'),
                package=manifest.get('packageVersion'))


@contextmanager
def worker(binary, directory, *, trace=None):
    read, write = os.pipe()
    with os.fdopen(read, 'rb') as control, tempfile.TemporaryFile() as logs:
        start = now()
        try:
            proc = subprocess.Popen([binary, 'serve', f'--control-fd={write}', 'bench.capnp'],
                                    cwd=directory, env={'PATH': os.environ['PATH']},
                                    pass_fds=(write,), stdin=subprocess.DEVNULL,
                                    stdout=logs if trace is None else trace, stderr=subprocess.STDOUT)
        finally:
            os.close(write)
        try:
            if not select.select([read], [], [], TIMEOUT)[0]:
                raise TimeoutError('No listener')
            line = control.readline()
            elapsed = now() - start
            event = json.loads(line or b'{}')
            if event.get('event') != 'listen' or event.get('socket') != 'http':
                raise RuntimeError('No HTTP listener, check workerd and module compatibility')
            yield proc.pid, event['port'], elapsed
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def metrics(pid):
    # Linux process CPU clock includes all workerd threads. VmHWM is cumulative.
    clock = ctypes.c_int()
    err = ctypes.CDLL(None).clock_getcpuclockid(pid, ctypes.byref(clock))
    if err:
        raise OSError(err, 'Could not read workerd CPU clock')
    cpu = time.clock_gettime_ns(clock.value)
    status = Path(f'/proc/{pid}/status').read_text()
    peak = int(re.search(r'^VmHWM:\s+(\d+) kB', status, re.M)[1])
    return dict(cpuNs=cpu, peakKiB=peak)


def request(number):
    name = f'Case{number:06d}'
    return (f'GET /hello/{name} HTTP/1.1\r\nHost: sample.invalid\r\n\r\n'.encode(),
            json.dumps({'message': 'Hello ' + name}, separators=(',', ':')).encode())


async def response(reader, expected, start):
    # This fixture always produces fixed-length JSON. Reject framing drift.
    try:
        async with asyncio.timeout(TIMEOUT):
            status, *lines = (await reader.readuntil(b'\r\n\r\n')).split(b'\r\n')
            if not status.startswith(b'HTTP/1.1 200 '):
                return 'status'
            headers = dict(line.lower().split(b': ', 1) for line in lines if line)
            if headers.get(b'content-type') != b'application/json; charset=utf-8':
                return 'type'
            if headers.get(b'content-length') != str(len(expected)).encode():
                return 'length'
            body = await reader.readexactly(len(expected))
            elapsed = now() - start
            return elapsed if body == expected else 'body'
    except (OSError, EOFError, ValueError, asyncio.LimitOverrunError) as exc:
        return type(exc).__name__


async def phase(pid, lanes, requests):
    width = len(lanes)
    cpu = metrics(pid)['cpuNs']
    begin = now()
    values = []
    for offset in range(0, len(requests), width):
        reads = []
        # Submit the whole wave on separate sockets before awaiting any result.
        for (reader, writer), (wire, expected) in zip(lanes, requests[offset:offset+width]):
            start = now()
            writer.write(wire)
            reads.append(response(reader, expected, start))
        values.extend(await asyncio.gather(*reads))
        if any(isinstance(v, str) for v in values[-width:]):
            break  # Do not reuse a connection with uncertain framing.
    elapsed = now() - begin
    sample = metrics(pid)
    sample['cpuNs'] -= cpu
    return dict(width=width, wallNs=elapsed, values=values, **sample)


async def trial(binary, directory, index, count):
    batches = [('first', 1, 1), ('warmup', WIDTH, WARMUP)]
    steady = [('serial', 1, count), ('waves', WIDTH, count)]
    batches += steady[::-1] if index % 2 else steady
    with worker(binary, directory) as (pid, port, startup):
        result = {'listenNs': startup, 'ready': metrics(pid)}
        lanes = []
        try:
            async with asyncio.timeout(TIMEOUT):
                for _ in range(WIDTH):
                    lanes.append(await asyncio.open_connection('127.0.0.1', port))
            offset = 0
            for key, width, n in batches:
                requests = [request(i) for i in range(offset, offset+n)]
                result[key] = await phase(pid, lanes[:width], requests)
                if any(isinstance(v, str) for v in result[key]['values']):
                    break
                offset += n
        finally:
            for _, writer in lanes:
                writer.close()
        return result


async def run(args):
    binary = os.environ.get('WORKERD', 'workerd')
    versions = subprocess.check_output([binary, '--version'], text=True).splitlines()
    info = dict(os=platform.freedesktop_os_release()['PRETTY_NAME'], arch=platform.machine(),
                python=platform.python_version(), node=subprocess.check_output(
                    ['node', '--version'], text=True).strip(), workerd=versions,
                affinity=len(os.sched_getaffinity(0)), provider='local workerd', plan=None,
                limits='No configured Worker CPU or memory quota. Machine quotas unknown.')
    bundles = {}
    report = dict(schema=1, environment=info, rounds=args.rounds, count=args.count,
                  bundles=bundles, trials=[])
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for target in TARGETS:
            (root / target).mkdir()
            bundles[target] = prepare(args.bundle, target, root / target)
        if len({(b['date'], tuple(b['flags'])) for b in bundles.values()}) != 1:
            raise ValueError('Flags differ')
        if (root / 'mono/mono.wasm').read_bytes() != (root / 'aspnet/mono.wasm').read_bytes():
            raise ValueError('Native runtime mismatch')
        with args.output.open('x') as out:
            for i in range(args.rounds):
                shift = i % len(TARGETS)
                for target in TARGETS[shift:] + TARGETS[:shift]:
                    try:
                        row = await trial(binary, root / target, i, args.count)
                    except Exception as exc:
                        report['failure'] = dict(target=target, round=i, kind=type(exc).__name__)
                        save(report, out)
                        raise
                    report['trials'].append(dict(target=target, round=i, **row))
                    if any(isinstance(v, str) for p in row.values()
                           if isinstance(p, dict) for v in p.get('values', [])):
                        save(report, out)
                        raise SystemExit(f'Failed response in {target}, partial data saved')
            save(report, out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--rounds', type=int, default=18)
    parser.add_argument('--count', type=int, default=128)
    args = parser.parse_args()
    if args.rounds < 1 or args.count < WIDTH or args.count % WIDTH:
        parser.error('Use positive rounds and a positive multiple of 8 for count.')
    asyncio.run(run(args))
