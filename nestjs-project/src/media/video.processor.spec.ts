import { mkdtemp, rm, stat } from 'node:fs/promises';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import type { ProcessVideoJobData } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import { FfmpegService, type ProbeResult } from './ffmpeg.service';
import {
  UnrecoverableVideoProcessingError,
  VideoProcessingError,
} from './video-processing.errors';
import { VideoProcessor } from './video.processor';

jest.mock('node:fs/promises', () => ({
  mkdtemp: jest.fn(),
  rm: jest.fn(),
  stat: jest.fn(),
}));

const VIDEO_ID = '0b9f3f5e-6a49-4d8e-9a54-2f1d7c3e8a11';
const WORK_DIR = '/tmp/video-work';

function probeResult(overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    duration: 3.04,
    width: 640,
    height: 360,
    video_codec: 'h264',
    audio_codec: 'aac',
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    hasVideoStream: true,
    ...overrides,
  };
}

function job(attemptsMade = 0): Job<ProcessVideoJobData> {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts: { attempts: 3 },
  } as unknown as Job<ProcessVideoJobData>;
}

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  let videos: { findOneBy: jest.Mock; update: jest.Mock };
  let storage: { downloadToFile: jest.Mock; uploadFile: jest.Mock };
  let ffmpeg: {
    probe: jest.Mock;
    normalize: jest.Mock;
    extractThumbnail: jest.Mock;
  };

  beforeEach(async () => {
    (mkdtemp as jest.Mock).mockReset().mockResolvedValue(WORK_DIR);
    (rm as jest.Mock).mockReset().mockResolvedValue(undefined);
    (stat as jest.Mock).mockReset().mockResolvedValue({ size: 2048 });
    videos = {
      findOneBy: jest
        .fn()
        .mockResolvedValue({ id: VIDEO_ID, status: VideoStatus.PROCESSING }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      downloadToFile: jest.fn().mockResolvedValue(undefined),
      uploadFile: jest.fn().mockResolvedValue(undefined),
    };
    ffmpeg = {
      probe: jest.fn().mockResolvedValue(probeResult()),
      normalize: jest.fn().mockResolvedValue(undefined),
      extractThumbnail: jest.fn().mockResolvedValue(undefined),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: getRepositoryToken(Video), useValue: videos },
        { provide: StorageService, useValue: storage },
        { provide: FfmpegService, useValue: ffmpeg },
      ],
    }).compile();
    processor = moduleRef.get(VideoProcessor);
  });

  function expectWorkDirRemoved(): void {
    expect(rm).toHaveBeenCalledWith(WORK_DIR, { recursive: true, force: true });
  }

  describe('process', () => {
    it.each([
      ['ready', { id: VIDEO_ID, status: VideoStatus.READY }],
      ['failed', { id: VIDEO_ID, status: VideoStatus.FAILED }],
      ['missing', null],
    ])(
      'should skip a %s video without touching storage or the row',
      async (_, row) => {
        videos.findOneBy.mockResolvedValue(row);

        await processor.process(job());

        expect(storage.downloadToFile).not.toHaveBeenCalled();
        expect(videos.update).not.toHaveBeenCalled();
        expect(mkdtemp).not.toHaveBeenCalled();
      },
    );

    it('should normalize, upload both objects and persist the output metadata as ready', async () => {
      const output = probeResult({ duration: 3, container: 'mp4-out' });
      ffmpeg.probe
        .mockResolvedValueOnce(probeResult({ video_codec: 'vp9' }))
        .mockResolvedValueOnce(output);

      await processor.process(job());

      expect(storage.downloadToFile).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/original`,
        `${WORK_DIR}/original`,
      );
      expect(ffmpeg.normalize).toHaveBeenCalledWith(
        `${WORK_DIR}/original`,
        `${WORK_DIR}/processed.mp4`,
        expect.objectContaining({ video_codec: 'vp9' }),
      );
      expect(storage.uploadFile).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/processed.mp4`,
        `${WORK_DIR}/processed.mp4`,
        'video/mp4',
      );
      expect(ffmpeg.extractThumbnail).toHaveBeenCalledWith(
        `${WORK_DIR}/processed.mp4`,
        `${WORK_DIR}/thumbnail.jpg`,
        3,
      );
      expect(storage.uploadFile).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/thumbnail.jpg`,
        `${WORK_DIR}/thumbnail.jpg`,
        'image/jpeg',
      );
      expect(videos.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        {
          status: VideoStatus.READY,
          duration: 3,
          width: 640,
          height: 360,
          video_codec: 'h264',
          audio_codec: 'aac',
          file_size: 2048,
          container: 'mp4-out',
        },
      );
      expectWorkDirRemoved();
    });

    it('should fail unrecoverably with PROBE_FAILED when ffprobe cannot read the original', async () => {
      ffmpeg.probe.mockRejectedValue(
        new Error(
          `ffprobe exited with code 1: ${WORK_DIR}/original: Invalid data`,
        ),
      );

      const error = await processor.process(job()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableVideoProcessingError);
      // The worker's temporary path is not exposed in the stored message.
      expect(error).toMatchObject({
        code: 'PROBE_FAILED',
        message: 'ffprobe exited with code 1: original: Invalid data',
      });
      expect(ffmpeg.normalize).not.toHaveBeenCalled();
      expectWorkDirRemoved();
    });

    it('should fail unrecoverably with NO_VIDEO_STREAM for an audio-only original', async () => {
      ffmpeg.probe.mockResolvedValue(probeResult({ hasVideoStream: false }));

      const error = await processor.process(job()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableVideoProcessingError);
      expect(error).toMatchObject({ code: 'NO_VIDEO_STREAM' });
      expect(ffmpeg.normalize).not.toHaveBeenCalled();
    });

    it.each([
      ['STORAGE_UNAVAILABLE', 'download', () => storage.downloadToFile],
      ['TRANSCODE_FAILED', 'normalize', () => ffmpeg.normalize],
      ['STORAGE_UNAVAILABLE', 'upload', () => storage.uploadFile],
      ['THUMBNAIL_FAILED', 'thumbnail', () => ffmpeg.extractThumbnail],
    ])(
      'should rethrow a retryable %s error when the %s step fails',
      async (code, _, failingMock) => {
        failingMock().mockRejectedValue(new Error('boom'));

        const error = await processor.process(job()).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(VideoProcessingError);
        expect(error).toMatchObject({ code, message: 'boom' });
        expect(videos.update).not.toHaveBeenCalled();
        expectWorkDirRemoved();
      },
    );
  });

  describe('onFailed', () => {
    it('should leave the video processing on an intermediate attempt', async () => {
      await processor.onFailed(
        job(1),
        new VideoProcessingError('TRANSCODE_FAILED', 'boom'),
      );

      expect(videos.update).not.toHaveBeenCalled();
    });

    it('should mark the video failed with the step code on the last attempt', async () => {
      await processor.onFailed(
        job(3),
        new VideoProcessingError(
          'TRANSCODE_FAILED',
          'ffmpeg exited with code 1',
        ),
      );

      expect(videos.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        {
          status: VideoStatus.FAILED,
          processing_error_code: 'TRANSCODE_FAILED',
          processing_error_message: 'ffmpeg exited with code 1',
          processing_failed_at: expect.any(Date) as Date,
        },
      );
    });

    it('should mark the video failed on the first attempt for an unrecoverable error', async () => {
      await processor.onFailed(
        job(1),
        new UnrecoverableVideoProcessingError('PROBE_FAILED', 'unreadable'),
      );

      expect(videos.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ processing_error_code: 'PROBE_FAILED' }),
      );
    });

    it('should use PROCESSING_FAILED and a single line for an unclassified error', async () => {
      await processor.onFailed(job(3), new Error('db down\n    at stack'));

      expect(videos.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          processing_error_code: 'PROCESSING_FAILED',
          processing_error_message: 'db down',
        }),
      );
    });

    it('should not throw when persisting the failure fails', async () => {
      videos.update.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(job(3), new Error('boom')),
      ).resolves.toBeUndefined();
    });
  });
});
