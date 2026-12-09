import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  UploadCompletionFailedException,
  VideoNotFoundException,
  VideoNotInDraftException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const PART_BYTES = 1024;

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue<ProcessVideoJobData>;
  const createdVideoIds: string[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    })
      // The public endpoint is unreachable from inside the container, so the
      // test presigns against the internal host to PUT the parts itself.
      .overrideProvider(storageConfig.KEY)
      .useValue({
        ...storageConfig(),
        publicEndpoint: storageConfig().endpoint,
      })
      .compile();

    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    for (const id of createdVideoIds) {
      await storage.deletePrefix(videoStorageKeys.prefix(id));
    }
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await module.close();
  });

  let userCounter = 0;
  async function createUserWithChannel(): Promise<User> {
    const n = ++userCounter;
    const user = await dataSource.getRepository(User).save({
      email: `videos_svc_${n}@example.com`,
      password: 'hashed',
    });
    await dataSource.getRepository(Channel).save({
      name: `videos_svc_${n}`,
      nickname: `videos_svc_${n}`,
      user_id: user.id,
    });
    return user;
  }

  async function initiateDraft(userId: string): Promise<Video> {
    const { video } = await service.initiate(userId, {
      filename: 'clip.mp4',
      mime_type: 'video/mp4',
      size: PART_BYTES,
    });
    createdVideoIds.push(video.id);
    return video;
  }

  async function uploadSinglePart(
    userId: string,
    publicId: string,
  ): Promise<string> {
    const { parts } = await service.presignParts(userId, publicId, [1]);
    const res = await fetch(parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(PART_BYTES, 7)),
    });
    expect(res.status).toBe(200);
    return res.headers.get('etag')!;
  }

  describe('initiate', () => {
    it('should persist a draft in the caller channel with an open multipart upload', async () => {
      const user = await createUserWithChannel();

      const video = await initiateDraft(user.id);

      const stored = await videoRepository.findOneOrFail({
        where: { id: video.id },
        relations: { channel: true },
      });
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.channel.user_id).toBe(user.id);
      expect(stored.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(stored.upload_id).toBeTruthy();
      await expect(
        storage.listParts(
          videoStorageKeys.original(video.id),
          stored.upload_id!,
        ),
      ).resolves.toEqual([]);
    });
  });

  describe('presignParts', () => {
    it("should throw VIDEO_NOT_FOUND for another user's video", async () => {
      const owner = await createUserWithChannel();
      const stranger = await createUserWithChannel();
      const video = await initiateDraft(owner.id);

      await expect(
        service.presignParts(stranger.id, video.public_id, [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('complete', () => {
    it('should move the video to processing, clear upload_id and enqueue one job', async () => {
      const user = await createUserWithChannel();
      const video = await initiateDraft(user.id);
      const etag = await uploadSinglePart(user.id, video.public_id);

      await service.complete(user.id, video.public_id, [
        { partNumber: 1, etag },
      ]);

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.PROCESSING);
      expect(stored.upload_id).toBeNull();
      expect(
        await storage.headObject(videoStorageKeys.original(video.id)),
      ).toEqual({ size: PART_BYTES });
      const job = await queue.getJob(video.id);
      expect(job?.data).toEqual({ videoId: video.id });
    });

    it('should reject a second complete with VIDEO_NOT_IN_DRAFT and keep a single job', async () => {
      const user = await createUserWithChannel();
      const video = await initiateDraft(user.id);
      const etag = await uploadSinglePart(user.id, video.public_id);
      const parts = [{ partNumber: 1, etag }];
      await service.complete(user.id, video.public_id, parts);

      await expect(
        service.complete(user.id, video.public_id, parts),
      ).rejects.toBeInstanceOf(VideoNotInDraftException);

      expect(await queue.getJobCountByTypes('waiting')).toBe(1);
    });

    it('should throw UPLOAD_COMPLETION_FAILED for a wrong ETag and keep the video in draft', async () => {
      const user = await createUserWithChannel();
      const video = await initiateDraft(user.id);
      await uploadSinglePart(user.id, video.public_id);

      await expect(
        service.complete(user.id, video.public_id, [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(UploadCompletionFailedException);

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.upload_id).toBe(video.upload_id);
      expect(await queue.getJob(video.id)).toBeUndefined();
      await storage.abortMultipartUpload(
        videoStorageKeys.original(video.id),
        video.upload_id!,
      );
    });
  });
});
