---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.16
target_file: nestjs-project/test/videos-reprocess.e2e-spec.ts
---

# POST /videos/:publicId/reprocess Test Plan

## Application Overview

`POST /videos/:publicId/reprocess` lets the owner send a video that failed during processing back to the queue (`failed → processing`), clearing the stored error and re-enqueuing with the same `jobId`. Videos that are not `failed`, or that failed because the upload was abandoned, cannot be reprocessed. Owner-only.

## Test Scenarios

### 1. Reprocessamento

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared; the `video-processing` queue drained). `beforeEach` logs in an owner and a second confirmed user. Videos are arranged by inserting rows through the `Video` repository. Requires `db`, `minio`, `redis`.

#### 1.1. failed-video-goes-back-to-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a `failed` video for the owner with `processing_error_code = 'TRANSCODE_FAILED'`, a message and `processing_failed_at`
  2. POST /videos/{publicId}/reprocess as the owner
    - expect: status 202
    - expect: body is `{ public_id: "<publicId>", status: "processing" }`
    - expect: the row has `status = 'processing'` and `processing_error_code`, `processing_error_message`, `processing_failed_at` null
    - expect: the `video-processing` queue holds one job with id equal to the video's internal `id`

#### 1.2. ready-video-not-reprocessable

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a `ready` video for the owner
  2. POST /videos/{publicId}/reprocess as the owner
    - expect: status 409
    - expect: body `error` is `"VIDEO_NOT_REPROCESSABLE"`

#### 1.3. abandoned-upload-not-reprocessable

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a `failed` video for the owner with `processing_error_code = 'UPLOAD_ABANDONED'`
  2. POST /videos/{publicId}/reprocess as the owner
    - expect: status 409
    - expect: body `error` is `"VIDEO_NOT_REPROCESSABLE"`
    - expect: no job is enqueued

#### 1.4. non-owner-gets-not-found

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/reprocess for the `TRANSCODE_FAILED` video as the second user
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`
    - expect: the video remains `failed`
