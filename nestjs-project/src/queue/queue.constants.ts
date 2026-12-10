import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export const VIDEO_MAINTENANCE_QUEUE = 'video-maintenance';
export const SWEEP_ABANDONED_UPLOADS_JOB = 'sweep-abandoned-uploads';

// Hourly at minute 0 (videos/TD-02). A cron pattern, not `every`, so
// registering the scheduler at worker startup does not run a sweep at once.
export const SWEEP_ABANDONED_UPLOADS_PATTERN = '0 * * * *';

/** Drafts handled per sweep; the rest wait for the next hourly run. */
export const SWEEP_BATCH_SIZE = 500;

export interface ProcessVideoJobData {
  videoId: string;
}

// videos/TD-12: 3 attempts with exponential backoff (~30 s, ~60 s between
// retries). Completed jobs are dropped; failed ones are kept so the failure is
// inspectable, and are removed explicitly before a reprocess re-enqueues.
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
} as const satisfies JobsOptions;
