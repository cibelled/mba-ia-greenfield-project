import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, type TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  SWEEP_ABANDONED_UPLOADS_JOB,
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import { generatePublicId } from '../videos/public-id.util';
import { WorkerModule } from '../worker.module';
import { ProcessRunner } from './process-runner';
import { VideoProcessor } from './video.processor';

const PROCESSING_TIMEOUT_MS = 60_000;

describe('VideoProcessor (integration)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let producer: VideoProcessingProducer;
  let queue: Queue<ProcessVideoJobData>;
  let fixtureDir: string;
  let clip: string;
  let audioOnly: string;
  let corrupt: string;
  let channelId: string;
  const createdVideoIds: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    // init() runs onModuleInit, which starts the BullMQ worker.
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = moduleRef.get(StorageService);
    producer = moduleRef.get(VideoProcessingProducer);
    queue = moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE));

    fixtureDir = await mkdtemp(join(tmpdir(), 'processor-it-'));
    clip = join(fixtureDir, 'clip.mp4');
    audioOnly = join(fixtureDir, 'audio.m4a');
    corrupt = join(fixtureDir, 'corrupt.mp4');
    const ffmpeg = (...args: string[]) =>
      moduleRef
        .get(ProcessRunner, { strict: false })
        .run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
          timeoutMs: PROCESSING_TIMEOUT_MS,
        });
    const sine = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=640x360:rate=25',
      ...sine,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      clip,
    );
    await ffmpeg(...sine, '-c:a', 'aac', audioOnly);
    await writeFile(corrupt, Buffer.alloc(4096, 0x5a));
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'processor@example.com', password: 'hashed' });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'processor',
      nickname: 'processor',
      user_id: user.id,
    });
    channelId = channel.id;
  });

  afterAll(async () => {
    for (const id of createdVideoIds) {
      await storage.deletePrefix(videoStorageKeys.prefix(id));
    }
    await queue.obliterate({ force: true });
    // init() also registered the sweeper's scheduler; leave Redis as found.
    await moduleRef
      .get<Queue>(getQueueToken(VIDEO_MAINTENANCE_QUEUE))
      .removeJobScheduler(SWEEP_ABANDONED_UPLOADS_JOB);
    await cleanAllTables(dataSource);
    await rm(fixtureDir, { recursive: true, force: true });
    await moduleRef.close();
  });

  /** A video that completed its upload: row in `processing`, original stored. */
  async function processingVideo(originalPath: string): Promise<Video> {
    const video = await videos.save({
      public_id: generatePublicId(),
      channel_id: channelId,
      status: VideoStatus.PROCESSING,
      original_filename: 'clip.mp4',
      mime_type: 'video/mp4',
      declared_size: 1,
    });
    createdVideoIds.push(video.id);
    await storage.uploadFile(
      videoStorageKeys.original(video.id),
      originalPath,
      'video/mp4',
    );
    return video;
  }

  async function processed(videoId: string): Promise<Video> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      const video = await videos.findOneByOrFail({ id: videoId });
      if (video.status !== VideoStatus.PROCESSING) return video;
      if (Date.now() > deadline) throw new Error(`${videoId} still processing`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  it(
    'should process a valid clip to ready with metadata and both objects',
    async () => {
      const { id } = await processingVideo(clip);

      await producer.enqueue(id);
      const video = await processed(id);

      expect(video).toMatchObject({
        status: VideoStatus.READY,
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        processing_error_code: null,
      });
      expect(video.duration).toBeCloseTo(3, 0);
      expect(video.container?.split(',')).toContain('mp4');
      const object = await storage.headObject(videoStorageKeys.processed(id));
      expect(object).toEqual({ size: video.file_size });
      expect(
        await storage.headObject(videoStorageKeys.thumbnail(id)),
      ).not.toBeNull();
    },
    PROCESSING_TIMEOUT_MS,
  );

  it(
    'should leave a ready video untouched when its job runs again',
    async () => {
      const { id } = await processingVideo(clip);
      await producer.enqueue(id);
      const ready = await processed(id);
      const objectBefore = await storage.headObject(
        videoStorageKeys.processed(id),
      );

      await moduleRef
        .get(VideoProcessor)
        .process({ data: { videoId: id } } as Job<ProcessVideoJobData>);

      expect(await videos.findOneByOrFail({ id })).toEqual(ready);
      expect(await storage.headObject(videoStorageKeys.processed(id))).toEqual(
        objectBefore,
      );
    },
    PROCESSING_TIMEOUT_MS,
  );

  it.each([
    ['a corrupt file', () => corrupt, 'PROBE_FAILED'],
    ['an audio-only file', () => audioOnly, 'NO_VIDEO_STREAM'],
  ])(
    'should fail %s with %s after a single attempt',
    async (_, original, code) => {
      const { id } = await processingVideo(original());

      await producer.enqueue(id);
      const video = await processed(id);

      expect(video.status).toBe(VideoStatus.FAILED);
      expect(video.processing_error_code).toBe(code);
      expect(video.processing_error_message).toBeTruthy();
      expect(video.processing_error_message).not.toContain(tmpdir());
      expect(video.processing_failed_at).toBeInstanceOf(Date);
      const job = await queue.getJob(id);
      expect(job?.attemptsMade).toBe(1);
      expect(await job?.isFailed()).toBe(true);
    },
    PROCESSING_TIMEOUT_MS,
  );
});
