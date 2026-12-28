"""Validate and summarize the #23 local observations, with no latency gate."""
import json
from pathlib import Path
from statistics import median

import report

results = Path(__file__).parent / 'results'

# Pin the inputs measured for ADR 0007 independently of the records under
# test. A later checkout may legitimately build different modules.
GREETING_BUNDLE = 'ad84cf10a031656af8287f0bc58f8a1b0e459e48dea1077bfd40a81bbc6c0aaa'
ORDER_MODULES = {
    'dispatch.mjs': '8aa9ba9d3df05adc5d196d0751a03c7108a99b35dfb979f400f260a56d9966d8',
    'http.mjs': 'cea2550848b23ee51fea65c537eca1af66cd6c9a7a4f950785333c3c091f62d0',
    'mono.wasm': '27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18',
}


def greeting(data):
    report.timers(data, GREETING_BUNDLE, True)


def orders(data):
    report.check(data.get('sha256') == ORDER_MODULES, 'Different orders input modules')
    rows = data['trials']
    expected = {(i, node, guard) for i in range(1, 5) for node in (False, True) for guard in (False, True)}
    if len(rows) != len(expected) or {(r['round'],r['node'],r['guarded']) for r in rows} != expected:
        raise ValueError('Missing or duplicated process')
    for r in rows:
        if (r['lanes'] != 8 or r['count'] != 128 or r['peak'] < 2 or r['disposed'] != 134
                or r['canceled'] != 2 or r['pending'] != [0]*4 or r['cpuUsPerOrder'] <= 0):
            raise ValueError('Incomplete workload or outstanding work')
        for field in ('latencyMs','ticks','firstTurnMs','queueMs','laneRangeMs'):
            a = r[field]
            if len(a) != (2 if field == 'laneRangeMs' else 4) or min(a) < 0 or a != sorted(a):
                raise ValueError('Invalid distribution')
    print('CPU affinity', data['cpuAffinity'])
    for node in (False, True, None):
        for guard in (False, True):
            group = [r for r in rows if r['guarded'] == guard and (node is None or r['node'] == node)]
            print('node', node, 'guard', guard, 'orders', sum(r['count'] for r in group),
                  'median process CPU us/order', median(r['cpuUsPerOrder'] for r in group))
            for field in ('latencyMs','ticks','firstTurnMs','queueMs','laneRangeMs'):
                print(' ', field, [round(median(v), 4) for v in zip(*(r[field] for r in group))])


if __name__ == '__main__':
    greeting(json.loads((results / 'guarded-hello.json').read_text()))
    for name in ('orders-scheduling.json', 'orders-repeat.json'):
        orders(json.loads((results / name).read_text()))
