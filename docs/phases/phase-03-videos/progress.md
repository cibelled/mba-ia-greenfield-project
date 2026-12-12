# phase-03-videos — Progress

**Status:** completed
**SIs:** 18/18 completed

### SI-03.1 — Infra: MinIO, Redis, configuração e dependências
- **Status:** completed
- **Tests:** 10 passing (`src/config/env.validation.integration-spec.ts`); tsc ok; eslint ok
- **Observations:**
  - **MinIO image:** no official MinIO tag is pullable anymore (`minio/minio` and `quay.io/minio/minio`, including pinned RELEASE tags, all return not found). Used the maintained community build `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` and `pgsty/mc:RELEASE.2026-11-12T00-00-00Z`, the fallback phase-03-videos/TD-01 anticipates.
  - **CORS:** configured with the server env `MINIO_API_CORS_ALLOW_ORIGIN` (origin `http://localhost:3001`) instead of a per-bucket `mc` command. Verified: the preflight `OPTIONS` returns `Access-Control-Allow-Origin: http://localhost:3001`, and responses expose `Etag`, `Accept-Ranges` and `Content-Range`.
  - **Console port:** the MinIO console port 9001 is not published, because Windows rejects binding it (reserved port range). Only the S3 API on 9000 is exposed.
  - **Env keys:** the API reads `.env` through `ConfigModule` from the bind mount, so the new keys went to `.env.example`, the local `.env` and the Joi schema. They were not added as Compose `environment` entries; Compose only interpolates the MinIO credentials from the same `.env`.
  - **Library versions:** npm resolved `@aws-sdk/client-s3`/`s3-request-presigner` `^3.1187.0` and `bullmq` `^6.7.13`, newer patches within the ranges recorded in `library-refs.md`.

### SI-03.2 — StorageModule (clientes S3 e operações de objeto)
- **Status:** completed
- **Tests:** 10 passing (`storage.module.spec.ts`, `video-storage-keys.spec.ts`, `storage.service.integration-spec.ts` against real MinIO); tsc ok; eslint ok
- **Observations:**
  - **`uploadFile` instead of `putObject`:** the plan's `putObject` (stream) became `uploadFile(key, filePath, contentType)`. S3 caps a single `PutObject` at 5 GB, and a processed MP4 from a 10 GB upload can exceed that, so files larger than one part go through multipart with the same part size used for browser uploads.
  - **Network-level test checks:** the public endpoint (`localhost:9000`) is unreachable from inside the `nestjs-api` container. The integration test asserts the public host on presigned URLs with the real config, and runs the network-level checks (presigned PUT without checksum headers, `206` on Range, `Content-Disposition` override) through a second instance whose `publicEndpoint` points to the internal host.
  - **Client shutdown:** both `S3Client`s are destroyed in `onModuleDestroy`, so Jest and the worker shut down cleanly.

