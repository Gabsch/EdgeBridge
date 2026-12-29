"""Loopback-only comparison of four paths on one instrumented application."""
import argparse
import asyncio
import http.client
import json
import os
import platform
from pathlib import Path
import subprocess as sp
import sys
import tempfile

kit = Path(__file__).resolve().parent
sys.path.insert(0, str(kit.parents[1] / 'benchmarks'))
import run

modes = ['fallback', 'native', 'binary', 'lazy']
cases = ['small', 'download', 'echo', 'deny', 'overlap']


def prepare(bundle, scratch, mode, node):
    info = run.prepare(bundle, 'transport', scratch)
    config = scratch / 'bench.capnp'
    source = config.read_text()
    if node:
        flags = info['flags'] + ['nodejs_compat']
        source = source.replace(json.dumps(info['flags']), json.dumps(flags))
    if source.count('modules=[') != 1 or source.count('worker=(') != 1:
        raise ValueError('Review the workerd service wrapper')
    # A local service for the concurrency control. No external origin.
    echo = "export default {async fetch(r){await scheduler.wait(10);return new Response(new URL(r.url).pathname.slice(4))}}"
    service = '(name="echo",worker=(compatibilityDate="2026-01-01",modules=[(name="echo.mjs",esModule=' + json.dumps(echo) + ')])),'
    source = source.replace('worker=(', 'worker=(bindings=[(name="ORIGIN",service="echo")],')
    if mode == 'fallback':
        codec = scratch / 'http.mjs'
        text = codec.read_text()
        for method in ('bytes.toBase64', 'Uint8Array.fromBase64'):
            guard = f"typeof {method} === 'function'"
            if text.count(guard) != 1:
                raise ValueError('Review the fallback comparison')
            text = text.replace(guard, 'false')
        codec.write_text(text)
    (scratch / 'choice.mjs').write_text(f"""
import {{createWorker}} from './index.js';
if (!Uint8Array.prototype.toBase64 || !Uint8Array.fromBase64) throw Error('Expected native Base64');
export default createWorker({{transport:'{mode}'}});
""")
    source = source.replace('modules=[', 'modules=[(name="choice.mjs",esModule=embed "choice.mjs"),')
    config.write_text(source.replace('services=[', 'services=[' + service))
    return dict(info, effectiveFlags=flags if node else info['flags'])


def sample(port):
    client = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        client.request('GET', '/_metrics')
        response = client.getresponse()
        values = json.loads(response.read())
        owners, slots, live, abandoned, peak, allocated, gc0, gc1, gc2 = values.pop('managed')
        if response.status != 200 or any((owners, slots, live, abandoned)) or peak > 16 * 1024**2:
            raise RuntimeError('Transfer did not drain within budget')
        return dict(**values, allocated=allocated, gc0=gc0, gc1=gc1, gc2=gc2)
    finally:
        client.close()


