import { Test, type TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuthService } from './auth/auth.service';
import { FfmpegService } from './media/ffmpeg.service';
import { VIDEO_PROCESSING_QUEUE } from './queue/queue.constants';
import { StorageService } from './storage/storage.service';
import { Video } from './videos/entities/video.entity';
import { VideosService } from './videos/videos.service';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('should resolve the processing dependencies', () => {
    expect(moduleRef.get(getRepositoryToken(Video))).toBeDefined();
    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    expect(moduleRef.get(FfmpegService)).toBeInstanceOf(FfmpegService);
    expect(moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE))).toBeDefined();
  });

  it('should not load the HTTP-side modules', () => {
    expect(() => moduleRef.get(VideosService, { strict: false })).toThrow();
    expect(() => moduleRef.get(AuthService, { strict: false })).toThrow();
  });
});
