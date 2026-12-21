export function cspFor(app: 'web' | 'admin', mediaOrigin?: string): string;
export function cspDirectives(policy: string): Record<string, string[]>;
