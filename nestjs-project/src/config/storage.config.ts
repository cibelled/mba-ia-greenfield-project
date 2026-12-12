import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  // Server-side calls (API, worker) use the Compose service host.
  endpoint: process.env.STORAGE_ENDPOINT || 'http://minio:9000',
  // Presigned URLs embed the host in the signature, so they are signed
  // with the browser-reachable endpoint instead.
  publicEndpoint:
    process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKeyId: process.env.STORAGE_ACCESS_KEY_ID ?? '',
  secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY ?? '',
  bucket: process.env.STORAGE_BUCKET ?? '',
  forcePathStyle: true,
  presignTtlSeconds: parseInt(
    process.env.STORAGE_PRESIGN_TTL_SECONDS || '3600',
    10,
  ),
  partSizeBytes: parseInt(process.env.UPLOAD_PART_SIZE_BYTES || '67108864', 10),
  uploadTtlHours: parseInt(process.env.UPLOAD_TTL_HOURS || '24', 10),
}));