def payload(case, index):
    size = 30 if case == 'small' else 245760 if case == 'download' else 61440
    if case in ('small', 'download'):
        header = f'GET /get/{size} HTTP/1.1'
        body, expected = b'', bytes(range(256)) * (size // 256) + bytes(range(size % 256))
    else:
        path = 'bytes' if case == 'echo' else case
        header = f'POST /{path} HTTP/1.1\r\nContent-Type: application/octet-stream\r\nContent-Length: {size}'
        body = bytes((index + j) % 256 for j in range(256)) * (size // 256)
        expected = b'' if case == 'deny' else body
    return (header + '\r\nHost: sample.invalid\r\nAccept-Encoding: identity\r\n\r\n').encode() + body, expected


async def receive(reader, start, expected):
    async with asyncio.timeout(15):
        status, *lines = (await reader.readuntil(b'\r\n\r\n')).split(b'\r\n')
        headers = dict(line.lower().split(b': ', 1) for line in lines if line)
        if int(status.split()[1]) != (200 if expected else 401):
            raise RuntimeError(status)
        if expected and (headers.get(b'x-probe') != b'exact' or
                         headers.get(b'content-type') != b'application/octet-stream'):
            raise RuntimeError('Missing response header')
        if headers.get(b'content-length') != str(len(expected)).encode():
            raise RuntimeError('Wrong response framing')
        data = await reader.readexactly(len(expected))
        elapsed = run.now() - start
        if data != expected:
            raise RuntimeError('Wrong bytes')
        return elapsed


async def measure(pid, port, lanes, case, count, cold=False):
    width = 4 if case == 'overlap' else 1
    items = [payload(case, i) for i in range(count)]
    before = {} if cold else sample(port)
    cpu = run.metrics(pid)['cpuNs']
    begin = run.now()
    values = []
    for offset in range(0, count, width):
        reads = []
        for (reader, writer), (wire, expected) in zip(lanes, items[offset:offset+width]):
            start = run.now()
            writer.write(wire)
            reads.append(receive(reader, start, expected))
        values.extend(await asyncio.gather(*reads))
    elapsed = run.now() - begin
    end = run.metrics(pid)
    after = sample(port)
    counts = {k: v - before.get(k, 0) for k, v in after.items()}
    if counts['started'] != count or len(values) != count:
        raise RuntimeError('Unexpected dispatch count')
    return dict(case='first' if cold else case, width=width, n=count, ns=values,
                cpu=end['cpuNs'] - cpu, wall=elapsed, peakKiB=end['peakKiB'], **counts)


async def compare(args):
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as temp:
        base = Path(temp)
        for mode in modes:
            (base / mode).mkdir()
            info = prepare(args.bundle, base / mode, mode, args.node)
        if args.verify:
            sp.run(['node', str(kit / 'controls.mjs'), str(base / 'binary' / 'http.mjs')],
                   timeout=15, check=True)
        result = dict(input=info, nodeCompatibility=args.node, trials=[],
                      platform=[platform.system(), platform.machine()], rounds=args.rounds, count=args.count,
                      workerd=sp.check_output([binary, '--version'], text=True).splitlines())
        for i in range(args.rounds):
            order = modes[i % 4:] + modes[:i % 4]
            for mode in order:
                with run.worker(binary, base / mode) as (pid, port, _):
                    if args.verify:
                        sp.run(['node', str(kit / 'verify.mjs'), str(port), mode], timeout=100, check=True)
                        sample(port)
                        continue
                    lanes = [await asyncio.open_connection('127.0.0.1', port) for _ in range(4)]
                    try:
                        rows = [await measure(pid, port, lanes, 'small', 1, True)]
                        for case in cases:
                            await measure(pid, port, lanes, case, 4)
                        for case in cases[i % 5:] + cases[:i % 5]:
                            rows.append(await measure(pid, port, lanes, case, args.count))
                        result['trials'].extend(dict(round=i, mode=mode, **row) for row in rows)
                    finally:
                        for _, writer in lanes:
                            writer.close()
        if not args.verify:
            summarize(result)
            with args.out.open('x') as out:
                run.save(result, out)


def summarize(data):
    total = data['rounds']
    expected = {(i, mode, case) for i in range(total) for mode in modes for case in ['first', *cases]}
    if total < 1 or len(data['trials']) != len(expected):
        raise ValueError('Missing or extra trials')
    for row in data['trials']:
        key = (row['round'], row['mode'], row['case'])
        n = 1 if row['case'] == 'first' else data['count']
        if (key not in expected or n != row['n'] or n != len(row['ns']) or n != row['started'] or
                row['width'] != (4 if row['case'] == 'overlap' else 1) or row['ticks'] < n or
                min(row[k] for k in ('cpu', 'wall', 'allocated', 'peakKiB')) <= 0 or
                min(row[k] for k in ('gc0', 'gc1', 'gc2')) < 0):
            raise ValueError('Invalid trial')
        expected.remove(key)
    print('case mode n p50/p95/p99(ms) CPUms req/s allocatedB pulls unread ticks takes GC0/1/2')
    for case in ['first', *cases]:
        for mode in modes:
            group = [r for r in data['trials'] if r['case'] == case and r['mode'] == mode]
            times = sorted(v / 1e6 for r in group for v in r['ns'])
            n = len(times)
            def mean(key):
                return sum(r[key] for r in group) / n
            if (not n or n != sum(r['n'] for r in group) or times[0] <= 0 or
                mean('takes') != int(mode in ('binary', 'lazy')) or
                mean('pulled') != (61440 if case in ('echo', 'overlap') or
                                    (case == 'deny' and mode != 'lazy') else 0) or
                mean('pulls') != int(mode == 'lazy' and case in ('echo', 'overlap')) or
                mean('unread') != int(mode == 'lazy' and case == 'deny')):
                raise ValueError('Incomplete data or wrong path')
            print(case, mode, n, *(round(times[(n*q-1)//100], 3) if q == 50 or n >= 100 else '-'
                                   for q in (50, 95, 99)),
                  round(mean('cpu')/1e6, 3), round(1e9/mean('wall')), round(mean('allocated')),
                  *(round(mean(k), 2) for k in ('pulls', 'unread', 'ticks', 'takes')),
                  *(sum(row[k] for row in group) for k in ('gc0', 'gc1', 'gc2')))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('out', nargs='?', type=Path)
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--node', action='store_true')
    parser.add_argument('--rounds', type=int, default=4)
    parser.add_argument('--count', type=int, default=32)
    args = parser.parse_args()
    if args.rounds < 1 or args.count < 4 or args.count % 4:
        parser.error('Use positive rounds and a positive multiple of four requests.')
    if args.verify:
        args.rounds = 1
    if args.out or args.verify:
        asyncio.run(compare(args))
    else:
        summarize(json.loads(args.bundle.read_text()))
