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
import {
  cleanVideoStorage,
  initiateDraft,
  uploadPart,
  type InitiatedDraft,
} from './helpers/videos';

const FIVE_MIB = 5 * 1024 * 1024;

interface CompleteBody {
  public_id: string;
  status: string;
  error: string;
}

describe('POST /videos/:publicId/upload/complete (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let queue: Queue<ProcessVideoJobData>;
  let ownerToken: string;
  let strangerToken: string;
  let draft: InitiatedDraft;
  let etag: string;

  beforeAll(async () => {
    app = await createE2eApp({ reachableStorage: true });
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
    queue = app.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, 'owner@example.com');
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
    draft = await initiateDraft(app, ownerToken, { size: FIVE_MIB });
    etag = await uploadPart(app, ownerToken, draft.public_id, 1, FIVE_MIB);
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await app.close();
  });

  function complete(token: string, partEtag: string): request.Test {
    return request(app.getHttpServer())
      .post(`/videos/${draft.public_id}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ part_number: 1, etag: partEtag }] });
  }

  async function storedVideo(): Promise<Video> {
    return videoRepository.findOneByOrFail({ public_id: draft.public_id });
  }

  it('completes-and-moves-to-processing', async () => {
    const res = await complete(ownerToken, etag).expect(200);

    expect(res.body).toEqual({
      public_id: draft.public_id,
      status: 'processing',
    });
    const video = await storedVideo();
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();
    expect(
      await storage.headObject(videoStorageKeys.original(video.id)),
    ).toEqual({ size: FIVE_MIB });
    expect((await queue.getJob(video.id))?.data).toEqual({
      videoId: video.id,
    });
  });

  it('second-complete-conflicts-without-second-job', async () => {
    await complete(ownerToken, etag).expect(200);

    const res = await complete(ownerToken, etag).expect(409);

    expect((res.body as CompleteBody).error).toBe('VIDEO_NOT_IN_DRAFT');
    const video = await storedVideo();
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
    expect(await queue.getJob(video.id)).toBeDefined();
  });

  it('wrong-etag-fails-and-keeps-draft', async () => {
    const failed = await complete(ownerToken, '"0000"').expect(422);
    expect((failed.body as CompleteBody).error).toBe(
      'UPLOAD_COMPLETION_FAILED',
    );

    const retried = await complete(ownerToken, etag).expect(200);
    expect((retried.body as CompleteBody).status).toBe('processing');
  });

  it('non-owner-gets-not-found', async () => {
    const res = await complete(strangerToken, etag).expect(404);

    expect((res.body as CompleteBody).error).toBe('VIDEO_NOT_FOUND');
    const video = await storedVideo();
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(await queue.getJob(video.id)).toBeUndefined();
  });
});
