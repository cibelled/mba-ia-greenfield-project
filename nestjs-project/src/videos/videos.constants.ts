/** Upload size cap (phase-03-videos/TD-08): 10 GiB. */
export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 ** 3;

/** MIME types accepted at initiate (phase-03-videos/TD-08). */
export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
] as const;

/** S3 multipart limits: part numbers run 1..10000. */
export const MAX_UPLOAD_PART_NUMBER = 10_000;

/** Presigned part URLs a single request may ask for. */
export const MAX_PRESIGN_PARTS_PER_REQUEST = 100;

export const PUBLIC_ID_MAX_ATTEMPTS = 5;

/** Values persisted in `videos.processing_error_code` (phase-03-videos/TD-12). */
export const PROCESSING_ERROR_CODES = {
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  NO_VIDEO_STREAM: 'NO_VIDEO_STREAM',
  PROBE_FAILED: 'PROBE_FAILED',
  TRANSCODE_FAILED: 'TRANSCODE_FAILED',
  THUMBNAIL_FAILED: 'THUMBNAIL_FAILED',
  STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
  UPLOAD_ABANDONED: 'UPLOAD_ABANDONED',
  // Not in the Error Catalog: a worker failure outside the classified steps
  // (e.g. the final database update, or a job stalled too many times).
  PROCESSING_FAILED: 'PROCESSING_FAILED',
} as const;

export type ProcessingErrorCode =
  (typeof PROCESSING_ERROR_CODES)[keyof typeof PROCESSING_ERROR_CODES];

/**
 * Failures that delete the original, so a reprocess has nothing to read:
 * abandoned uploads (phase-03-videos/TD-12) and uploads over the size cap (TD-08).
 */
export const NON_REPROCESSABLE_ERROR_CODES: readonly string[] = [
  PROCESSING_ERROR_CODES.UPLOAD_ABANDONED,
  PROCESSING_ERROR_CODES.FILE_TOO_LARGE,
];

/**
 * S3 error names returned when CompleteMultipartUpload rejects the part list
 * the client sent (missing part, wrong ETag, bad order, undersized part).
 */
export const UPLOAD_COMPLETION_REJECTIONS: readonly string[] = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
  'NoSuchUpload',
];
