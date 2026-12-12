import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';
import {
  cleanVideoStorage,
  initiateDraft,
  type InitiatedDraft,
} from './helpers/videos';

interface PresignBody {
  parts: { part_number: number; url: string }[];
  expires_in: number;
  error: string;
}

describe('POST /videos/:publicId/upload/parts (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let ownerToken: string;
  let strangerToken: string;
  let draft: InitiatedDraft;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, 'owner@example.com');
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
    // 200 MiB declared, so the default 64 MiB part size yields 4 parts.
    draft = await initiateDraft(app, ownerToken, { size: 200 * 1024 * 1024 });
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await app.close();
  });

  function presign(token: string, partNumbers: number[]): request.Test {
    return request(app.getHttpServer())
      .post(`/videos/${draft.public_id}/upload/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ part_numbers: partNumbers });
  }

  it('owner-gets-presigned-urls-on-public-host', async () => {
    const res = await presign(ownerToken, [1, 2]).expect(200);

    const body = res.body as PresignBody;
    const { publicEndpoint, endpoint } = storageConfig();
    expect(body.parts.map((p) => p.part_number)).toEqual([1, 2]);
    for (const part of body.parts) {
      expect(part.url.startsWith(publicEndpoint)).toBe(true);
      expect(part.url.startsWith(endpoint)).toBe(false);
    }
    expect(Number.isInteger(body.expires_in)).toBe(true);
    expect(body.expires_in).toBeGreaterThan(0);
  });

  it('non-owner-gets-not-found', async () => {
    const res = await presign(strangerToken, [1]).expect(404);

    expect((res.body as PresignBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('rejects-video-not-in-draft', async () => {
    await videoRepository.update(
      { public_id: draft.public_id },
      { status: VideoStatus.PROCESSING },
    );

    const res = await presign(ownerToken, [1]).expect(409);

    expect((res.body as PresignBody).error).toBe('VIDEO_NOT_IN_DRAFT');
  });

  it('validates-part-numbers', async () => {
    const empty = await presign(ownerToken, []).expect(400);
    expect((empty.body as PresignBody).error).toBe('VALIDATION_ERROR');

    const tooMany = Array.from({ length: 101 }, (_, i) => i + 1);
    const oversized = await presign(ownerToken, tooMany).expect(400);
    expect((oversized.body as PresignBody).error).toBe('VALIDATION_ERROR');
  });
});
