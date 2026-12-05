---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-04T21:26:24.574-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-04T21:26:52.595-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-04T21:24:35.847-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-01T20:56:49.467-03:00"
  docs/decisions/technical-decisions-next-frontend-openapi-typing.md: "2026-12-01T20:56:49.464-03:00"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-12-01T20:56:49.460-03:00"
  docs/decisions/technical-decisions-next-frontend-msw-foundation.md: "2026-12-01T20:56:49.463-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the video upload and processing pipeline: an S3-compatible storage service (MinIO in dev) and a background processing queue, resumable uploads of up to 10GB without impacting the API, automatic pre-registration of the video as a draft when the upload starts, automatic post-upload processing (duration and metadata extraction plus thumbnail generation from a video frame), a unique short URL per video, streaming playback without a full download, and video download by the user.

---

## Step Implementations

<!-- SIs will be written in Phase B -->

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated (internal only — never exposed in URLs, per videos/TD-06) |
| public_id | varchar(11) | unique, not null — random base64url, generated at pre-registration; retry on unique violation (videos/TD-06) |
| channel_id | uuid | FK → `channels.id`, not null — owner channel |
| status | enum `video_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` (videos/TD-12, Decision C) |
| original_filename | varchar(255) | not null — filename declared at initiate |
| mime_type | varchar(64) | not null — declared MIME, validated against the TD-08 allowlist |
| declared_size | bigint | not null — bytes declared at initiate, ≤ 10 GiB (videos/TD-08) |
| upload_id | varchar(255) | nullable — S3 multipart `UploadId`; set at initiate, cleared after complete or abort (videos/TD-04, TD-05) |
| duration | numeric(10,3) | nullable — seconds; set on `processing → ready` (videos/TD-12 revision) |
| width | integer | nullable — set on `processing → ready` |
| height | integer | nullable — set on `processing → ready` |
| video_codec | varchar(32) | nullable — set on `processing → ready` |
| audio_codec | varchar(32) | nullable — null also for videos without audio |
| file_size | bigint | nullable — bytes of the processed file; set on `processing → ready` |
| container | varchar(64) | nullable — format name; set on `processing → ready` |
| processing_error_code | varchar(64) | nullable — set only on definitive failure (videos/TD-12) |
| processing_error_message | text | nullable — short human-readable detail, no stack traces (videos/TD-12) |
| processing_failed_at | timestamptz | nullable (videos/TD-12) |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), updated on change |

**Relations:** `Channel` has many `Video` (one-to-many via `channel_id`); ownership is resolved as `video.channel.user_id = <authenticated user id>`.
**Indexes:** unique on `public_id`; index on `channel_id`; index on (`status`, `created_at`) for the abandoned-upload sweeper (videos/TD-12).
**Object storage keys (not columns, derived from `id`, per videos/TD-01):** `videos/{id}/original`, `videos/{id}/processed.mp4`, `videos/{id}/thumbnail.jpg` in a single bucket.

### API Contracts

All endpoints require a valid access token (global JWT guard, no `@Public()`), resolve the video by `public_id`, and are owner-scoped (videos/TD-09 revision). Errors use the inherited `{ statusCode, error, message }` envelope (phase-02-auth/TD-07).

#### POST /videos (SI-03.5)

Pre-registers the video as `draft` and initiates the S3 multipart upload (videos/TD-05, TD-04).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer {access_token}

