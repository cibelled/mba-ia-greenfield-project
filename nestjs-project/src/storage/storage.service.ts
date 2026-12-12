import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import {
  S3_MAX_DELETE_BATCH,
  STORAGE_INTERNAL_CLIENT,
  STORAGE_PRESIGN_CLIENT,
} from './storage.constants';

export interface StoredPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  constructor(
    @Inject(STORAGE_INTERNAL_CLIENT) private readonly client: S3Client,
    @Inject(STORAGE_PRESIGN_CLIENT) private readonly presignClient: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  onModuleDestroy(): void {
    this.client.destroy();
    this.presignClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const output = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!output.UploadId) {
      throw new Error(`Storage returned no UploadId for ${key}`);
    }
    return output.UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: this.config.presignTtlSeconds },
    );
  }

  async listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    const parts: StoredPart[] = [];
    let marker: string | undefined;
    do {
      const output = await this.client.send(
        new ListPartsCommand({
          Bucket: this.config.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const part of output.Parts ?? []) {
        parts.push({
          partNumber: part.PartNumber ?? 0,
          etag: part.ETag ?? '',
          size: part.Size ?? 0,
        });
      }
      marker = output.IsTruncated ? output.NextPartNumberMarker : undefined;
    } while (marker);
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPartInput[],
  ): Promise<void> {
    // S3 rejects part lists that are not in ascending PartNumber order.
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: sorted.map((p) => ({
            PartNumber: p.partNumber,
            ETag: p.etag,
          })),
        },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /** Returns the object size in bytes, or null when the object does not exist. */
  async headObject(key: string): Promise<{ size: number } | null> {
    try {
      const output = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return { size: output.ContentLength ?? 0 };
    } catch (err) {
      if (err instanceof NotFound) return null;
      throw err;
    }
  }

  /**
   * Uploads a local file. Files larger than one part go through multipart,
   * since a single PutObject is capped at 5 GB by S3.
   */
  async uploadFile(
    key: string,
    filePath: string,
    contentType: string,
  ): Promise<void> {
    const { size } = await stat(filePath);
    const partSize = this.config.partSizeBytes;
    if (size <= partSize) {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: createReadStream(filePath),
          ContentLength: size,
          ContentType: contentType,
        }),
      );
      return;
    }

    const uploadId = await this.createMultipartUpload(key, contentType);
    try {
      const parts: CompletedPartInput[] = [];
      for (let start = 0, n = 1; start < size; start += partSize, n++) {
        const end = Math.min(start + partSize, size) - 1;
        const output = await this.client.send(
          new UploadPartCommand({
            Bucket: this.config.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumber: n,
            Body: createReadStream(filePath, { start, end }),
            ContentLength: end - start + 1,
          }),
        );
        parts.push({ partNumber: n, etag: output.ETag ?? '' });
      }
      await this.completeMultipartUpload(key, uploadId, parts);
    } catch (err) {
      await this.abortMultipartUpload(key, uploadId);
      throw err;
    }
  }

  async downloadToFile(key: string, destPath: string): Promise<void> {
    const output = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
    if (!output.Body) {
      throw new Error(`Storage returned an empty body for ${key}`);
    }
    await pipeline(output.Body as Readable, createWriteStream(destPath));
  }

  async deletePrefix(prefix: string): Promise<void> {
    let token: string | undefined;
    do {
      const listing = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.config.bucket,
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: S3_MAX_DELETE_BATCH,
        }),
      );
      const keys = (listing.Contents ?? [])
        .map((object) => object.Key)
        .filter((key): key is string => Boolean(key));
      if (keys.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.config.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
      token = listing.IsTruncated ? listing.NextContinuationToken : undefined;
    } while (token);
  }

  async presignGet(
    key: string,
    options: { contentDisposition?: string } = {},
  ): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: this.config.presignTtlSeconds },
    );
  }
}
