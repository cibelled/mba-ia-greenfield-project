---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.15
target_file: nestjs-project/test/videos-media.e2e-spec.ts
---

# GET /videos/:publicId/media Test Plan

## Application Overview

`GET /videos/:publicId/media` gives the owner short-lived presigned URLs for streaming the processed MP4 (HTTP Range), its thumbnail and a download with `Content-Disposition: attachment`, all served directly by object storage. Only available once the video is `ready`. Owner-only.

## Test Scenarios

### 1. URLs de mídia

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared). `beforeEach` logs in an owner and a second confirmed user. A `ready` video is arranged by inserting the row through the `Video` repository and putting small objects at `videos/{id}/processed.mp4` and `videos/{id}/thumbnail.jpg` via `StorageService` (per-suite cleanup of those keys in `afterAll`). Requires `db`, `minio`, `redis`.

#### 1.1. ready-video-returns-three-urls

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId}/media as the owner
    - expect: status 200
    - expect: body has `stream_url`, `thumbnail_url`, `download_url` (all starting with `STORAGE_PUBLIC_ENDPOINT`) and a positive `expires_in`
  2. HTTP GET `stream_url` with header `Range: bytes=0-9`
    - expect: storage responds 206 with 10 bytes
  3. HTTP GET `download_url`
    - expect: response header `Content-Disposition` starts with `attachment` and names a `.mp4` file

#### 1.2. not-ready-conflicts

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Arrange a video for the owner with `status = 'processing'`
  2. GET /videos/{publicId}/media as the owner
    - expect: status 409
    - expect: body `error` is `"VIDEO_NOT_READY"`

#### 1.3. non-owner-gets-not-found

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId}/media for the `ready` video as the second user
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`

#### 1.4. requires-authentication

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId}/media without an `Authorization` header
    - expect: status 401
