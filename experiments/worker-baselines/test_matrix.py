"""Offline negative controls for response parity and the recorded trials."""
import json
import unittest
from pathlib import Path
from unittest.mock import Mock

from matrix import TYPE, case, receive
from report import validate


class Controls(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name('local.json').read_text())
        validate(self.data)

    def test_incomplete_trial(self):
        self.data['trials'][-1]['serial']['values'].pop()
        with self.assertRaisesRegex(ValueError, 'Invalid phase'):
            validate(self.data)

    def test_missing_target(self):
        self.data['trials'].pop()
        with self.assertRaisesRegex(ValueError, 'Incomplete run'):
            validate(self.data)

    def test_wrong_scheduler(self):
        bundles = self.data['bundles']['hello']
        bundles['guarded'] = bundles['aspnet']
        with self.assertRaisesRegex(ValueError, 'Missing scheduler'):
            validate(self.data)

    def test_relinked_bundle_cannot_replace_aot(self):
        data = json.loads(Path(__file__).with_name('native.json').read_text())
        validate(data)
        bundles = data['bundles']['hello']
        bundles['aot'] = bundles['relink']
        with self.assertRaisesRegex(ValueError, 'Unreviewed native bundle'):
            validate(data)

    def test_scope_leak(self):
        trial = next(row for row in self.data['trials'] if row['workload'] == 'quote')
        trial['disposed'] -= 1
        with self.assertRaisesRegex(ValueError, 'Wrong scope count'):
            validate(self.data)

    def test_wrong_result_and_cross_request_header(self):
        spec = case('quote', 1)
        lane = Mock()
        response = lane.getresponse.return_value
        response.read.return_value = case('quote', 2)[-1]
        response.status, response.will_close = 200, False
        headers = {'content-type': TYPE, 'x-trace': 'abc000002'}
        response.getheader.side_effect = headers.get
        with self.assertRaisesRegex(ValueError, 'Response mismatch'):
            receive(lane, spec)
        response.read.return_value = spec[-1]
        with self.assertRaisesRegex(ValueError, 'Trace mismatch'):
            receive(lane, spec)
        headers['x-trace'] = 'abc000001'
        receive(lane, spec)


if __name__ == '__main__':
    unittest.main()
