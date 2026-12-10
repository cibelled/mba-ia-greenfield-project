export const MEDIA_BINARIES = {
  FFMPEG: 'ffmpeg',
  FFPROBE: 'ffprobe',
} as const;

// A normalize may transcode up to 10 GiB, so it gets hours; probe and the
// single-frame thumbnail only read a little of the file.
export const MEDIA_TIMEOUTS_MS = {
  PROBE: 60_000,
  NORMALIZE: 4 * 60 * 60_000,
  THUMBNAIL: 2 * 60_000,
} as const;

export const THUMBNAIL_POLICY = {
  WIDTH: 1280,
  OFFSET_RATIO: 0.1,
  MIN_OFFSET_SECONDS: 1,
} as const;
