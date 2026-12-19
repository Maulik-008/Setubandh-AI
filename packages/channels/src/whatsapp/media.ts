import { createHash } from 'node:crypto';
import { z } from '@setubandh/shared';
import {
  GraphNetworkError,
  GraphTimeoutError,
  MetaApiError,
  type GraphClient,
} from '../meta/graph';

// Inbound media (M1-18; requirements §10.4). Meta's media URLs need the channel token and expire
// within minutes, so the worker copies each file into object storage straight away.

const mediaLookupSchema = z.looseObject({
  url: z.url(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  file_size: z.coerce.number().optional(),
});

/** The file is larger than the limit: retrying cannot help. */
export class MediaTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The media file is larger than ${maxBytes} bytes`);
    this.name = 'MediaTooLargeError';
  }
}

/** The bytes do not match the checksum Meta announced (retryable: the download may be cut). */
export class MediaChecksumError extends Error {
  constructor() {
    super('The media file does not match its checksum');
    this.name = 'MediaChecksumError';
  }
}

export interface DownloadedMedia {
  bytes: Buffer;
  mime: string;
  /** Hex sha256 of the bytes. */
  sha256: string;
}

export interface DownloadMediaOptions {
  mediaId: string;
  token: string;
  maxBytes: number;
  /** Default 30 seconds. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * Looks the media up (`GET /{media-id}`), then downloads it with the token in the header. Stops
 * reading as soon as the size passes `maxBytes`. Never logs; errors carry no URL or token.
 */
export async function downloadWhatsAppMedia(
  graph: GraphClient,
  options: DownloadMediaOptions,
): Promise<DownloadedMedia> {
  const lookup = await graph.get(options.mediaId, mediaLookupSchema, { token: options.token });
  if (lookup.file_size !== undefined && lookup.file_size > options.maxBytes) {
    throw new MediaTooLargeError(options.maxBytes);
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(lookup.url, {
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new GraphTimeoutError(timeoutMs);
    throw new GraphNetworkError('The media file could not be downloaded', { cause: error });
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new MetaApiError({
      message: `Media download answered ${response.status}`,
      code: 0,
      httpStatus: response.status,
    });
  }

  const chunks: Buffer[] = [];
  let size = 0;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > options.maxBytes) {
      await reader.cancel();
      throw new MediaTooLargeError(options.maxBytes);
    }
    chunks.push(Buffer.from(value));
  }
  const bytes = Buffer.concat(chunks);
  const digest = createHash('sha256').update(bytes);
  const hex = digest.copy().digest('hex');
  if (lookup.sha256 && !matchesChecksum(lookup.sha256, hex, digest.digest('base64'))) {
    throw new MediaChecksumError();
  }
  const mime =
    lookup.mime_type ?? response.headers.get('content-type') ?? 'application/octet-stream';
  return { bytes, mime: mime.split(';')[0]!.trim().toLowerCase(), sha256: hex };
}

/** Meta's docs show the checksum as hex; some payloads carry base64. Accept either. */
function matchesChecksum(announced: string, hex: string, base64: string): boolean {
  return announced.toLowerCase() === hex || announced === base64;
}
