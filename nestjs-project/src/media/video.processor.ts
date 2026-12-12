import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { UnrecoverableError, type Job } from 'bullmq';
import { Repository } from 'typeorm';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import {
  PROCESSING_ERROR_CODES,
  type ProcessingErrorCode,
} from '../videos/videos.constants';
import { FfmpegService, type ProbeResult } from './ffmpeg.service';
import {
  UnrecoverableVideoProcessingError,
  VideoProcessingError,
  processingErrorCode,
  shortErrorMessage,
} from './video-processing.errors';

/**
 * Turns an uploaded original into a streamable MP4 with thumbnail and
 * metadata (phase-03-videos/TD-07, TD-10, TD-12). Steps are idempotent: storage keys
 * are deterministic and every status change is conditional on `processing`.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videos.findOneBy({ id: videoId });
    if (video?.status !== VideoStatus.PROCESSING) {
      this.logger.log(
        `Skipping video ${videoId}: status is ${video?.status ?? 'missing'}`,
      );
      return;
    }

    const workDir = await mkdtemp(join(tmpdir(), `video-${videoId}-`));
    try {
      await this.transform(videoId, workDir);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job) return;
    const { videoId } = job.data;
    const final =
      err instanceof UnrecoverableError ||
      job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!final) {
      this.logger.warn(
        `Video ${videoId} attempt ${job.attemptsMade} failed, will retry: ${err.message}`,
      );
      return;
    }

    // Event handler: nothing upstream can catch, so failures are logged.
    try {
      await this.videos.update(
        { id: videoId, status: VideoStatus.PROCESSING },
        {
          status: VideoStatus.FAILED,
          processing_error_code: processingErrorCode(err),
          processing_error_message: shortErrorMessage(err),
          processing_failed_at: new Date(),
        },
      );
      this.logger.error(`Video ${videoId} failed: ${err.message}`);
    } catch (persistErr) {
      this.logger.error(
        `Could not mark video ${videoId} as failed: ${shortErrorMessage(persistErr)}`,
      );
    }
  }

  private async transform(videoId: string, workDir: string): Promise<void> {
    const original = join(workDir, 'original');
    const processed = join(workDir, 'processed.mp4');
    const thumbnail = join(workDir, 'thumbnail.jpg');
    const { STORAGE_UNAVAILABLE, TRANSCODE_FAILED, THUMBNAIL_FAILED } =
      PROCESSING_ERROR_CODES;
    const step = <T>(code: ProcessingErrorCode, run: () => Promise<T>) =>
      runStep(code, workDir, run);

    await step(STORAGE_UNAVAILABLE, () =>
      this.storage.downloadToFile(videoStorageKeys.original(videoId), original),
    );
    const source = await this.probeOriginal(original, workDir);
    await step(TRANSCODE_FAILED, () =>
      this.ffmpeg.normalize(original, processed, source),
    );
    // Up to 10 GiB: free the disk before the next steps.
    await rm(original, { force: true });
    // Metadata describes the file that is served, not the upload.
    const output = await step(TRANSCODE_FAILED, () =>
      this.ffmpeg.probe(processed),
    );
    await step(STORAGE_UNAVAILABLE, () =>
      this.storage.uploadFile(
        videoStorageKeys.processed(videoId),
        processed,
        'video/mp4',
      ),
    );
    await step(THUMBNAIL_FAILED, () =>
      this.ffmpeg.extractThumbnail(processed, thumbnail, output.duration),
    );
    await step(STORAGE_UNAVAILABLE, () =>
      this.storage.uploadFile(
        videoStorageKeys.thumbnail(videoId),
        thumbnail,
        'image/jpeg',
      ),
    );

    const { size } = await stat(processed);
    const result = await this.videos.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration: output.duration,
        width: output.width,
        height: output.height,
        video_codec: output.video_codec,
        audio_codec: output.audio_codec,
        file_size: size,
        container: output.container,
      },
    );
    if (!result.affected) {
      this.logger.warn(`Video ${videoId} left processing before it was ready`);
    }
  }

  private async probeOriginal(
    path: string,
    workDir: string,
  ): Promise<ProbeResult> {
    let probe: ProbeResult;
    try {
      probe = await this.ffmpeg.probe(path);
    } catch (err) {
      throw new UnrecoverableVideoProcessingError(
        PROCESSING_ERROR_CODES.PROBE_FAILED,
        shortErrorMessage(err, workDir),
      );
    }
    if (!probe.hasVideoStream) {
      throw new UnrecoverableVideoProcessingError(
        PROCESSING_ERROR_CODES.NO_VIDEO_STREAM,
        'The uploaded file has no video stream',
      );
    }
    return probe;
  }
}

async function runStep<T>(
  code: ProcessingErrorCode,
  workDir: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new VideoProcessingError(code, shortErrorMessage(err, workDir));
  }
}
