// Single bucket, per-video prefixes (phase-03-videos/TD-01).
export const videoStorageKeys = {
  prefix: (videoId: string): string => `videos/${videoId}/`,
  original: (videoId: string): string => `videos/${videoId}/original`,
  processed: (videoId: string): string => `videos/${videoId}/processed.mp4`,
  thumbnail: (videoId: string): string => `videos/${videoId}/thumbnail.jpg`,
} as const;
