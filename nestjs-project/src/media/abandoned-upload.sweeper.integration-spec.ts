import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, type TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  SWEEP_ABANDONED_UPLOADS_JOB,
  VIDEO_MAINTENANCE_QUEUE,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import { generatePublicId } from '../videos/public-id.util';
import { WorkerModule } from '../worker.module';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';

describe('AbandonedUploadSweeper (integration)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let sweeper: AbandonedUploadSweeper;
  let maintenanceQueue: Queue;
  let workDir: string;
  let channelId: string;
  const createdVideoIds: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    // init() runs onApplicationBootstrap, which registers the scheduler.
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = moduleRef.get(StorageService);
    sweeper = moduleRef.get(AbandonedUploadSweeper);
    maintenanceQueue = moduleRef.get(getQueueToken(VIDEO_MAINTENANCE_QUEUE));
    workDir = await mkdtemp(join(tmpdir(), 'sweeper-it-'));
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'sweeper@example.com', password: 'hashed' });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'sweeper',
      nickname: 'sweeper',
      user_id: user.id,
    });
    channelId = channel.id;
  });

  afterAll(async () => {
    for (const video of await videos.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(
          videoStorageKeys.original(video.id),
          video.upload_id,
        );
      }
    }
    for (const id of createdVideoIds) {
      await storage.deletePrefix(videoStorageKeys.prefix(id));
    }
    await maintenanceQueue.removeJobScheduler(SWEEP_ABANDONED_UPLOADS_JOB);
    await cleanAllTables(dataSource);
    await rm(workDir, { recursive: true, force: true });
    await moduleRef.close();
  });

  /** A draft with an open multipart upload and a stray object, created `ageHours` ago. */
  async function draftWithUpload(ageHours: number): Promise<Video> {
    const id = (
      await videos.save({
        public_id: generatePublicId(),
        channel_id: channelId,
        status: VideoStatus.DRAFT,
        original_filename: 'clip.mp4',
        mime_type: 'video/mp4',
        declared_size: 1024,
      })
    ).id;
    createdVideoIds.push(id);
    const uploadId = await storage.createMultipartUpload(
      videoStorageKeys.original(id),
      'video/mp4',
    );
    const stray = join(workDir, `${id}.bin`);
    await writeFile(stray, Buffer.alloc(16, 1));
    await storage.uploadFile(
      `${videoStorageKeys.prefix(id)}stray`,
      stray,
      'application/octet-stream',
    );
    await dataSource.query(
      `UPDATE videos SET upload_id = $1, created_at = now() - make_interval(hours => $2) WHERE id = $3`,
      [uploadId, ageHours, id],
    );
    return videos.findOneByOrFail({ id });
  }

  it('should register the hourly sweep scheduler at worker startup', async () => {
    const scheduler = await maintenanceQueue.getJobScheduler(
      SWEEP_ABANDONED_UPLOADS_JOB,
    );

    expect(scheduler).toMatchObject({
      key: SWEEP_ABANDONED_UPLOADS_JOB,
      pattern: '0 * * * *',
    });
  });

  it('should abort and clean an expired draft and leave a recent one intact', async () => {
    const expired = await draftWithUpload(25);
    const recent = await draftWithUpload(1);

    await sweeper.sweep();

    const swept = await videos.findOneByOrFail({ id: expired.id });
    expect(swept).toMatchObject({
      status: VideoStatus.FAILED,
      upload_id: null,
      processing_error_code: 'UPLOAD_ABANDONED',
    });
    expect(swept.processing_failed_at).toBeInstanceOf(Date);
    await expect(
      storage.listParts(
        videoStorageKeys.original(expired.id),
        expired.upload_id!,
      ),
    ).rejects.toMatchObject({ name: 'NoSuchUpload' });
    expect(
      await storage.headObject(`${videoStorageKeys.prefix(expired.id)}stray`),
    ).toBeNull();

    expect(await videos.findOneByOrFail({ id: recent.id })).toEqual(recent);
    await expect(
      storage.listParts(
        videoStorageKeys.original(recent.id),
        recent.upload_id!,
      ),
    ).resolves.toEqual([]);
  });

  it('should be harmless to sweep twice in a row', async () => {
    const expired = await draftWithUpload(25);
    await sweeper.sweep();
    const afterFirst = await videos.findOneByOrFail({ id: expired.id });

    await expect(sweeper.sweep()).resolves.toBeUndefined();

    expect(await videos.findOneByOrFail({ id: expired.id })).toEqual(
      afterFirst,
    );
  });
});
