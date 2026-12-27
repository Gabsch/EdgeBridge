"""Diagnostic only. Compare disposable copies of the packaged hello handler."""
import argparse
import asyncio
import os
import tempfile
from pathlib import Path

from run import prepare, save, trial

VARIANTS = ['stock', 'checkpoint', 'immediate']


def edit(code, anchor, replacement):
    if code.count(anchor) != 1:
        raise ValueError('Dispatcher changed. Review the diagnostic before running it.')
    return code.replace(anchor, replacement)


def configure(root, bundle):
    for name in VARIANTS:
        worker = root / name
        worker.mkdir()
        info = prepare(bundle, 'aspnet', worker)
        if name == 'stock':
            continue
        path = worker / 'dispatch.mjs'
        # Give the already registered response.then handler a turn after pump.
        code = edit(path.read_text(), '} finally { pumping = null; }',
                    '} finally { pumping = null; }\n          await Promise.resolve();')
        if name == 'immediate':
            # Allow ONE immediate first iteration. Keep the timer on any retry.
            code = edit(code, 'while (!settled || box.job) {\n        await wait();',
                        '''let first = true;
      while (!settled || box.job) {
        if (!first) await wait();
        first = false;''')
        path.write_text(code)
    return info['digest']


async def main(bundle, output):
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as temp, output.open('x') as out:
        root = Path(temp)
        result = dict(schema=1, stock=configure(root, bundle), trials=[])
        try:
            for i in range(6):
                shift = i % 3
                for name in VARIANTS[shift:] + VARIANTS[:shift]:
                    row = await trial(binary, root / name, i, 64)
                    result['trials'].append(dict(target=name, round=i, **row))
                    if any(isinstance(v, str) for p in row.values()
                           if isinstance(p, dict) for v in p.get('values', [])):
                        raise SystemExit('Failed response, partial data saved')
        finally:
            save(result, out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    asyncio.run(main(args.bundle, args.output))
