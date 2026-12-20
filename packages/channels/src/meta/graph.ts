import { graphErrorSchema, type z } from '@setubandh/shared';

/** Meta refused a call: its error JSON, parsed (requirements §10.5). Never contains our tokens. */
export class MetaApiError extends Error {
  readonly code: number;
  readonly subcode: number | undefined;
  readonly type: string | undefined;
  readonly fbtraceId: string | undefined;
  readonly httpStatus: number;
  /** Meta's text for end users, when it sends one. */
  readonly userMessage: string | undefined;
  readonly details: string | undefined;

  constructor(init: {
    message: string;
    code: number;
    httpStatus: number;
    subcode?: number;
    type?: string;
    fbtraceId?: string;
    userMessage?: string;
    details?: string;
  }) {
    super(init.message);
    this.name = 'MetaApiError';
    this.code = init.code;
    this.subcode = init.subcode;
    this.type = init.type;
    this.fbtraceId = init.fbtraceId;
    this.httpStatus = init.httpStatus;
    this.userMessage = init.userMessage;
    this.details = init.details;
  }
}

/** The Graph API did not answer in time (retryable). */
export class GraphTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`The Graph API did not answer within ${timeoutMs} ms`);
    this.name = 'GraphTimeoutError';
  }
}

/** The Graph API could not be reached, or answered with something that is not JSON (retryable). */
export class GraphNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GraphNetworkError';
  }
}

export interface GraphClientOptions {
  /** `META_GRAPH_BASE_URL`, e.g. https://graph.facebook.com (tests: a fake server). */
  baseUrl: string;
  /** `META_GRAPH_VERSION`, e.g. v24.0. */
  version: string;
  /** Default 10 seconds (M1-16 spec). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface GraphRequest {
  query?: Record<string, string | number | undefined>;
  /** Sent as `Authorization: Bearer`, never in the URL. */
  token?: string;
  json?: unknown;
  form?: FormData;
}

/**
 * The one Graph API client (M1-16): base URL and version from config, a timeout, and Meta's error
 * JSON turned into `MetaApiError`. Responses are parsed with the caller's Zod schema (rule 2).
 * It never logs: callers decide what is safe to log.
 */
export class GraphClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: GraphClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchFn = options.fetch ?? fetch;
  }

  get version(): string {
    return this.options.version;
  }

  get<S extends z.ZodType>(path: string, schema: S, request: GraphRequest = {}) {
    return this.call('GET', path, schema, request);
  }

  post<S extends z.ZodType>(path: string, schema: S, request: GraphRequest = {}) {
    return this.call('POST', path, schema, request);
  }

  delete<S extends z.ZodType>(path: string, schema: S, request: GraphRequest = {}) {
    return this.call('DELETE', path, schema, request);
  }

  private async call<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: S,
    request: GraphRequest,
  ): Promise<z.infer<S>> {
    const url = new URL(`${this.baseUrl}/${this.options.version}/${path.replace(/^\/+/, '')}`);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (request.token) headers.authorization = `Bearer ${request.token}`;
    let body: string | FormData | undefined;
    if (request.form) body = request.form;
    else if (request.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.json);
    }

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = (error as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new GraphTimeoutError(this.timeoutMs);
      }
      throw new GraphNetworkError('The Graph API could not be reached', { cause: error });
    }

    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      if (!response.ok) throw unknownError(response.status);
      throw new GraphNetworkError(`The Graph API answered ${response.status} without JSON`);
    }
    if (!response.ok) {
      const parsed = graphErrorSchema.safeParse(json);
      if (!parsed.success) throw unknownError(response.status);
      const e = parsed.data.error;
      throw new MetaApiError({
        message: e.message ?? `Graph API error ${response.status}`,
        code: e.code ?? 0,
        httpStatus: response.status,
        subcode: e.error_subcode,
        type: e.type,
        fbtraceId: e.fbtrace_id,
        userMessage: e.error_user_msg,
        details: e.error_data?.details,
      });
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new GraphNetworkError(
        `The Graph API answer for ${method} ${path} had an unexpected shape`,
      );
    }
    return parsed.data;
  }
}

const unknownError = (status: number) =>
  new MetaApiError({ message: `Graph API error ${status}`, code: 0, httpStatus: status });
