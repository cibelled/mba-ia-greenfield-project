import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './queue.constants';

@Injectable()
export class VideoProcessingProducer {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * Enqueues processing for a video. `jobId = videoId` makes duplicate calls
   * (e.g. a repeated "complete") a no-op while the job exists (phase-03-videos/TD-12).
   */
  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
    );
  }

  /** Removes a failed job so the same `jobId` can be enqueued again. */
  async removeFailedJob(videoId: string): Promise<void> {
    const job = await this.queue.getJob(videoId);
    if (job && (await job.isFailed())) {
      await job.remove();
    }
  }
}
