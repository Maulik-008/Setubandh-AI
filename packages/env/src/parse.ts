import { envSchema, META_GRAPH_DEFAULT_URL, META_SDK_DEFAULT_URL, type Env } from './schema';

/** Thrown when the environment is incomplete or invalid. The message never contains values. */
export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
    this.name = 'EnvError';
  }
}

/** Validate a raw environment (e.g. `process.env`) and return the typed, frozen config. */
export function parseEnv(raw: Record<string, string | undefined>): Readonly<Env> {
  const result = envSchema.safeParse(raw);
  if (result.success) {
    const problems = productionProblems(result.data);
    if (problems.length > 0) throw new EnvError(problems);
    return Object.freeze(result.data);
  }
  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    return issue.message === 'missing'
      ? `Missing environment variable: ${name} (see .env.example)`
      : `Invalid environment variable: ${name} ${issue.message}`;
  });
  throw new EnvError(problems);
}

/**
 * Stand-ins for Meta (the local sandbox, tests) are refused in production, so a copied sandbox
 * value can never send customer data to a fake server.
 */
function productionProblems(env: Env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  if (env.META_GRAPH_BASE_URL !== META_GRAPH_DEFAULT_URL) {
    problems.push(
      `Invalid environment variable: META_GRAPH_BASE_URL must be ${META_GRAPH_DEFAULT_URL} in production`,
    );
  }
  if (env.META_SDK_URL !== META_SDK_DEFAULT_URL) {
    problems.push(
      `Invalid environment variable: META_SDK_URL must be ${META_SDK_DEFAULT_URL} in production`,
    );
  }
  return problems;
}
