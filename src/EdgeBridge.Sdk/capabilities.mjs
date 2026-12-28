// Publish-time diagnostics only. Declared evidence is an operator assertion.
// It never grants trust, changes middleware, or selects a runtime provider.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { version } from './validate.mjs';

export const controls = {
  hostFilter: ['allowed-authority', 'foreign-host-rejected', 'missing-host'],
  httpsRedirect: ['scheme', 'redirect-authority', 'method-preserved', 'no-loop'],
  forwarding: ['trusted-hop', 'strip-spoofed-values', 'original-scheme', 'original-host'],
  compression: ['negotiation', 'identity', 'q-zero', 'vary', 'single-decode'],
  outputCache: ['vary', 'authorization-isolation', 'invalidation', 'stale-on-error'],
  privateAssets: ['authorized', 'anonymous-denied', 'bypass-denied', 'cache-isolation'],
  rateLimit: ['identity', 'scope', 'atomicity', 'window', 'over-limit', 'failure-policy'],
  httpOrigin: ['binding', 'authority', 'ownership', 'overlap', 'cancellation', 'recovery'],
  dataProtection: ['purpose', 'application-isolation', 'protected-keys', 'rotation', 'restart', 'rejection']
};

class ProfileError extends Error {}
function check(ok, message) {
  if (!ok) throw new ProfileError(message);
}
function fields(item, names) {
  check(item && typeof item === 'object' && !Array.isArray(item) &&
    Object.keys(item).length === names.length && names.every(k => Object.hasOwn(item, k)),
    'Expected the exact schema 1 fields.');
}
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
function scope(item) {
  check(id(item.ingress) && ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(item.method) &&
    typeof item.path === 'string' && item.path.length <= 256 &&
    /^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)?$/.test(item.path),
    'Use a named ingress, uppercase method and literal route path.');
  return [item.ingress, item.method, item.path].join(' ');
}
function capability(item) {
  check(typeof item.feature === 'string' && Object.hasOwn(controls, item.feature) && id(item.policy),
    'Unknown feature or invalid policy identifier.');
  return item.feature + ' ' + item.policy;
}

function classify(request, evidence, httpClient) {
  const { feature, policy, configured } = request;
  // Do not allow declarations to overrule a known failure in the pinned build.
  if (feature === 'dataProtection' && policy === 'aspnet-default')
    return ['unsupported', 'Default AES provider unavailable on this Worker runtime.'];
  if (evidence?.result === 'unsupported')
    return ['unsupported', 'Host probe reported incompatible behavior.'];
  if (!configured || (feature === 'httpOrigin' && !httpClient))
    return ['needs-configuration', 'Confirm provider wiring and any launcher opt-in.'];
  if (!evidence) return ['unknown', 'Supply evidence for this exact route, revision and policy.'];
  const missing = controls[feature].filter(key => !evidence.passed.includes(key));
  if (missing.length) return ['unknown', 'Missing controls: ' + missing.join(', ') + '.'];
  return ['verified', 'All declared controls passed.'];
}

export function assess(profile, {httpClient = false} = {}) {
  fields(profile, ['schema', 'deployment', 'revision', 'routes', 'evidence']);
  const {schema, deployment, revision, routes, evidence} = profile;
  check(schema === 1 && id(deployment) && id(revision), 'Expected schema 1 and deployment and revision identifiers.');
  check(Array.isArray(routes) && routes.length > 0 && Array.isArray(evidence), 'Expected routes and evidence arrays.');
  const routeFields = ['ingress', 'method', 'path'];
  const observations = new Map();
  for (const [index, row] of evidence.entries()) {
    fields(row, [...routeFields, 'deployment', 'revision', 'runtime', 'run', 'feature', 'policy', 'result', 'passed']);
    check(id(row.deployment) && id(row.revision) && id(row.run) && typeof row.runtime === 'string' &&
      ['verified', 'unsupported'].includes(row.result), 'Invalid evidence scope or result.');
    const key = scope(row) + ' ' + capability(row);
    check(Array.isArray(row.passed) && new Set(row.passed).size === row.passed.length &&
      row.passed.every(name => controls[row.feature].includes(name)), 'Invalid or duplicate control.');
    if (row.deployment !== deployment || row.revision !== revision || row.runtime !== version) continue;
    check(!observations.has(key), 'Conflicting evidence for the same scope.');
    observations.set(key, {...row, index:index + 1});
  }
  const seen = new Set(), results = [];
  for (const [index, route] of routes.entries()) {
    fields(route, [...routeFields, 'requests']);
    const target = scope(route);
    check(!seen.has(target), 'Duplicate ingress, method and path.');
    seen.add(target);
    check(Array.isArray(route.requests) && route.requests.length > 0, 'Declare at least one capability per route.');
    const features = new Set();
    for (const request of route.requests) {
      fields(request, ['feature', 'policy', 'mode', 'configured']);
      const key = target + ' ' + capability(request);
      const {feature, mode, configured} = request;
      check(!features.has(feature), 'Conflicting requests for one route feature.');
      features.add(feature);
      check(['require', 'inspect'].includes(mode) && typeof configured === 'boolean', 'Invalid mode or configured flag.');
      const observation = observations.get(key);
      const [status, reason] = classify(request, observation, httpClient);
      // Keep arbitrary IDs, paths and user data out of diagnostics and the report.
      results.push({route:index + 1, evidence:observation?.index ?? null, feature, mode, status, reason});
    }
  }
  return {schema, runtime:version, results,
    blocked:results.some(r => r.mode === 'require' && r.status !== 'verified')};
}

// JSON.parse keeps the last value for duplicate keys. Count member separators
// outside string literals in valid JSON to reject overwritten policy fields.
export function parseProfile(text) {
  let members = 0;
  const profile = JSON.parse(text, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  const separators = text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
  check(members === separators, 'Duplicate JSON property.');
  return profile;
}

if (import.meta.main) {
  const report = join(process.argv[2], 'edgebridge.capabilities.report.json');
  try {
    rmSync(report, {force:true});
    const file = 'edgebridge.capabilities.json';
    const stat = statSync(file);
    check(stat.isFile() && stat.size <= 256 * 1024, 'Expected a profile file of at most 256 KiB.');
    const bytes = readFileSync(file);
    const input = parseProfile(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
    const assessment = assess(input, {httpClient:process.argv[3]?.toLowerCase() === 'true'});
    writeFileSync(report, JSON.stringify(assessment, null, 2) + '\n', {flag:'wx'});
    for (const row of assessment.results) {
      const prefix = row.status === 'verified' ? 'EdgeBridge' :
        row.mode === 'require' ? 'EdgeBridge : error EB009:' : 'EdgeBridge : warning EB008:';
      console.log(prefix, 'route', row.route, row.feature, row.status + '.', row.reason);
    }
    if (assessment.blocked) process.exitCode = 1;
  } catch (error) {
    // Parser and filesystem errors can include the original payload or path.
    const reason = error instanceof ProfileError ? error.message :
      'Check the launcher profile, JSON encoding and intermediate output.';
    console.error('EdgeBridge : error EB007:', reason);
    process.exitCode = 1;
  }
}
