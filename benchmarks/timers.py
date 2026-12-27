"""Diagnostic only. Compare disposable copies of the packaged hello handler."""
import argparse
import asyncio
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from run import prepare, save, trial


def edit(code, anchor, replacement):
    if code.count(anchor) != 1:
        raise ValueError('Dispatcher changed. Review the diagnostic before running it.')
    return code.replace(anchor, replacement)


def check_cancellation(worker, name):
    # Run the existing owner tests against the diagnostic modules, never edit src.
    test = Path('tests/dispatch/dispatch.test.mjs')
    (worker / test.parent).mkdir(parents=True)
    shutil.copy(Path(__file__).resolve().parents[1] / test, worker / test)
    directory = worker / 'src/EdgeBridge.Runtime.Mono'
    directory.mkdir(parents=True)
    for module in ('dispatch.mjs', 'startup.mjs'):
        shutil.copy(worker / module, directory)
    run = subprocess.run(['node', '--test', '--test-reporter=tap', str(test)], cwd=worker,
                         capture_output=True, text=True, timeout=30)
    failures = [line for line in run.stdout.splitlines() if line.startswith('not ok ')]
    if name == 'immediate':
        if (run.returncode != 1 or len(failures) != 1 or
                'cancel before the owner turn' not in failures[0] or
                'expected: 0' not in run.stdout or 'actual: 1' not in run.stdout):
            raise RuntimeError('Expected exactly one premature upstream call')
        print('Negative control reproduced: immediate sent one call before cancellation')
    elif run.returncode or failures:
        raise RuntimeError(f'Dispatch tests failed for {name}')


def configure(root, bundle, variants):
    for name in variants:
        worker = root / name
        worker.mkdir()
        info = prepare(bundle, 'aspnet', worker)
        if name == 'stock':
            check_cancellation(worker, name)
            continue
        path = worker / 'dispatch.mjs'
        # Give the already registered response.then handler a turn after pump.
        code = edit(path.read_text(), '} finally { pumping = null; }',
                    '} finally { pumping = null; }\n          await Promise.resolve();')
        if name in ('immediate', 'guarded'):
            # Allow ONE immediate first iteration. Keep the timer on any retry.
            code = edit(code, 'while (!settled || box.job) {\n        await wait();',
                        '''let first = true;
      while (!settled || box.job) {
        if (!first) await wait();
        first = false;''')
            if name == 'guarded':
                code = edit(code, 'if (!first) await wait();', 'if (!first || box.job) await wait();')
        path.write_text(code)
        check_cancellation(worker, name)
    return info['digest']


async def main(bundle, output, guarded):
    binary = os.environ.get('WORKERD', 'workerd')
    variants = ['stock', 'checkpoint', 'guarded' if guarded else 'immediate']
    with tempfile.TemporaryDirectory() as temp, output.open('x') as out:
        root = Path(temp)
        result = dict(schema=1, stock=configure(root, bundle, variants), trials=[])
        try:
            for i in range(6):
                shift = i % 3
                for name in variants[shift:] + variants[:shift]:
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
    parser.add_argument('--guarded', action='store_true', help='Preserve the wait for queued I/O')
    args = parser.parse_args()
    asyncio.run(main(args.bundle, args.output, args.guarded))
