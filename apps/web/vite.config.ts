import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';
import { cspFor } from '../../infra/docker/csp/read.mjs';

// Workspace packages are read from source (`@setubandh/source`), as in the API and tests.
/** The storage host the e2e mocks stand for (nothing is served there). */
const E2E_MEDIA_ORIGIN = 'https://media.e2e.test';

const resolve = { conditions: ['@setubandh/source', ...defaultClientConditions] };

export default defineConfig(({ mode }) => {
  // In development the API runs on API_URL; proxy /v1, /health and the realtime socket so the
  // refresh cookie is first-party and no CORS is involved. Production builds call VITE_API_URL directly.
  const env = loadEnv(mode, '../..', '');
  const api = env.API_URL || 'http://localhost:3000';
  return {
    plugins: [react(), tailwindcss()],
    resolve,
    server: {
      proxy: { '/v1': api, '/health': api, '/socket.io': { target: api, ws: true } },
      headers: { 'Referrer-Policy': 'no-referrer' },
    },
    // The e2e run serves the production build under the shipped Content-Security-Policy (M1-33).
    preview: {
      headers: {
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': cspFor('web', E2E_MEDIA_ORIGIN),
      },
    },
  };
});
