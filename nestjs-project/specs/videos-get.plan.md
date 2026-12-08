---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.14
target_file: nestjs-project/test/videos-get.e2e-spec.ts
---

# GET /videos/:publicId Test Plan

## Application Overview

`GET /videos/:publicId` shows the owner the video's position in the status cycle (`draft → processing → ready | failed`) together with the metadata extracted by processing, or the failure code and message. The internal `id` is never exposed. Owner-only.

## Test Scenarios

### 1. Status e metadados do vídeo

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared). `beforeEach` logs in an owner and a second confirmed user. Videos in `ready` / `failed` states are arranged by inserting rows directly through the `Video` repository (the processing pipeline is covered by the `VideoProcessor` integration tests, not by this HTTP spec). Requires `db`, `minio`, `redis`.

#### 1.1. fresh-draft-has-null-metadata

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Create a draft via POST /videos as the owner
  2. GET /videos/{publicId} as the owner
    - expect: status 200
    - expect: body `status` is `"draft"` and `original_filename` matches the declared filename
    - expect: `duration`, `width`, `height`, `video_codec`, `audio_codec`, `file_size`, `container`, `processing_error_code`, `processing_error_message` are all `null`

#### 1.2. ready-video-exposes-metadata

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a `ready` video for the owner with `duration = 3.04`, `width = 1280`, `height = 720`, `video_codec = 'h264'`, `audio_codec = 'aac'`, `file_size = 123456`, `container = 'mov,mp4,m4a,3gp,3g2,mj2'`
  2. GET /videos/{publicId} as the owner
    - expect: status 200
    - expect: body `status` is `"ready"` and every metadata field equals the arranged value

#### 1.3. failed-video-exposes-error

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a `failed` video for the owner with `processing_error_code = 'NO_VIDEO_STREAM'` and a short `processing_error_message`
  2. GET /videos/{publicId} as the owner
    - expect: status 200
    - expect: body `status` is `"failed"`, `processing_error_code` is `"NO_VIDEO_STREAM"` and `processing_error_message` is the arranged text

#### 1.4. non-owner-gets-not-found-and-no-internal-id

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId} as the second user
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`
  2. GET /videos/{publicId} as the owner
    - expect: the response body has no `id` property
