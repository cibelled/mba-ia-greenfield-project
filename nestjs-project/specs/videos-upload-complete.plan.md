---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: nestjs-project/test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` closes the multipart upload with the client's part list, checks the stored size, moves the video from `draft` to `processing` and enqueues exactly one processing job (`jobId = videoId`). A rejected part list leaves the video in `draft` so the client can retry. Owner-only.

## Test Scenarios

### 1. Conclusão do upload

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared; the `video-processing` queue drained). `beforeEach` logs in an owner and a second confirmed user, creates a draft via `POST /videos`, and uploads part 1 (5 MiB buffer) through its presigned URL, keeping the returned `ETag`. Requires `db`, `minio`, `redis`.

#### 1.1. completes-and-moves-to-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete as the owner with body `{ "parts": [{ "part_number": 1, "etag": "<etag>" }] }`
    - expect: status 200
    - expect: body is `{ public_id: "<publicId>", status: "processing" }`
    - expect: the `videos` row has `status = 'processing'` and `upload_id` null
    - expect: the object `videos/{id}/original` exists in storage
    - expect: the `video-processing` queue holds one job with id equal to the video's internal `id`

#### 1.2. second-complete-conflicts-without-second-job

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Complete the upload once successfully (as in 1.1)
  2. Repeat POST /videos/{publicId}/upload/complete with the same body
    - expect: status 409
    - expect: body `error` is `"VIDEO_NOT_IN_DRAFT"`
    - expect: the `video-processing` queue still holds exactly one job for this video

#### 1.3. wrong-etag-fails-and-keeps-draft

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete as the owner with body `{ "parts": [{ "part_number": 1, "etag": "\"0000\"" }] }`
    - expect: status 422
    - expect: body `error` is `"UPLOAD_COMPLETION_FAILED"`
  2. POST /videos/{publicId}/upload/complete again with the correct `ETag`
    - expect: status 200 with `status: "processing"` (the video had stayed `draft`)

#### 1.4. non-owner-gets-not-found

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete as the second user with the correct part list
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`
    - expect: the video remains `draft` and no job is enqueued
