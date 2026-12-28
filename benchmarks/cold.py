"""One validated HTTP cold request per fresh workerd. Only load.mjs differs."""
import argparse
import asyncio
import hashlib
import json
import os
import platform
import subprocess
import tempfile
from pathlib import Path
from statistics import median

import run

NAMES = ['stock', 'native']


async def trial(binary, directory, index):
    with run.worker(binary, directory) as (pid, port, listen):
        ready = run.metrics(pid)
        reader, writer = await asyncio.wait_for(asyncio.open_connection('127.0.0.1', port), run.TIMEOUT)
        try:
            first = await run.phase(pid, [(reader, writer)], [run.request(index)])
        finally:
            writer.close()
            await writer.wait_closed()
        if type(first['values'][0]) is not int:
            raise RuntimeError(first)
        return dict(listenNs=listen, ready=ready, first=first)


def summarize(result):
    rows = result['trials']
    count = result.get('pairs', 18)
    if (result['schema'] != 1 or count < 1 or len(rows) != count * 2 or
            result['stockLoaderSha256'] == result['nativeLoaderSha256']):
        raise ValueError('Incomplete comparison or identical loaders')
    for index in range(count):
        pair = rows[index * 2:index * 2 + 2]
        if [row['target'] for row in pair] != (NAMES[::-1] if index % 2 else NAMES):
            raise ValueError('Unexpected trial order')
        for row in pair:
            first = row['first']
            if (row['round'] != index or row['listenNs'] <= 0 or first['width'] != 1 or
                    len(first['values']) != 1 or type(first['values'][0]) is not int or
                    first['values'][0] <= 0 or first['cpuNs'] < 0 or first['peakKiB'] <= 0):
                raise ValueError('Missing or unsuccessful cold request')
    for label, measure in [
        ('listen ms', lambda r: r['listenNs'] / 1e6),
        ('first ms', lambda r: r['first']['values'][0] / 1e6),
        ('first CPU ms', lambda r: r['first']['cpuNs'] / 1e6),
        ('peak process MiB', lambda r: r['first']['peakKiB'] / 1024)
    ]:
        a, b = [[measure(r) for r in rows if r['target'] == name] for name in NAMES]
        print(label, 'stock', round(median(a), 3), 'native', round(median(b), 3),
              'median paired delta', round(median(y - x for x, y in zip(a, b)), 3),
              'native lower in', sum(y < x for x, y in zip(a, b)), 'of', len(a))


async def compare(args):
    binary = os.environ.get('WORKERD', 'workerd')
    rows = []
    result = dict(schema=1, workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                  arch=platform.machine(), affinity=sorted(os.sched_getaffinity(0)), pairs=args.pairs, trials=rows)
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for target in NAMES:
            directory = root / target
            directory.mkdir()
            result['originalBundle'] = run.prepare(args.bundle, 'aspnet', directory)
            path = directory / 'load.mjs'
            if target == 'native':
                path.write_bytes(args.loader.read_bytes())
            result[target + 'LoaderSha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
        if result['stockLoaderSha256'] == result['nativeLoaderSha256']:
            raise ValueError('Loaders are identical')
        with args.output.open('x') as out:
            for index in range(args.pairs):
                for name in (NAMES[::-1] if index % 2 else NAMES):
                    rows.append(dict(target=name, round=index, **await trial(binary, root / name, index)))
            run.save(result, out)
    summarize(result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path, help='Stock bundle root or saved comparison JSON')
    parser.add_argument('loader', type=Path, nargs='?', help='Path to replacement load.mjs')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--pairs', type=int, default=18)
    args = parser.parse_args()
    if args.loader is None:
        summarize(json.loads(args.bundle.read_text()))
    elif args.output is None or args.pairs < 1:
        parser.error('Provide an output path and a positive pair count')
    else:
        asyncio.run(compare(args))
