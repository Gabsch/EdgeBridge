"""Validate and summarize the #23 local observations, with no latency gate."""
import json
from pathlib import Path
from statistics import median

import report

results = Path(__file__).parent / 'results'


def orders(data):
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
    hello = json.loads((results / 'guarded-hello.json').read_text())
    report.timers(hello, hello['stock'], True)
    for name in ('orders-scheduling.json', 'orders-repeat.json'):
        orders(json.loads((results / name).read_text()))
