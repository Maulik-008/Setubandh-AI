// The inbox list under load (M1-34; plan 01 M1-34 acceptance): 300 agents, each listing their
// inbox every 1 to 3 seconds as the web app does (the list, and the view counts every third
// time), for 10 minutes; list p95 under 300 ms. Tokens and workspaces come from seed-agents.mjs.
//
//   docker run --rm --network host -v "$PWD/load:/load:ro" -e TARGET=http://127.0.0.1:3200 \
//     grafana/k6:1.8.0 run /load/k6/inbox.js
//
// Optional: VUS (default 300), DURATION (hold time, default 10m).
import { SharedArray } from 'k6/data';
import http from 'k6/http';
import { check, sleep } from 'k6';

const TARGET = __ENV.TARGET || 'http://127.0.0.1:3200';
const VUS = Number(__ENV.VUS || 300);
const agents = new SharedArray('agents', () => JSON.parse(open('/load/out/agents.json')).agents);
const VIEWS = ['?view=all', '?view=mine', '?view=unassigned', '?view=resolved'];

export const options = {
  scenarios: {
    agents: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: VUS },
        { duration: __ENV.DURATION || '10m', target: VUS },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    'http_req_duration{name:list}': ['p(95)<300'],
    'http_req_duration{name:counts}': ['p(95)<300'],
    http_req_failed: ['rate<0.001'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const agent = agents[(__VU - 1) % agents.length];
  const params = (name) => ({
    headers: { authorization: `Bearer ${agent.token}`, 'x-workspace-id': agent.workspaceId },
    tags: { name },
  });
  const view = VIEWS[__ITER % VIEWS.length];
  const list = http.get(`${TARGET}/v1/conversations${view}`, params('list'));
  check(list, { 'list 200 with rows': (r) => r.status === 200 && Array.isArray(r.json('data')) });
  if (__ITER % 3 === 0) {
    const counts = http.get(`${TARGET}/v1/conversations/counts`, params('counts'));
    check(counts, { 'counts 200': (r) => r.status === 200 });
  }
  sleep(1 + Math.random() * 2);
}
