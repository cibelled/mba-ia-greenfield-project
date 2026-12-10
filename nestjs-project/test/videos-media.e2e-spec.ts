import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { StorageService } from '../src/storage/storage.service';
import { videoStorageKeys } from '../src/storage/video-storage-keys';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { getSigned } from '../src/test/signed-request';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';
import { arrangeVideo, cleanVideoStorage } from './helpers/videos';

const OWNER_EMAIL = 'owner@example.com';

interface MediaBody {
  stream_url: string;
  thumbnail_url: string;
  download_url: string;
  expires_in: number;
  error: string;
}

describe('GET /videos/:publicId/media (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let workDir: string;
  let ownerToken: string;
  let strangerToken: string;
  let ready: Video;

  beforeAll(async () => {
    // No reachableStorage: URLs must be signed for the public endpoint.
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    storage = app.get(StorageService);
    workDir = await mkdtemp(join(tmpdir(), 'videos-media-e2e-'));
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, OWNER_EMAIL);
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
    ready = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.READY,
    });
    const file = join(workDir, 'media.bin');
    await writeFile(file, Buffer.alloc(1024, 1));
    await storage.uploadFile(
      videoStorageKeys.processed(ready.id),
      file,
      'video/mp4',
    );
    await storage.uploadFile(
      videoStorageKeys.thumbnail(ready.id),
      file,
      'image/jpeg',
    );
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await rm(workDir, { recursive: true, force: true });
    await app.close();
  });

  function getMedia(publicId: string, token?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}/media`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  it('ready-video-returns-three-urls', async () => {
    const res = await getMedia(ready.public_id, ownerToken).expect(200);

    const body = res.body as MediaBody;
    const publicEndpoint = storageConfig().publicEndpoint;
    for (const url of [
      body.stream_url,
      body.thumbnail_url,
      body.download_url,
    ]) {
      expect(url.startsWith(publicEndpoint)).toBe(true);
    }
    expect(body.expires_in).toBeGreaterThan(0);

    const range = await getSigned(body.stream_url, { Range: 'bytes=0-9' });
    expect(range.status).toBe(206);
    expect(range.body).toHaveLength(10);

    const download = await getSigned(body.download_url);
    expect(download.headers['content-disposition']).toMatch(
      /^attachment; filename="[^"]+\.mp4"/,
    );
  });

  it('not-ready-conflicts', async () => {
    const processing = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.PROCESSING,
    });

    const res = await getMedia(processing.public_id, ownerToken).expect(409);

    expect((res.body as MediaBody).error).toBe('VIDEO_NOT_READY');
  });

  it('non-owner-gets-not-found', async () => {
    const res = await getMedia(ready.public_id, strangerToken).expect(404);

    expect((res.body as MediaBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('requires-authentication', async () => {
    await getMedia(ready.public_id).expect(401);
  });
});
