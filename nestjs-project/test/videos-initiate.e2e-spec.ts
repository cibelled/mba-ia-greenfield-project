import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Not, IsNull, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { videoStorageKeys } from '../src/storage/video-storage-keys';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';

interface InitiateBody {
  public_id: string;
  status: string;
  upload_id: string;
  part_size: number;
  part_count: number;
  error: string;
}

const VALID_BODY = {
  filename: 'clip.mp4',
  mime_type: 'video/mp4',
  size: 1048576,
};

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let token: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
  });

  async function abortOpenUploads(): Promise<void> {
    const drafts = await videoRepository.find({
      where: { upload_id: Not(IsNull()) },
    });
    for (const video of drafts) {
      await storage.abortMultipartUpload(
        videoStorageKeys.original(video.id),
        video.upload_id!,
      );
    }
  }

  beforeEach(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    clearThrottler(app);
    token = await registerConfirmAndLogin(app, 'uploader@example.com');
  });

  afterAll(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    await app.close();
  });

  it('creates-draft-and-starts-multipart', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(VALID_BODY)
      .expect(201);

    const body = res.body as InitiateBody;
    expect(body.status).toBe('draft');
    expect(body.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body.upload_id).toBeTruthy();
    expect(Number.isInteger(body.part_size)).toBe(true);
    expect(body.part_count).toBe(Math.ceil(VALID_BODY.size / body.part_size));

    const stored = await videoRepository.findOneOrFail({
      where: { public_id: body.public_id },
      relations: { channel: { user: true } },
    });
    expect(stored.status).toBe(VideoStatus.DRAFT);
    expect(stored.upload_id).toBe(body.upload_id);
    expect(stored.channel.user.email).toBe('uploader@example.com');
  });

  it('rejects-mime-outside-allowlist', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ filename: 'image.png', mime_type: 'image/png', size: 1048576 })
      .expect(400);

    expect((res.body as InitiateBody).error).toBe('VALIDATION_ERROR');
    expect(await videoRepository.count()).toBe(0);
  });

  it('rejects-size-above-10gib', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ filename: 'big.mp4', mime_type: 'video/mp4', size: 10737418241 })
      .expect(400);

    expect((res.body as InitiateBody).error).toBe('VALIDATION_ERROR');
    expect(await videoRepository.count()).toBe(0);
  });

  it('requires-authentication', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .send(VALID_BODY)
      .expect(401);

    expect(await videoRepository.count()).toBe(0);
  });
});
