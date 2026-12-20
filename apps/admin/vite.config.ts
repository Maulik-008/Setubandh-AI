import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';

// Workspace packages are read from source (`@setubandh/source`), as in the web app.
const resolve = { conditions: ['@setubandh/source', ...defaultClientConditions] };

export default defineConfig(({ mode }) => {
  // In development the API runs on API_URL; proxy /admin so the admin refresh cookie
  // (SameSite=Strict, path /admin/auth) is first-party. Production builds call VITE_API_URL.
  const env = loadEnv(mode, '../..', '');
  const api = env.API_URL || 'http://localhost:3000';
  return {
    plugins: [react(), tailwindcss()],
    resolve,
    server: {
      proxy: { '/admin': api },
      headers: { 'Referrer-Policy': 'no-referrer' },
    },
    preview: { headers: { 'Referrer-Policy': 'no-referrer' } },
  };
});
