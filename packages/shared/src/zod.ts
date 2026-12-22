import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

// One Zod instance for API, worker and UI, extended once with `.openapi()` metadata so the same
// schemas validate input and generate the API docs. Always import `z` from '@setubandh/shared'.
extendZodWithOpenApi(z);

// In a browser, never compile fast parsers (M1-33). Zod probes `new Function()` while it builds each
// object schema, and the apps' Content-Security-Policy has no 'unsafe-eval', so the probe is a
// reported violation. This has to run before any schema exists, so it lives here and not in an app
// entry. The interpreted parsers are fast enough for form-sized input; API and worker keep the JIT.
if ('document' in globalThis) z.config({ jitless: true });

export { z };
