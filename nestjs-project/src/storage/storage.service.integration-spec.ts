import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

async function buildService(
  overrides: Partial<ConfigType<typeof storageConfig>> = {},
): Promise<{ module: TestingModule; storage: StorageService }> {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue({ ...storageConfig(), ...overrides })
    .compile();
  return { module, storage: module.get(StorageService) };
}

describe('StorageService (integration)', () => {
  // Per-suite key prefix keeps parallel or repeated runs isolated (phase-03-videos/TD-11).
  const suitePrefix = `it-storage-${randomUUID()}/`;
  const internalEndpoint = storageConfig().endpoint;
  let module: TestingModule;
  let storage: StorageService;
  // Inside the container the public host is unreachable, so network-level
  // checks presign against the internal host; host assertions use `storage`.
  let reachableModule: TestingModule;
  let reachable: StorageService;
  let tempDir: string;

  beforeAll(async () => {
    ({ module, storage } = await buildService());
    ({ module: reachableModule, storage: reachable } = await buildService({
      publicEndpoint: internalEndpoint,
    }));
    tempDir = await mkdtemp(join(tmpdir(), 'storage-it-'));
  });

  afterAll(async () => {
    await storage.deletePrefix(suitePrefix);
    await rm(tempDir, { recursive: true, force: true });
    await module.close();
    await reachableModule.close();
  });

  async function putPart(url: string, body: Buffer): Promise<string> {
    const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
    expect(res.status).toBe(200);
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    return etag!;
  }

  it('completes a two-part multipart upload uploaded through presigned URLs', async () => {
    const key = `${suitePrefix}multipart/original`;
    const uploadId = await reachable.createMultipartUpload(key, 'video/mp4');
    const part1 = Buffer.alloc(5 * MIB, 1);
    const part2 = Buffer.alloc(1024, 2);

    // Parts uploaded with no checksum headers must be accepted.
    const etag1 = await putPart(
      await reachable.presignUploadPart(key, uploadId, 1),
      part1,
    );
    const etag2 = await putPart(
      await reachable.presignUploadPart(key, uploadId, 2),
      part2,
    );

    const listed = await reachable.listParts(key, uploadId);
    expect(listed.map((p) => p.partNumber)).toEqual([1, 2]);

    // Out of order on purpose: the service must sort before completing.
    await reachable.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etag2 },
      { partNumber: 1, etag: etag1 },
    ]);

    expect(await reachable.headObject(key)).toEqual({
      size: part1.length + part2.length,
    });
  });

  it('signs presigned URLs with the public endpoint, never the internal host', async () => {
    const key = `${suitePrefix}host-check/original`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const config = storageConfig();

    const partUrl = await storage.presignUploadPart(key, uploadId, 1);
    const getUrl = await storage.presignGet(key);

    for (const url of [partUrl, getUrl]) {
      expect(url.startsWith(config.publicEndpoint)).toBe(true);
      expect(url.startsWith(config.endpoint)).toBe(false);
    }
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('serves a presigned GET with HTTP Range and a Content-Disposition override', async () => {
    const key = `${suitePrefix}range/processed.mp4`;
    const filePath = join(tempDir, 'range.bin');
    await writeFile(filePath, Buffer.from('0123456789abcdef'));
    await reachable.uploadFile(key, filePath, 'video/mp4');

    const rangeRes = await fetch(await reachable.presignGet(key), {
      headers: { Range: 'bytes=0-9' },
    });
    expect(rangeRes.status).toBe(206);
    expect(await rangeRes.text()).toBe('0123456789');

    const downloadRes = await fetch(
      await reachable.presignGet(key, {
        contentDisposition: 'attachment; filename="clip.mp4"',
      }),
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-disposition')).toBe(
      'attachment; filename="clip.mp4"',
    );
  });

  it('uploads files larger than one part through multipart and downloads them back', async () => {
    const key = `${suitePrefix}large/processed.mp4`;
    const { module: smallPartModule, storage: smallParts } = await buildService(
      { partSizeBytes: 5 * MIB },
    );
    const source = join(tempDir, 'large.bin');
    const content = Buffer.alloc(5 * MIB + 4096, 7);
    await writeFile(source, content);

    await smallParts.uploadFile(key, source, 'video/mp4');
    const target = join(tempDir, 'large-copy.bin');
    await smallParts.downloadToFile(key, target);

    expect((await readFile(target)).equals(content)).toBe(true);
    await smallPartModule.close();
  });

  it('makes the upload unusable after abortMultipartUpload', async () => {
    const key = `${suitePrefix}abort/original`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listParts(key, uploadId)).rejects.toThrow();
  });

  it('returns null from headObject and tolerates deletePrefix on missing keys', async () => {
    const prefix = `${suitePrefix}missing/`;

    expect(await storage.headObject(`${prefix}nothing`)).toBeNull();
    await expect(storage.deletePrefix(prefix)).resolves.toBeUndefined();
  });

  it('deletes every object under a prefix', async () => {
    const prefix = `${suitePrefix}delete-me/`;
    const filePath = join(tempDir, 'small.bin');
    await writeFile(filePath, Buffer.from('x'));
    await storage.uploadFile(`${prefix}a`, filePath, 'text/plain');
    await storage.uploadFile(`${prefix}b`, filePath, 'text/plain');

    await storage.deletePrefix(prefix);

    expect(await storage.headObject(`${prefix}a`)).toBeNull();
    expect(await storage.headObject(`${prefix}b`)).toBeNull();
  });
});
