import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';

// benchmark-audit injects the disposable loopback URL and expected non-empty pages.
const workload = JSON.parse(__ENV.AUDIT_BENCH_CONFIG);
const latency = { filtered: new Trend('filtered_ms', true), latest: new Trend('latest_ms', true) };
export const options = {
  vus: 4, iterations: 240,
  summaryTrendStats: ['med', 'p(95)', 'count'],
  thresholds: { checks: ['rate==1'], http_req_failed: ['rate==0'] },
};

function readPage(name, cookie, measured) {
  const target = workload.cases[name];
  const response = http.get(workload.url + '/api/audit?' + target.search, {
    headers: { Cookie: cookie }, tags: { name },
  });
  const page = response.status === 200 ? response.json() : null;
  const correct = check(response, {
    'authorized response has all expected IDs, in order, and matching cursor': () =>
      page && Array.isArray(page.items) && page.items.length > 0 &&
      page.items.map(item => item.id).join(',') === target.ids.join(',') &&
      page.nextCursor === target.nextCursor,
  });
  if (!correct) throw new Error('Unexpected audit page: ' + name);
  if (measured) latency[name].add(response.timings.duration);
}

export function setup() {
  const login = http.post(workload.url + '/api/auth/login',
    JSON.stringify({ username: 'auditor', password: 'OpsDesk-demo1!' }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'demo-login' } });
  if (login.status !== 200) throw new Error('Demo auditor login failed');
  const cookie = 'opsdesk_session=' + login.cookies.opsdesk_session[0].value;
  for (let i = 0; i < 12; i++) {
    readPage('filtered', cookie, false);
    readPage('latest', cookie, false);
  }
  return cookie;
}

export default function (cookie) {
  const order = __ITER % 2 ? ['latest', 'filtered'] : ['filtered', 'latest'];
  for (const name of order) readPage(name, cookie, true);
}

export function handleSummary(data) {
  const values = name => data.metrics[name].values;
  const result = { filtered: values('filtered_ms'), latest: values('latest_ms'),
    checks: values('checks'), failures: values('http_req_failed') };
  return { stdout: 'AUDIT_RESULT=' + JSON.stringify(result) + '\n' };
}
