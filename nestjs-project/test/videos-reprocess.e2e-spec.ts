import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../src/queue/queue.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';
import { arrangeVideo, cleanVideoStorage } from './helpers/videos';

const OWNER_EMAIL = 'owner@example.com';

interface ReprocessBody {
  public_id: string;
  status: string;
  error: string;
}

describe('POST /videos/:publicId/reprocess (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue<ProcessVideoJobData>;
  let ownerToken: string;
  let strangerToken: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = app.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, OWNER_EMAIL);
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await app.close();
  });

  function arrangeFailed(code: string): Promise<Video> {
    return arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.FAILED,
      processing_error_code: code,
      processing_error_message: 'ffmpeg exited with code 1',
      processing_failed_at: new Date(),
    });
  }

  function reprocess(token: string, publicId: string): request.Test {
    return request(app.getHttpServer())
      .post(`/videos/${publicId}/reprocess`)
      .set('Authorization', `Bearer ${token}`);
  }

  it('failed-video-goes-back-to-processing', async () => {
    const video = await arrangeFailed('TRANSCODE_FAILED');

    const res = await reprocess(ownerToken, video.public_id).expect(202);

    expect(res.body).toEqual({
      public_id: video.public_id,
      status: 'processing',
    });
    expect(
      await videoRepository.findOneByOrFail({ id: video.id }),
    ).toMatchObject({
      status: VideoStatus.PROCESSING,
      processing_error_code: null,
      processing_error_message: null,
      processing_failed_at: null,
    });
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
    expect((await queue.getJob(video.id))?.data).toEqual({ videoId: video.id });
  });

  it('ready-video-not-reprocessable', async () => {
    const video = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.READY,
    });

    const res = await reprocess(ownerToken, video.public_id).expect(409);

    expect((res.body as ReprocessBody).error).toBe('VIDEO_NOT_REPROCESSABLE');
  });

  it('abandoned-upload-not-reprocessable', async () => {
    const video = await arrangeFailed('UPLOAD_ABANDONED');

    const res = await reprocess(ownerToken, video.public_id).expect(409);

    expect((res.body as ReprocessBody).error).toBe('VIDEO_NOT_REPROCESSABLE');
    expect(await queue.getJob(video.id)).toBeUndefined();
  });

  it('non-owner-gets-not-found', async () => {
    const video = await arrangeFailed('TRANSCODE_FAILED');

    const res = await reprocess(strangerToken, video.public_id).expect(404);

    expect((res.body as ReprocessBody).error).toBe('VIDEO_NOT_FOUND');
    const stored = await videoRepository.findOneByOrFail({ id: video.id });
    expect(stored.status).toBe(VideoStatus.FAILED);
  });
});
