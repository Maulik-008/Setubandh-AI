import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, type AppEnv } from './env';

/** Every object of a workspace lives under this prefix (requirements §5.2). */
export const tenantPrefix = (tenantId: string) => `tenants/${tenantId}/`;

/**
 * The worker's object storage (R2 in production, SeaweedFS locally; ADR 0011). It refuses any
 * key outside the workspace's prefix. Signing URLs stays in the API.
 */
@Injectable()
export class ObjectStorage implements OnApplicationShutdown {
  private client: S3Client | undefined;

  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  private get s3(): S3Client {
    this.client ??= new S3Client({
      endpoint: this.env.S3_ENDPOINT,
      region: 'auto',
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: this.env.S3_ACCESS_KEY, secretAccessKey: this.env.S3_SECRET_KEY },
    });
    return this.client;
  }

  private check(tenantId: string, key: string) {
    if (!key.startsWith(tenantPrefix(tenantId)) || key.includes('..')) {
      throw new Error('Refusing a storage key outside the workspace prefix');
    }
  }

  /** The bytes of an object, e.g. a file the team attached to a reply (M1-21). */
  async get(tenantId: string, key: string): Promise<Uint8Array> {
    this.check(tenantId, key);
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.env.S3_BUCKET, Key: key }));
    if (!res.Body) throw new Error('Empty object');
    return res.Body.transformToByteArray();
  }

  async put(tenantId: string, key: string, bytes: Buffer, mime: string): Promise<void> {
    this.check(tenantId, key);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.env.S3_BUCKET,
        Key: key,
        Body: bytes,
        ContentType: mime,
        ContentLength: bytes.byteLength,
      }),
    );
  }

  /**
   * Remove objects of one workspace (M1-32: data deletion and retention), up to 1,000 per call as
   * S3 allows. A key that is already gone counts as removed.
   */
  async delete(tenantId: string, keys: string[]): Promise<void> {
    for (const key of keys) this.check(tenantId, key);
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      const res = await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.env.S3_BUCKET,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      if (res.Errors?.length) throw new Error(`Could not delete ${res.Errors.length} objects`);
    }
  }

  onApplicationShutdown(): void {
    this.client?.destroy();
  }
}

@Global()
@Module({ providers: [ObjectStorage], exports: [ObjectStorage] })
export class StorageModule {}
