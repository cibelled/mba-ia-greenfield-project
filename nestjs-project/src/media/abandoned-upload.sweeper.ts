import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import { LessThan, Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import {
  SWEEP_ABANDONED_UPLOADS_JOB,
  SWEEP_ABANDONED_UPLOADS_PATTERN,
  SWEEP_BATCH_SIZE,
  VIDEO_MAINTENANCE_QUEUE,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import { PROCESSING_ERROR_CODES } from '../videos/videos.constants';
import { shortErrorMessage } from './video-processing.errors';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Frees the storage of uploads never completed within the upload TTL and
 * marks those drafts failed with UPLOAD_ABANDONED (phase-03-videos/TD-12). Every step
 * tolerates a previous partial run, so sweeping twice is harmless.
 */
@Processor(VIDEO_MAINTENANCE_QUEUE)
export class AbandonedUploadSweeper
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(AbandonedUploadSweeper.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_MAINTENANCE_QUEUE)
    private readonly maintenanceQueue: Queue,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    super();
  }

  /** Upsert: re-registering on every worker start keeps a single schedule. */
  async onApplicationBootstrap(): Promise<void> {
    await this.maintenanceQueue.upsertJobScheduler(
      SWEEP_ABANDONED_UPLOADS_JOB,
      { pattern: SWEEP_ABANDONED_UPLOADS_PATTERN },
      { name: SWEEP_ABANDONED_UPLOADS_JOB },
    );
  }

  async process(): Promise<void> {
    await this.sweep();
  }

  async sweep(): Promise<void> {
    const cutoff = new Date(Date.now() - this.config.uploadTtlHours * HOUR_MS);
    const stale = await this.videos.find({
      where: { status: VideoStatus.DRAFT, created_at: LessThan(cutoff) },
      order: { created_at: 'ASC' },
      take: SWEEP_BATCH_SIZE,
    });

    // One bad video must not keep the others from being swept.
    let failures = 0;
    for (const video of stale) {
      try {
        await this.abandon(video);
      } catch (err) {
        failures++;
        this.logger.error(
          `Could not sweep video ${video.id}: ${shortErrorMessage(err)}`,
        );
      }
    }
    if (failures > 0) {
      throw new Error(
        `${failures} of ${stale.length} abandoned uploads failed`,
      );
    }
  }

  private async abandon(video: Video): Promise<void> {
    if (video.upload_id) {
      await this.abortUpload(video.id, video.upload_id);
    }
    await this.storage.deletePrefix(videoStorageKeys.prefix(video.id));
    await this.videos.update(
      { id: video.id, status: VideoStatus.DRAFT },
      {
        status: VideoStatus.FAILED,
        upload_id: null,
        processing_error_code: PROCESSING_ERROR_CODES.UPLOAD_ABANDONED,
        processing_error_message: `Upload not completed within ${this.config.uploadTtlHours} hours`,
        processing_failed_at: new Date(),
      },
    );
  }

  private async abortUpload(videoId: string, uploadId: string): Promise<void> {
    try {
      await this.storage.abortMultipartUpload(
        videoStorageKeys.original(videoId),
        uploadId,
      );
    } catch (err) {
      // Already aborted (e.g. by an earlier sweep that failed later on).
      if (err instanceof S3ServiceException && err.name === 'NoSuchUpload') {
        return;
      }
      throw err;
    }
  }
}
