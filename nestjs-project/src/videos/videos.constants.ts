/** Upload size cap (videos/TD-08): 10 GiB. */
export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 ** 3;

export const PUBLIC_ID_MAX_ATTEMPTS = 5;

/** Values persisted in `videos.processing_error_code` (videos/TD-12). */
export const PROCESSING_ERROR_CODES = {
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
} as const;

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
