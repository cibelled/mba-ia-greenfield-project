// Server-side S3 client (Compose host) and presign client (browser-reachable
// host) — presigned URLs embed the host in the SigV4 signature (phase-03-videos/TD-01).
export const STORAGE_INTERNAL_CLIENT = Symbol('STORAGE_INTERNAL_CLIENT');
export const STORAGE_PRESIGN_CLIENT = Symbol('STORAGE_PRESIGN_CLIENT');

// S3 limits.
export const S3_MAX_DELETE_BATCH = 1000;
