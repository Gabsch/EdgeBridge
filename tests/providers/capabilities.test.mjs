import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assess, controls, parseProfile } from '../../src/EdgeBridge.Sdk/capabilities.mjs';

const profile = () => parseProfile(readFileSync(new URL('./mixed.json', import.meta.url), 'utf8'));
const first = (p, options) => assess(p, options).results[0];
function select(feature, policy = 'probe-v1') {
  const p = profile();
  Object.assign(p.routes[0].requests[0], {feature,policy});
  Object.assign(p.evidence[0], {feature,policy,passed:[...controls[feature]]});
  return p;
}

test('mixed ingress never borrows a public guarantee, even for the same method, path and policy', () => {
  const p = profile();
  const report = assess(p);
  assert.deepEqual(report.results.map(r=>r.status), ['verified','unknown','needs-configuration','unsupported']);
  assert.equal(report.blocked, false);
  assert.ok(!JSON.stringify(report).includes('/catalog'));
  p.routes[1].requests[0].mode = 'require';
  assert.equal(assess(p).blocked, true);
});

test('missing or stale observations cannot qualify an ingress', () => {
  const p = profile();
  p.evidence.length = 0;
  assert.equal(first(p).status, 'unknown');
  for (const [field, value] of Object.entries({
    deployment:'staging',revision:'r2',runtime:'older',ingress:'private-site',method:'POST',
    path:'/private',policy:'catalog-v1'
  })) {
    const changed = profile();
    changed.evidence[0][field] = value;
    assert.equal(first(changed).status, 'unknown', field);
    assert.equal(assess(changed).blocked, true);
  }
});

test('the entire behavior contract is required, including spoof rejection, isolation and atomicity', () => {
  for (const feature of Object.keys(controls)) {
    const p = select(feature);
    const opts = {httpClient:true};
    assert.equal(first(p,opts).status, 'verified');
    for (const control of controls[feature]) {
      p.evidence[0].passed = controls[feature].filter(key=>key !== control);
      assert.equal(first(p,opts).status, 'unknown');
      assert.ok(first(p,opts).reason.includes(control));
      assert.equal(assess(p,opts).blocked,true);
    }
    p.evidence[0].result = 'unsupported';
    assert.equal(first(p,opts).status,'unsupported');
  }
});

test('a configuration claim cannot overrule the known default AES limitation or disabled HTTP support', () => {
  assert.equal(first(select('dataProtection','aspnet-default')).status,'unsupported');
  const bound = select('httpOrigin');
  assert.equal(first(bound).status,'needs-configuration');
  assert.equal(first(bound,{httpClient:true}).status,'verified');
  bound.routes[0].requests[0].configured = false;
  assert.equal(first(bound,{httpClient:true}).status,'needs-configuration');
});

test('conflicts, unrecognized fields, bad types and ambiguous paths fail closed without reflecting values', () => {
  for (const change of [
    p => p.routes.push(p.routes[0]),
    p => p.routes[0].requests.push({...p.routes[0].requests[0],mode:'inspect'}),
    p => p.evidence.push({...p.evidence[0],result:'unsupported'}),
    p => p.evidence[0].passed.push('vary'),
    p => p.evidence[0].passed.push('sensitive-example'),
    p => p.routes[0].requests[0].feature = 'constructor',
    p => p.routes[0].requests[0].configured = 'false',
    p => p.routes[0].requests[0].mode = 'sensitive-example',
    p => p.routes[0].path = '/public/../private',
    p => p.routes[0].path = '/catalog?token=sensitive-example',
    p => p.routes[0].path = '/public/*',
    p => p.routes[0].disableMiddleware = true,
    p => p.deployment = 'sensitive-example\n',
    p => p.schema = 2,
    p => p.routes = []
  ]) {
    const p = profile();
    change(p);
    assert.throws(() => assess(p), err => !err.message.includes('sensitive-example'));
  }
});

test('duplicate JSON fields cannot overwrite an existing requirement', () => {
  const valid = {a:'a:b',nested:[{a:'"key":'}, {a:'c:d'}]};
  assert.deepEqual(parseProfile(JSON.stringify(valid)),valid);
  assert.throws(() => parseProfile(String.raw`{"mode":"require","m\u006fde":"inspect"}`),/Duplicate/);
});