**Request body:**
- filename: string, required — 1–255 characters
- mime_type: string, required — one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` (videos/TD-08)
- size: integer, required — bytes, 1 to 10737418240 (10 GiB) (videos/TD-08)

**Response 201:**
- public_id: string (11 chars)
- status: `"draft"`
- upload_id: string
- part_size: integer — bytes per part (config, default 67108864 = 64 MiB)
- part_count: integer — `ceil(size / part_size)`

**Error responses:**
- 400 VALIDATION_ERROR: body fails schema validation (missing field, MIME outside the allowlist, size outside 1..10 GiB)
- 401 INVALID_TOKEN: missing/invalid access token

---

#### POST /videos/:publicId/upload/parts (SI-03.5)

Issues presigned `UploadPart` URLs signed with the browser-reachable storage endpoint (videos/TD-01, TD-04).

**Request body:**
- part_numbers: integer[], required — 1–100 entries, each 1..`part_count`

**Response 200:**
- parts: `[{ part_number: integer, url: string }]`
- expires_in: integer — seconds (config, default 3600)

**Error responses:**
- 400 VALIDATION_ERROR: invalid `part_numbers`
- 404 VIDEO_NOT_FOUND: no video with this `public_id` owned by the caller
- 409 VIDEO_NOT_IN_DRAFT: video is no longer accepting parts

---

#### GET /videos/:publicId/upload/parts (SI-03.5)

Lists parts already stored (`ListParts`) so the client can resume (videos/TD-04).

**Response 200:**
- parts: `[{ part_number: integer, etag: string, size: integer }]`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_IN_DRAFT

---

#### POST /videos/:publicId/upload/complete (SI-03.5)

Completes the multipart upload, checks the real size with `HeadObject`, moves `draft → processing` and enqueues processing (videos/TD-05, TD-08, TD-12).

**Request body:**
- parts: `[{ part_number: integer, etag: string }]`, required — 1..10000 entries (server sorts ascending by `part_number` before `CompleteMultipartUpload`)

**Response 200:**
- public_id: string
- status: `"processing"`

**Error responses:**
- 400 VALIDATION_ERROR: invalid `parts`
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_IN_DRAFT: already completed (idempotent re-call does not enqueue a second job — `jobId = videoId`)
- 413 FILE_TOO_LARGE: stored object exceeds 10 GiB (object deleted, video moved to `failed`)
- 422 UPLOAD_COMPLETION_FAILED: storage rejected the part list (missing part or wrong ETag); the upload stays in `draft` so the client can retry

---

#### GET /videos/:publicId (SI-03.8)

Returns status and metadata.

**Response 200:**
- public_id: string
- status: `"draft" | "processing" | "ready" | "failed"`
- original_filename: string
- duration: number | null
- width: integer | null
- height: integer | null
- video_codec: string | null
- audio_codec: string | null
- file_size: integer | null
- container: string | null
- processing_error_code: string | null
- processing_error_message: string | null
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND

---

#### GET /videos/:publicId/media (SI-03.8)

Issues short-lived presigned GET URLs for streaming (HTTP Range), thumbnail and download (videos/TD-09, TD-07).

**Response 200:**
- stream_url: string — presigned GET of `videos/{id}/processed.mp4`
- thumbnail_url: string — presigned GET of `videos/{id}/thumbnail.jpg`
- download_url: string — presigned GET of `processed.mp4` with `ResponseContentDisposition: attachment; filename="{original_filename base}.mp4"`
- expires_in: integer — seconds (config, default 3600)

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_READY: status is not `ready`

---

#### POST /videos/:publicId/reprocess (SI-03.8)

Re-runs processing for a video that failed during processing (videos/TD-12 transition `failed → processing`).

**Response 202:**
- public_id: string
- status: `"processing"`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_REPROCESSABLE: status is not `failed`, or `processing_error_code` is `UPLOAD_ABANDONED` (no original to reprocess)

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| POST /videos | ✗ (401) | ✓ (creates in own channel) | ✓ |
| POST /videos/:publicId/upload/parts | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/upload/parts | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/:publicId/upload/complete | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/media | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/:publicId/reprocess | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |

Non-owners get 404 (not 403) so a `public_id` never confirms another user's video exists. Public/anonymous access is out of this phase (videos/TD-09 revision → Phases 04/05).

### Error Catalog

HTTP errors (inherited envelope `{ statusCode, error, message }`, phase-02-auth/TD-07; thrown as domain exceptions, mapped by `DomainExceptionFilter`):

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | `public_id` does not exist or the video belongs to another channel |
| VIDEO_NOT_IN_DRAFT | 409 | Part presign, part listing or complete called when status ≠ `draft` |
| VIDEO_NOT_READY | 409 | Media URLs requested while status ≠ `ready` |
| VIDEO_NOT_REPROCESSABLE | 409 | Reprocess requested while status ≠ `failed`, or failure was `UPLOAD_ABANDONED` |
| FILE_TOO_LARGE | 413 | `HeadObject` at complete reports more than 10 GiB (videos/TD-08) |
| UPLOAD_COMPLETION_FAILED | 422 | `CompleteMultipartUpload` rejected the part list (missing part / ETag mismatch) |
| VALIDATION_ERROR | 400 | Request DTO validation failure (existing `ValidationExceptionFilter`) |

Processing error codes (persisted in `processing_error_code` on definitive failure and exposed by `GET /videos/:publicId`; not HTTP errors — videos/TD-12):

| processing_error_code | Set by | Trigger | Retried? |
|-----------------------|--------|---------|----------|
| NO_VIDEO_STREAM | Worker | ffprobe finds no video stream | No — `UnrecoverableError` |
| PROBE_FAILED | Worker | ffprobe cannot read the file (corrupt/unsupported) | No — `UnrecoverableError` |
| TRANSCODE_FAILED | Worker | ffmpeg remux/transcode exits non-zero | Yes, until attempts exhausted |
| THUMBNAIL_FAILED | Worker | ffmpeg frame extraction exits non-zero | Yes, until attempts exhausted |
| STORAGE_UNAVAILABLE | Worker | Storage read/write fails (timeout/network) | Yes, until attempts exhausted |
| UPLOAD_ABANDONED | Sweeper | `draft` row older than the upload TTL without "complete" | n/a |

### Events/Messages

#### video-processing → process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` on `POST /videos/:publicId/upload/complete` and `POST /videos/:publicId/reprocess` (per `videos/TD-05`, `videos/TD-12`)
**Consumer:** `VideoProcessor` (`@Processor('video-processing')`, `WorkerHost`) running in the `video-worker` container (per `videos/TD-02`, `videos/TD-03`)
**Trigger:** the video moved `draft → processing` (upload completed) or `failed → processing` (reprocess)
**Job options:** `jobId = videoId`; `attempts: 3`; `backoff: { type: 'exponential', delay: 30_000 }` (per `videos/TD-12`)
**Processing steps:** ffprobe → (remux with `-movflags +faststart` if already H.264/AAC MP4, else transcode to H.264/AAC MP4) → write `processed.mp4` → extract thumbnail at 10% of duration (min 1 s; first frame if shorter than 1 s), JPEG 1280 px wide → write `thumbnail.jpg` → persist metadata and `status = ready` (per `videos/TD-07`, `videos/TD-10`, `videos/TD-12`)
**Delivery semantics:** at-least-once (BullMQ); made effectively-once by `jobId` dedup, deterministic output keys and conditional `UPDATE … WHERE status = 'processing'` (per `videos/TD-12`)

#### video-maintenance → sweep-abandoned-uploads

**Payload:**

```json
{}
```

**Producer:** BullMQ repeatable job registered by the worker at startup (hourly) (per `videos/TD-12`, `videos/TD-02`)
**Consumer:** `AbandonedUploadSweeper` in the `video-worker` container
**Trigger:** schedule; selects `status = 'draft'` rows with `created_at` older than the upload TTL (config, default 24 h)
**Effect per row:** `AbortMultipartUpload` (if `upload_id`), delete objects under `videos/{id}/`, set `status = failed`, `processing_error_code = UPLOAD_ABANDONED`, `processing_failed_at = now()`; row kept (per `videos/TD-12`)
**Delivery semantics:** at-least-once; idempotent (conditional `WHERE status = 'draft'`, abort/delete tolerate missing upload/objects)

---

<!-- phase-a-complete -->

## Dependency Map

<!-- Dep Map will be written in Phase B -->

---

## Deliverables

<!-- Deliverables will be written in Phase B -->
