// Meta webhook ingress under load (M1-34; plan 01 M1-34 acceptance): 100 signed deliveries a
// second for 10 minutes, p99 acknowledgement under 300 ms. Each delivery is a new WhatsApp text
// message to one of the seeded numbers, so the API stores and queues it and the worker files it.
//
//   docker run --rm --network host -v "$PWD/load:/load:ro" -e TARGET=http://127.0.0.1:3200 \
//     -e META_APP_SECRET=... grafana/k6:1.8.0 run /load/k6/webhooks.js
//
// Optional: RATE (per second, default 100), DURATION (default 10m).
import crypto from 'k6/crypto';
import { SharedArray } from 'k6/data';
import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://127.0.0.1:3200';
const SECRET = __ENV.META_APP_SECRET;
if (!SECRET) throw new Error('Set META_APP_SECRET to the target API secret');

const phones = new SharedArray(
  'phones',
  () => JSON.parse(open('/load/out/agents.json')).phoneNumberIds,
);

export const options = {
  scenarios: {
    ingress: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 100),
      timeUnit: '1s',
      duration: __ENV.DURATION || '10m',
      preAllocatedVUs: 50,
      maxVUs: 300,
    },
  },
  thresholds: {
    http_req_duration: ['p(99)<300'],
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const phone = phones[Math.floor(Math.random() * phones.length)];
  const id = `wamid.load.${__VU}.${__ITER}.${Date.now()}`;
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'load-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: phone },
              contacts: [{ profile: { name: 'Load Customer' }, wa_id: `91${8000000000 + __VU}` }],
              messages: [
                {
                  from: `91${8000000000 + __VU}`,
                  id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'Is this available in blue?' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = `sha256=${crypto.hmac('sha256', SECRET, body, 'hex')}`;
  const res = http.post(`${TARGET}/webhooks/meta`, body, {
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
  });
  check(res, { 'acknowledged with 200': (r) => r.status === 200 });
}
