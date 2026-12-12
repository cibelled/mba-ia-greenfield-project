---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1185.0 (latest on npm 2026-12-04; not yet installed)"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-04T21:30:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1185.0 (latest on npm 2026-12-04; not yet installed)"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-04T21:30:00-03:00"
  "@nestjs/bullmq":
    version: "^12.0.2 (latest on npm 2026-12-04; peer @nestjs/common|core ^10||^11||^12, bullmq ^3–^6; not yet installed)"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-04T21:30:00-03:00"
  "bullmq":
    version: "^6.7.12 (latest on npm 2026-12-04; not yet installed)"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-04T21:30:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-04T21:24:35.847-03:00"
---

# Library References — phase-03-videos

Distilled from Context7 for the surfaces the phase-03 TDs use. Versions are the npm `latest` at fetch time; pin them when installing in `nestjs-project/`.

### @aws-sdk/client-s3

Used by: phase-03-videos/TD-01, TD-04, TD-09 (and TD-05/TD-12 sweeper).

- **Client for MinIO (dev) / S3 (prod):** `new S3Client({ endpoint, region, credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true })`. `forcePathStyle` is the v3 name of v2's `s3ForcePathStyle`; MinIO needs `true` (bucket in the URL path). `endpoint` accepts a URL string, which overrides the rule-based endpoint resolution.
- **Two clients, two endpoints (TD-01):** one client on the internal Compose host (`http://minio:9000`) for server-side calls; a second client on the browser-reachable endpoint used **only** to presign, since SigV4 signs the host.
- **Multipart commands:** `CreateMultipartUploadCommand` → returns `UploadId`. `UploadPartCommand` (presigned for the browser). `ListPartsCommand` (resume: which parts already landed). `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } })` — `Parts` must carry `{ PartNumber, ETag }` sorted ascending by `PartNumber` (1–10,000); wrong order → 400 `InvalidPartOrder`. `AbortMultipartUploadCommand({ Bucket, Key, UploadId })` for the sweeper.
- **ETag + CORS:** the browser must read each part's `ETag` response header. Bucket CORS must expose `ETag`; otherwise the SDK's own uploader fails with "Missing Bucket CORS configuration for ETag header?".
- **Checksums:** recent v3 defaults to `requestChecksumCalculation: "WHEN_SUPPORTED"` (CRC32 added automatically). Set `requestChecksumCalculation: "WHEN_REQUIRED"` on the presigning client so presigned `UploadPart` URLs don't require checksum headers the browser can't compute. For presigned `GetObject` used by `<video>`/`<img>`, set `responseChecksumValidation: "WHEN_REQUIRED"` so `x-amz-checksum-mode=ENABLED` isn't hoisted into the URL.
- **Other calls in scope:** `HeadObjectCommand` (TD-08 real-size check at complete), `GetObjectCommand` with `ResponseContentDisposition: 'attachment; filename="..."'` (TD-09 download), `PutObjectCommand` (worker writes `processed.mp4` / `thumbnail.jpg`), `DeleteObject(s)Command` (sweeper cleanup of `videos/{id}/`).

### @aws-sdk/s3-request-presigner

Used by: phase-03-videos/TD-04 (part uploads), TD-09 (stream/thumbnail/download GETs).

- `getSignedUrl(client, command, { expiresIn })` — `expiresIn` in seconds, default 900. Works with any command, e.g. `new UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` or `new GetObjectCommand({ Bucket, Key, ResponseContentDisposition })`.
- Presigning runs the client's full middleware stack, so the client's checksum settings (see above) decide which `x-amz-*` headers end up in the URL.
- To force specific `x-amz-*` headers to be signed and required on the request, pass them in `unhoistableHeaders: new Set([...])`. Not needed for the phase's flows.

### @nestjs/bullmq

Used by: phase-03-videos/TD-02, TD-03, TD-12.

- **Root config:** `BullModule.forRootAsync({ imports: [ConfigModule], inject: [...], useFactory: (...) => ({ connection: { host, port } }) })`. Following the project convention, inject a namespaced `registerAs` config via `ConfigType<typeof queueConfig>` / `@Inject(queueConfig.KEY)` instead of a raw `ConfigService`. Options extend BullMQ `QueueOptions` (`connection`, `prefix`, `defaultJobOptions`).
- **Queue registration:** `BullModule.registerQueue({ name: 'video-processing' })`. The name must match `@InjectQueue(name)` and `@Processor(name)`.
- **Producer:** `constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}` then `queue.add(name, data, opts)`.
- **Consumer:** `@Processor('video-processing') export class VideoProcessor extends WorkerHost { async process(job: Job<...>) { ... } }`. The return value is stored on the job.
- **Worker events:** `@OnWorkerEvent('failed' | 'completed' | 'active')` methods inside the `@Processor` class (TD-12: persist `failed` + error fields on definitive failure).
- **Separate worker process (TD-03):** `NestFactory.createApplicationContext(WorkerModule)` + `app.enableShutdownHooks()` runs the processors without an HTTP server.
- **Peer compatibility:** v12.0.2 accepts `@nestjs/common`/`@nestjs/core` ^10 || ^11 || ^12 and `bullmq` ^3–^6, so it works with the installed NestJS 11. A pluggable `backendFactory` (bullmq ≥ 6) exists but is unused (TD-02 = Redis).

### bullmq

Used by: phase-03-videos/TD-02, TD-12.

- **Retry (TD-12):** `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 30_000 } })`. The wait before each retry is `2^(attempts-1) × delay`. Without `attempts` a failed job is not retried; without `backoff` it is retried immediately.
- **Permanent failures:** `throw new UnrecoverableError('...')` from the processor moves the job straight to `failed`, ignoring `attempts`.
- **Deduplication (TD-12):** `jobId` option; adding a job whose `jobId` already exists in the queue is ignored. Custom ids must not contain `:` and must not be all digits (UUIDs are fine).
- **Long-running jobs:** worker `lockDuration` (default 30 s) guards against two workers taking the same job. Locks are auto-renewed while the processor runs; a crashed worker's job becomes stalled and is retried (counts toward `attempts`). Raise `lockDuration` if transcodes can block the event loop.
- **Graceful shutdown:** `await worker.close()` waits for active jobs (no built-in timeout). Jobs longer than the container's stop grace period may still stall.
