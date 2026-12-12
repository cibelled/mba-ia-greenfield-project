import { UnrecoverableError } from 'bullmq';
import {
  PROCESSING_ERROR_CODES,
  type ProcessingErrorCode,
} from '../videos/videos.constants';

// Stored in `processing_error_message`: one line, no stack trace.
const MAX_MESSAGE_LENGTH = 500;

/** A failed step that is worth retrying (phase-03-videos/TD-12). */
export class VideoProcessingError extends Error {
  constructor(
    readonly code: ProcessingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VideoProcessingError';
  }
}

/**
 * A failure no retry can fix (unreadable file, no video stream). BullMQ moves
 * the job straight to failed, ignoring `attempts`.
 */
export class UnrecoverableVideoProcessingError extends UnrecoverableError {
  constructor(
    readonly code: ProcessingErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function processingErrorCode(err: Error): ProcessingErrorCode {
  return err instanceof VideoProcessingError ||
    err instanceof UnrecoverableVideoProcessingError
    ? err.code
    : PROCESSING_ERROR_CODES.PROCESSING_FAILED;
}

/**
 * `hiddenDir` is removed from the message: ffmpeg errors quote the worker's
 * temporary paths, which mean nothing to the video owner who reads them.
 */
export function shortErrorMessage(err: unknown, hiddenDir?: string): string {
  let message = err instanceof Error ? err.message : String(err);
  if (hiddenDir) {
    message = message.replaceAll(`${hiddenDir}/`, '');
  }
  return (message.trim().split('\n')[0] ?? '').slice(0, MAX_MESSAGE_LENGTH);
}