### SI-03.3 — Entidade Video, migration e gerador de public_id
- **Status:** completed
- **Tests:** 121 passing across 18 suites (this SI's `video.entity.integration-spec.ts`, `public-id.util.spec.ts`, `videos.module.spec.ts`, `migrations.integration-spec.ts`, plus every auth/channels/users suite whose entity arrays were touched); tsc ok; eslint ok
- **Observations:**
  - **Numeric columns:** `bigint` (`declared_size`, `file_size`) and `numeric(10,3)` (`duration`) use a value transformer that converts the pg driver's strings to `number`, since sizes up to 10 GiB fit `Number.MAX_SAFE_INTEGER`. A test round-trips 10 GiB, 3.04 and 123456.
  - **Test entity arrays:** adding `Channel.videos` requires `Video` in every test DataSource that loads `Channel`, so the `ALL_ENTITIES` array was extended in 10 existing test files. The arrays stay duplicated per file as before; centralizing them is a possible follow-up.
  - **Migration test:** `migrations.integration-spec.ts` now expects 3 migrations, and its revert test checks that undoing the last one (`CreateVideos`) drops `videos` and `video_status_enum`. It previously checked the token tables.
  - **Timestamps:** `created_at`/`updated_at` use `timestamptz` per the Data Model, while earlier entities use plain `timestamp`.

### SI-03.4 — QueueModule e produtor de processamento
- **Status:** completed
- **Tests:** 6 passing (`queue.module.spec.ts`, `video-processing.producer.integration-spec.ts` against real Redis); tsc ok; eslint ok
- **Observations:**
  - **`@nestjs/bullmq` pinned to `^11.0.5` instead of `^12.0.2`:** 12.x (and its `@nestjs/bull-shared`) is published as ESM only (`"type": "module"`), and the project's CommonJS Jest/ts-jest setup cannot load it ("Unexpected token 'export'"). 11.0.5 is CommonJS and its peers accept `@nestjs/common`/`core` ^11 and `bullmq` ^6, so no Jest config change was needed. `library-refs.md` still lists ^12.0.2; the API surface used (`forRootAsync`, `registerQueue`, `@InjectQueue`, `@Processor`/`WorkerHost`) is the same.
  - **`ioredis@^5.11.1` added:** bullmq 6 makes `ioredis` an optional peer (`>=5.0.0`) and does not install it, failing at runtime with "BullMQ could not load the optional 'ioredis' package". It is the Redis client TD-02 (BullMQ on Redis) assumes, and the NestJS queues guide installs it alongside bullmq.
  - **Queue isolation in tests:** the producer uses the fixed queue name, so the integration test empties the queue with `obliterate` before each test and after the suite instead of using a per-suite queue name. This is safe because integration suites run `--runInBand`.
  - **Job retention:** jobs use `removeOnComplete: true`, and failed jobs are kept so the failure stays inspectable. `removeFailedJob` frees the `jobId` before a reprocess.

### SI-03.5 — VideosService: pré-cadastro e ciclo do upload
- **Status:** completed
- **Tests:** 23 passing in this SI's suites (`videos.service.spec.ts`, `videos.service.integration-spec.ts` against real DB + MinIO + Redis, updated `videos.module.spec.ts`); full suite 196 unit/integration + 52 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **`public_id` retry without SAVEPOINT:** each attempt is a standalone `INSERT` with no surrounding transaction, so a unique violation leaves no aborted transaction to roll back. The SAVEPOINT pattern in `typeorm-queries.md` applies to retries inside a transaction, which this flow does not need.
  - **Channel lookup:** `initiate` resolves the caller's channel through a new `ChannelsService.findByUserId` (`findOneByOrFail`; every user gets a channel at registration), so `VideosService` does not query the `channels` table directly.
  - **Shared pg helper:** `isPgUniqueViolationOnColumn` moved from `channels.service.ts` to `src/database/pg-errors.ts` so channels and videos share it. Behavior unchanged; the channels suites still pass.
  - **Video id generated in the service:** `initiate` generates the UUID before `CreateMultipartUpload`, because the key `videos/{id}/original` derives from it. If the insert fails, the multipart upload is aborted before rethrowing.
  - **Storage rejection mapping:** `UPLOAD_COMPLETION_FAILED` is raised for the S3 error names `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall` and `NoSuchUpload`; other storage errors propagate. The integration test confirms MinIO answers a wrong ETag with one of them.
  - **10 GiB check:** covered by the unit test only, since a 10 GiB object cannot be uploaded in a test. The integration test covers the happy path, the duplicate complete and the wrong ETag.
  - **Part number cap:** the service does not check `part_numbers` against `part_count`; no spec requires it, and an invalid part list is rejected at complete.

### SI-03.6 — Endpoint POST /videos
- **Status:** completed
- **Tests:** 4 passing (`test/videos-initiate.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-initiate.plan.md`); full suite 196 unit/integration + 56 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Shared e2e helper:** `test/helpers/e2e-app.ts` provides `createE2eApp` (AppModule plus the `main.ts` globals), `clearThrottler` and `registerConfirmAndLogin`, for reuse by the remaining video e2e specs. `auth.e2e-spec.ts` keeps its own copy; switching it over is a separate refactor.
  - **Storage cleanup in e2e:** the spec aborts the multipart uploads of draft rows before wiping tables, so repeated runs do not leave open uploads in MinIO.
  - **Allowlist constant:** the MIME allowlist lives in `videos.constants.ts` (`ALLOWED_VIDEO_MIME_TYPES`) next to `MAX_VIDEO_SIZE_BYTES`; the DTO and later code read both from there.
  - **Response schema:** the 201 body is documented with an inline `schema`, matching the `auth.controller.ts` convention; `@ApiBearerAuth` sits on the controller class since every videos route is authenticated.

### SI-03.7 — Endpoint POST /videos/:publicId/upload/parts
- **Status:** completed
- **Tests:** 4 passing (`test/videos-upload-parts-presign.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-upload-parts-presign.plan.md`); full suite 196 unit/integration + 60 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Part number upper bound:** besides the 1–100 entries the contract requires, each part number is capped at 10000 (S3's multipart limit, `MAX_UPLOAD_PART_NUMBER`), so out-of-range numbers fail as `VALIDATION_ERROR` instead of reaching storage. The cap is not tied to the video's `part_count`, as noted in SI-03.5.
  - **Video e2e helpers:** `test/helpers/videos.ts` holds `initiateDraft` (creates a draft through `POST /videos`) and `abortOpenUploads`; `videos-initiate.e2e-spec.ts` now uses the shared `abortOpenUploads` instead of its local copy.

### SI-03.8 — Endpoint GET /videos/:publicId/upload/parts
- **Status:** completed
- **Tests:** 3 passing (`test/videos-upload-parts-list.e2e-spec.ts`, scenarios 1.1–1.3 of `specs/videos-upload-parts-list.plan.md`); full suite 196 unit/integration + 63 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Reachable storage in e2e:** specs that PUT to presigned URLs themselves boot the app with `createE2eApp({ reachableStorage: true })`, which presigns against the internal MinIO host. The public endpoint is unreachable from inside the container, and a signed URL's host cannot be rewritten afterwards because SigV4 signs it. The presign spec still boots without the option, so it keeps asserting the public host.
  - **`uploadPart` helper:** added to `test/helpers/videos.ts`; it presigns one part through the API and PUTs the bytes as the browser would, returning the storage ETag. The complete spec (SI-03.9) reuses it.

### SI-03.9 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** completed
- **Tests:** 4 passing (`test/videos-upload-complete.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-upload-complete.plan.md`); full suite 196 unit/integration + 67 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Storage cleanup helper:** `abortOpenUploads` became `cleanVideoStorage`, which also deletes the objects of every video row (`deletePrefix`), since completed uploads now leave `videos/{id}/original` in MinIO. The three earlier video e2e specs use the new name.
  - **Queue isolation:** the spec obliterates the `video-processing` queue before each test and after the suite. No worker consumes it yet (SI-03.11), so enqueued jobs stay `waiting`, which is what the single-job assertions read. Once the `video-worker` container exists, a running worker could consume these jobs during the e2e run; revisit when SI-03.11 lands. Resolved by the test queue prefix (see SI-03.11).
  - **Swagger:** the handler also documents 413 (`FILE_TOO_LARGE`) and 422 (`UPLOAD_COMPLETION_FAILED`). 413 has no e2e scenario, since a 10 GiB object cannot be uploaded in a test; the unit test of `VideosService.complete` covers it.

### SI-03.10 — FfmpegService (wrapper tipado de ffprobe/ffmpeg)
- **Status:** completed
- **Tests:** 26 passing (`process-runner.spec.ts`, `ffmpeg.service.spec.ts`, `ffmpeg.service.integration-spec.ts` with the real binaries on clips generated at runtime by `ffmpeg -f lavfi`); full suite 222 unit/integration + 67 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **ffmpeg in the image:** `Dockerfile.dev` installs Debian's `ffmpeg` package, which is 5.1 (the `node:25.6.0-slim` base is Debian 12) and includes `libx264`, `libvpx-vp9`, `libopus` and the native `aac` encoder. The `nestjs-api` image was rebuilt and the container recreated; `node_modules` lives in the bind mount, so nothing was lost.
  - **Where the exit-code test lives:** `ProcessRunner` is an injectable provider, so `FfmpegService`'s unit test mocks the runner, and the spawn-mocked tests (exit code ≠ 0, timeout with `SIGKILL`, `ENOENT` at spawn) are in `process-runner.spec.ts` instead of `ffmpeg.service.spec.ts` as the plan's table lists.
  - **`MediaModule` not created yet:** SI-03.11 creates it (the plan names it there, imported by `WorkerModule`). Until then the tests wire `FfmpegService` and `ProcessRunner` directly in the testing module.
  - **Remux rule:** remux (`-c copy`) applies when `format_name` lists `mp4` (QuickTime `.mov` reports the same list), the video is `h264`, and the audio is `aac` or absent. Everything else is transcoded with `libx264 -preset veryfast -crf 23 -pix_fmt yuv420p` (dimensions rounded down to even) and AAC 128k. Only the first video stream and the first audio stream (if any) are mapped, because the MP4 muxer may reject subtitle, data or timecode tracks.
  - **Probe details:** cover art in audio files (`disposition.attached_pic`) does not count as a video stream. `duration` falls back to the video stream's duration when the format reports none. Output with no `format_name` throws, which SI-03.12 maps to `PROBE_FAILED`.
  - **"Without re-encoding" proof:** the integration test compares an MD5 of the copied video packets before and after the remux, and checks the top-level box order (`moov` after `mdat` in the source, before it in the output).
  - **Thumbnail:** it is always scaled to 1280 px wide (`scale=1280:-2`), so smaller sources are upscaled, per the policy in TD-10. Because ffmpeg exits 0 when the seek lands past the last frame, the service checks that the output file exists and is non-empty.
  - **Timeouts:** probe 60 s, thumbnail 2 min, normalize 4 h (`MEDIA_TIMEOUTS_MS`). Only the last 16 KB of stderr are kept.

### SI-03.11 — Infra: entrypoint e container do video-worker
- **Status:** completed
- **Tests:** 2 passing (`src/worker.module.integration-spec.ts`); full suite 224 unit/integration + 67 e2e passing; tsc ok; lint ok. Acceptance checked by hand: `docker compose up -d video-worker` runs with no published port, the log shows "Video worker started and connected to Redis", and `docker compose stop video-worker` logs "Video worker stopped (SIGTERM)" and exits with code 0, with no stack trace.
- **Observations:**
  - **Dev script does not use `nest start --watch`:** with the CLI runner, the process tree was `npm → sh → nest CLI → sh → node`. The Nest CLI kills its child only in a `process.on('exit')` handler, which Node skips when the CLI itself dies from SIGTERM. So `docker compose stop` orphaned the app, it was SIGKILLed without running shutdown hooks, and the container exited with code 1. `start:worker:dev` is now `tsc -p tsconfig.worker.json && (tsc … --watch &) && exec node --watch --enable-source-maps dist-worker/main.worker`. `exec` makes `node --watch` the direct child of npm, and `node --watch` forwards SIGTERM to the app and waits for it to exit.
  - **Separate output dir:** the worker compiles to `dist-worker/` through `tsconfig.worker.json`, which is limited to the `src/main.worker.ts` import graph. This keeps it from overwriting the API's `dist/`, which `nest build`'s `deleteOutDir` wipes on every API build, on the shared bind mount. It also cut the cold start on the Windows bind mount from about 4 min (full project) to about 70 s. `dist-worker` is git-ignored and excluded from `tsconfig.json`/`tsconfig.build.json`. `nest build` still emits `dist/main.worker.js`, which `start:worker` runs.
  - **Worker starts with the stack; tests isolated by queue prefix (revised after the phase):** the first version put `video-worker` behind `profiles: ["worker"]` and told agents to stop it before the suites. The acceptance criteria require queue, worker and storage to come up together, so the profile was removed: `docker compose up -d` starts the worker. To keep it from consuming test jobs (the SI-03.9 concern), the BullMQ `prefix` is now configurable (`QUEUE_PREFIX`, default `bull`, passed in `BullModule.forRootAsync`, so queues, `@Processor` workers and job schedulers inherit it; checked with context7 and in the installed `@nestjs/bullmq` explorer). Both Jest configs load `test/setup-queue-isolation.ts` after `dotenv/config`, which forces `TEST_QUEUE_PREFIX` (`streamtube-test`). The worker no longer needs to be stopped. Proof: the full suite ran with the worker up and passed, and the worker log showed no job from the suites.
  - **Shared root modules:** `configRootModule(load)` (`src/config/config-root.ts`) and `typeOrmRootModule(entities)` (`src/database/typeorm-root.ts`) replace the inline `ConfigModule.forRoot`/`TypeOrmModule.forRootAsync` in `AppModule`, so the API and the worker do not duplicate the env validation and connection options. `AppModule`'s behavior is unchanged; the full e2e suite passes.
  - **Relation targets in the worker:** the worker only needs the `Video` repository, but TypeORM needs the whole relation graph `Video → Channel → User` in its metadata. `Channel` and `User` are therefore passed as root `entities` rather than through `forFeature`, which would expose repositories the worker does not use or require importing their domain modules.
  - **`MediaModule`:** created here (`ProcessRunner` + `FfmpegService`, exporting `FfmpegService`).
  - **Shutdown log:** `WorkerModule` implements `onApplicationShutdown` and logs the signal. Nest calls it after every `onModuleDestroy`, so the line is the evidence that the hooks ran.
  - **Test suffix:** the plan names the test `worker.module.spec.ts`. It compiles the real module, which connects to Postgres and Redis, so it is `worker.module.integration-spec.ts` per the suffix rule in `nestjs-project/CLAUDE.md`.
  - **Second image:** `video-worker` has its own `build` with the same `Dockerfile.dev`, so Compose builds a second image from cached layers (`nestjs-project-video-worker`).

### SI-03.12 — VideoProcessor: pipeline de processamento e tratamento de falhas
- **Status:** completed
- **Tests:** 19 passing (`video.processor.spec.ts`; `video.processor.integration-spec.ts` against real DB + MinIO + Redis + ffmpeg, with the `WorkerModule` initialized so a real BullMQ worker consumes the queue); full suite 243 unit/integration + 67 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Final-failure rule checked in the installed bullmq:** `Job.moveToFailed` increments `attemptsMade` before the worker emits `failed`, so `attemptsMade >= opts.attempts` identifies the last attempt. `shouldRetryJob` treats any `instanceof UnrecoverableError` as permanent, so the `UnrecoverableVideoProcessingError` subclass (which carries the code) skips retries.
  - **Error classes carry the code:** each pipeline step is wrapped so its failure becomes a `VideoProcessingError` (retried) or an `UnrecoverableVideoProcessingError` (`PROBE_FAILED`, `NO_VIDEO_STREAM`) with the catalog code. The `failed` handler reads the code from the error object, which in-process workers receive unchanged.
  - **`PROCESSING_FAILED` added to the codes:** it is not in the Error Catalog. It covers failures outside the classified steps, such as the final DB update failing or a job stalling past the limit, so `processing_error_code` is never left null on a `failed` row. The catalog in `phase-03-videos.md` was not edited; flagged for review.
  - **No temporary paths in stored messages:** ffprobe errors quote the input path (`/tmp/video-…/original: Invalid data…`), and `processing_error_message` is exposed to the owner by the API. The worker's temporary directory is stripped from the message, which is one line of at most 500 characters with no stack.
  - **Metadata comes from the processed file:** after `normalize`, the processor probes `processed.mp4` and persists its `duration`/`width`/`height`/codecs/`container`, with `file_size` from that file's size. The served file is what the API describes. For a transcoded upload, the original's codecs (e.g. `vp9`) would describe a file nobody receives.
  - **Thumbnail from the processed file:** it is extracted from `processed.mp4`, which is H.264 with faststart, instead of from the original. The original is deleted from the temporary directory right after `normalize` to halve peak disk use for 10 GiB uploads.
  - **Coverage split:** the 3-attempt transient failure (with the video staying `processing` on intermediate attempts) is unit-tested. In the integration test, the job options' 30 s/60 s backoff would add about 90 s. The integration test covers ready with metadata and both objects, a re-run on a `ready` video leaving the row and objects untouched, a corrupt file failing with `PROBE_FAILED`, and an audio-only file failing with `NO_VIDEO_STREAM`, the last two after exactly one attempt.
  - **Probe failures are always permanent:** any ffprobe failure on the original (including a timeout) is `PROBE_FAILED` with no retry, as the plan states.

### SI-03.13 — VideosService: leitura, URLs de mídia e reprocesso
- **Status:** completed
- **Tests:** 48 passing in this SI's suites (`videos.service.spec.ts`, `content-disposition.util.spec.ts`, `videos.service.integration-spec.ts` against real DB + MinIO + Redis); full suite 269 unit/integration + 67 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **`FILE_TOO_LARGE` is also not reprocessable:** the plan blocks only `UPLOAD_ABANDONED`, on the grounds that there is no original to reprocess. `complete` (SI-03.5) also deletes the original when it records `FILE_TOO_LARGE`, so reprocessing it would fail three times with `STORAGE_UNAVAILABLE`. Both codes are in `NON_REPROCESSABLE_ERROR_CODES` and raise `VIDEO_NOT_REPROCESSABLE`. The contract text in `phase-03-videos.md` (and the SI-03.16 spec) mention only `UPLOAD_ABANDONED`; flagged for review.
  - **Download filename is sanitized:** `original_filename` is user input and goes into a response header. `attachmentDisposition` replaces the extension with `.mp4` and keeps a plain `filename="…"` when the name is safe ASCII, matching the contract. Otherwise it puts an ASCII fallback in `filename` (quotes, backslashes, control and non-ASCII characters replaced by `_`) and the real name in an RFC 5987 `filename*` (RFC 6266). A name with no usable base becomes `video.mp4`.
  - **Public host and Range checked over the network:** the media tests boot a second testing module with the real storage config, so URLs are signed for `localhost:9000`, the public endpoint. Since that host is unreachable from inside the container, `getSigned` sends the request to the internal MinIO host with the signed `Host` header, which is what SigV4 verifies. This proves the real public URLs answer `206` with 1024 bytes for `Range: bytes=0-1023` and carry the `Content-Disposition`, without rewriting a signed URL.
  - **`getOwned` returns a `Pick<Video, …>`:** the type lists only the contract fields, so the internal `id`, `channel_id` and `upload_id` cannot leak. Fields keep the entity's snake_case, which is the contract shape, so the SI-03.14 controller can return it as is.
  - **Reprocess with a stale failed job:** `removeFailedJob` runs before the conditional `failed → processing` update. The integration test asserts the new job under `jobId = videoId`; the removal of an existing failed job is covered by the producer's integration test (SI-03.4). A concurrent reprocess that loses the conditional update raises `VIDEO_NOT_REPROCESSABLE` without enqueueing.
  - **`UPLOAD_ABANDONED` added to `PROCESSING_ERROR_CODES`** now, since reprocess checks it. SI-03.17's sweeper writes it.

### SI-03.14 — Endpoint GET /videos/:publicId
- **Status:** completed
- **Tests:** 4 passing (`test/videos-get.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-get.plan.md`); full suite 269 unit/integration + 71 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **No mapping in the controller:** the handler returns `VideosService.getOwned`'s `VideoDetails` as is. Its fields are already the contract's snake_case, and the type excludes `id`, `channel_id` and `upload_id`. `created_at` is serialized as ISO-8601 by `JSON.stringify`.
  - **Swagger:** the 200 schema marks every metadata and error field `nullable` and lists all four statuses. 401 and 404 use the shared envelope.
  - **Arranged states:** `ready` and `failed` videos are inserted directly through the `Video` repository, as the spec states, because the processing pipeline is covered by the `VideoProcessor` integration test.

### SI-03.15 — Endpoint GET /videos/:publicId/media
- **Status:** completed
- **Tests:** 4 passing (`test/videos-media.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-media.plan.md`); full suite 269 unit/integration + 75 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Real requests on the public URLs:** the spec boots without `reachableStorage`, so URLs are signed for `STORAGE_PUBLIC_ENDPOINT` (checked with `startsWith`). The `206`/10 bytes on `Range: bytes=0-9` and the `Content-Disposition: attachment; filename="….mp4"` are verified with `getSigned`, which sends the request to the internal MinIO host with the signed `Host` header.
  - **Shared test helpers:** `getSigned` moved from `videos.service.integration-spec.ts` (SI-03.13) to `src/test/signed-request.ts`, so the integration and e2e suites share it. Row arrangement for worker-only states moved from `videos-get.e2e-spec.ts` to `arrangeVideo` in `test/helpers/videos.ts`, now used by both GET specs. Behavior unchanged; both suites still pass.

### SI-03.16 — Endpoint POST /videos/:publicId/reprocess
- **Status:** completed
- **Tests:** 4 passing (`test/videos-reprocess.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-reprocess.plan.md`); full suite 269 unit/integration + 79 e2e passing; tsc ok; eslint ok
- **Observations:**
  - **Swagger 409 names both non-reprocessable codes:** the 409 description lists `UPLOAD_ABANDONED` and `FILE_TOO_LARGE`, following the SI-03.13 decision that a `FILE_TOO_LARGE` video has no original to reprocess. The spec has no `FILE_TOO_LARGE` e2e scenario; the unit tests of `VideosService.reprocess` cover it.
  - **Queue isolation:** like the complete spec, this spec obliterates `video-processing` before each test and after the suite, so the single-job assertion holds. The suites use their own BullMQ prefix, so the running `video-worker` does not consume this queue (see SI-03.11).

### SI-03.17 — Sweeper de uploads abandonados
- **Status:** completed
- **Tests:** 9 passing (`abandoned-upload.sweeper.spec.ts`; `abandoned-upload.sweeper.integration-spec.ts` against real DB + MinIO + Redis with the `WorkerModule` initialized); full suite 278 unit/integration + 79 e2e passing; tsc ok; eslint ok. Acceptance checked by hand: with `docker compose up -d video-worker`, Redis holds the `sweep-abandoned-uploads` scheduler in `video-maintenance` (pattern `0 * * * *`, next run at the next full hour). Before the worker started, there was none.
- **Observations:**
  - **Scheduler API (context7, bullmq v6):** `queue.upsertJobScheduler(id, { pattern }, { name })`, called in the sweeper's `onApplicationBootstrap`. The upsert keeps a single schedule across worker restarts. The legacy `repeat` job option is gone in v6.
  - **Cron pattern instead of `every`:** an `every` scheduler produces its first job immediately, so every worker start, and every test that initializes the `WorkerModule`, would trigger a sweep. `0 * * * *` runs at minute 0 of each hour.
  - **Failure isolation:** a failure on one video is logged and the sweep continues with the others. The job then fails with a count, so the run shows up as failed while the rest still get cleaned. A run handles at most `SWEEP_BATCH_SIZE` (500) drafts, oldest first, and the remainder waits for the next hour.
  - **Idempotency:** `NoSuchUpload` on abort is ignored (already aborted by an earlier partial run), `deletePrefix` on an empty prefix is a no-op, and the update is conditional on `status = 'draft'`. Sweeping twice leaves the row unchanged, which the integration test asserts.
  - **`upload_id` cleared:** the abandoned row also gets `upload_id = null`, like the `FILE_TOO_LARGE` path in `complete`, since the upload no longer exists. The plan's action list does not mention it.
  - **Scheduler cleanup in tests:** both suites that initialize the `WorkerModule` (sweeper and processor integration) remove the scheduler in `afterAll`. With the test prefix, that is the test copy; the `video-worker`'s own scheduler is untouched.

### SI-03.18 — Contrato OpenAPI, sincronização do frontend e exceção de mídia no BFF
- **Status:** completed
- **Tests:** backend: `openapi-export.integration-spec.ts` (10, with a new test for all 7 video operations, each requiring `access-token`) and `swagger.e2e-spec.ts` (6, `/api/docs-json` exposes `/videos` and `/videos/{publicId}/media`). Full suite 279 unit/integration + 79 e2e passing; tsc ok; lint ok. Frontend: `tsc --noEmit` exit 0; `npm run lint` exit 0 (1 warning in the signup form, which this SI does not touch); Vitest 17 files / 67 tests passing with `--no-file-parallelism` (exit 0).
- **Observations:**
  - **Freshness check run locally:** `bash scripts/sync-openapi.sh` → `npm run openapi:types` → `git diff --exit-code` on `nestjs-project/openapi.json` and `next-frontend/lib/api/types.gen.ts` exits 0, and both `openapi.json` copies have the same hash. The CI workflow `.github/workflows/openapi-freshness.yml` that `next-frontend/CLAUDE.md` cites does not exist on any branch. The `task-next-frontend-openapi-typing` progress says it was created, but it was never committed. Restoring it is a separate task.
  - **`next-frontend/openapi.json` is git-ignored:** the plan says to commit it, and `next-frontend/CLAUDE.md` calls it the "committed local copy". However, `next-frontend/.gitignore` ignores `openapi.json`, a line added on purpose in commit `5d6949f` (the one that introduced the OpenAPI typing). That rule was left alone: the synced copy is identical locally, but only `types.gen.ts` and `nestjs-project/openapi.json` are committed. Flagged for the user to decide.
  - **Frontend dependencies installed:** `next-frontend/node_modules` was missing, so `openapi-typescript` was not found. `npm ci` was run in the `next-frontend` container, which follows the lockfile (no `package-lock.json` change) and writes `node_modules` to the git-ignored bind mount. `npm ci` reported audit advisories; they were not acted on.
  - **Vitest worker startup on the bind mount:** in two parallel runs, all test files that started passed (16/16 with 64 tests, then 14 files with 55 tests), but some fork workers failed to start ("Failed to start forks worker"), so Vitest exited 1. This is pool startup latency on the Windows bind mount, not a test failure: the serial run (`--no-file-parallelism`) passes all 17 files and 67 tests with exit 0.
  - **CLAUDE.md exception wording:** the "TBD" line was replaced by a section stating that only media bytes go browser ↔ storage through presigned URLs (part `PUT`s; `GET`s of stream/thumbnail/download). The presigned URLs themselves and every API call stay behind `app/api/**` Route Handlers, and no client-exposed backend URL is added. `.claude/rules/next-frontend-bff-api.md` ("No upstream calls from the browser") refers to the NestJS API and does not conflict, so it was not changed.
