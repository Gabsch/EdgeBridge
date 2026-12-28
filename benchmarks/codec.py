"""Paired HTTP conversion comparison on a published SDK test consumer."""
import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile

import run


def payload(n, count):
    if n == 30:
        return [run.request(i) for i in range(count)]
    size = abs(n)
    expected = b'{"message":"' + b'a' * (size - 14) + b'"}'
    if n > 0:
        request = f'GET /large/{size-14} HTTP/1.1\r\nHost: sample.invalid\r\n\r\n'.encode()
    else:
        request = (f'POST /echo HTTP/1.1\r\nHost: sample.invalid\r\nContent-Type: application/json\r\n'
                   f'Content-Length: {size}\r\n\r\n').encode() + expected
    return [(request, expected)] * count


def variant(directory, name):
    path = directory / 'http.mjs'
    code = path.read_text()
    for method in ('bytes.toBase64', 'Uint8Array.fromBase64'):
        expression = f"typeof {method} === 'function'"
        if code.count(expression) != 1:
            raise ValueError(f'Review codec comparison for {method}')
        # Disable the native path in the disposable module only.
        if name == 'fallback':
            code = code.replace(expression, 'false')
    if name == 'native':
        code += """\nif (!Uint8Array.prototype.toBase64 || !Uint8Array.fromBase64)
  throw Error('Missing native conversion');\n"""
    path.write_text(code)


PROFILES = {30:64, 61440:32, -61440:24, 245760:48}
MODES = ['fallback', 'native']


async def compare(bundle, out, overlay):
    binary = os.environ.get('WORKERD', 'workerd')
    profiles, modes = PROFILES, MODES
    rows = []
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name in modes:
            directory = root / name
            directory.mkdir()
            info = run.prepare(bundle, 'transport', directory)
            variant(directory, name)
            dispatcher = directory / 'dispatch.mjs'
            if overlay:
                dispatcher.write_bytes(overlay.read_bytes())
        result = dict(schema=1, input=info, workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                      dispatch=hashlib.sha256(dispatcher.read_bytes()).hexdigest(), overlay=bool(overlay),
                      affinity=sorted(os.sched_getaffinity(0)), trials=rows)
        for index in range(8):
            order = list(profiles)
            offset = index % len(order)
            for name in modes if index in (0, 3, 5, 6) else reversed(modes):
                with run.worker(binary, root / name) as (pid, port, _):
                    lane = await asyncio.open_connection('127.0.0.1', port)
                    try:
                        for warmup in (True, False):
                            for n in order[offset:] + order[:offset]:
                                count = (12 if n == 30 else 3) if warmup else profiles[n]
                                row = await run.phase(pid, [lane], payload(n, count))
                                if len(row['values']) != count or any(type(x) is not int for x in row['values']):
                                    raise ValueError(f'Bad response on {name} {n}: {row["values"]}')
                                if not warmup:
                                    rows.append(dict(round=index, target=name, n=n, **row))
                    finally:
                        lane[1].close()
                        await lane[1].wait_closed()
        run.save(result, out)
    summarize(result)


def summarize(result):
    rows = result['trials']
    profiles, modes = PROFILES, MODES
    if result['schema'] != 1 or len(rows) != 8 * len(profiles) * len(modes):
        raise ValueError('Incomplete codec comparison')
    for n in profiles:
        for name in modes:
            group = [r for r in rows if r['n'] == n and r['target'] == name]
            if [r['round'] for r in group] != list(range(8)) or any(
                len(r['values']) != profiles[n] or r['width'] != 1 or r['cpuNs'] < 0 or r['peakKiB'] <= 0 or
                any(type(x) is not int or x <= 0 for x in r['values']) for r in group
            ):
                raise ValueError(f'Bad measurements for {name} {n}')
            values = sorted(x / 1e6 for r in group for x in r['values'])
            cpu = sum(r['cpuNs'] for r in group) / len(values) / 1e6
            peak = statistics.median(r['peakKiB'] for r in group) / 1024
            print(name, n, len(values), 'p50/p95/p99 ms', *(round(values[(len(values)*q-1)//100], 3)
                  for q in (50,95,99)), 'CPU ms', round(cpu, 3), 'process peak MiB', round(peak, 2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path, help='Directory containing the transport/ Worker bundle')
    parser.add_argument('output', type=Path, nargs='?', help='Omit to summarize a saved JSON file')
    parser.add_argument('--dispatch', type=Path, help='Optional identical scheduler override for both sides')
    args = parser.parse_args()
    if args.output is None:
        summarize(json.loads(args.bundle.read_text()))
    else:
        with args.output.open('x') as out:
            asyncio.run(compare(args.bundle, out, args.dispatch))
