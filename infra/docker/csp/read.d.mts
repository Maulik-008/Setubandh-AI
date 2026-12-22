export function cspFor(app: 'web' | 'admin', mediaOrigin?: string, sentryOrigin?: string): string;
export function cspDirectives(policy: string): Record<string, string[]>;
