---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: nestjs-project/test/videos-upload-parts-presign.e2e-spec.ts
---

# POST /videos/:publicId/upload/parts Test Plan

## Application Overview

`POST /videos/:publicId/upload/parts` returns presigned `UploadPart` URLs for the requested part numbers of a draft video, signed with the browser-reachable storage endpoint so the client can PUT bytes directly to object storage. Only the owner may request them, and only while the video is still a draft.

## Test Scenarios

### 1. URLs pré-assinadas das partes

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared). `beforeEach` logs in an owner and a second confirmed user, and creates a draft via `POST /videos` as the owner (`size` large enough for ≥ 2 parts). Requires `db`, `minio`, `redis`.

#### 1.1. owner-gets-presigned-urls-on-public-host

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/parts as the owner with body `{ "part_numbers": [1, 2] }`
    - expect: status 200
    - expect: body `parts` has 2 items `{ part_number, url }` for parts 1 and 2
    - expect: each `url` starts with the configured `STORAGE_PUBLIC_ENDPOINT`, not the internal Compose host
    - expect: body `expires_in` is a positive integer

#### 1.2. non-owner-gets-not-found

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/parts as the second user with body `{ "part_numbers": [1] }`
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`

#### 1.3. rejects-video-not-in-draft

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Set the video's `status` to `processing` directly in the database (test arrangement)
  2. POST /videos/{publicId}/upload/parts as the owner with body `{ "part_numbers": [1] }`
    - expect: status 409
    - expect: body `error` is `"VIDEO_NOT_IN_DRAFT"`

#### 1.4. validates-part-numbers

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos/{publicId}/upload/parts as the owner with body `{ "part_numbers": [] }`
    - expect: status 400
    - expect: body `error` is `"VALIDATION_ERROR"`
  2. POST /videos/{publicId}/upload/parts as the owner with `part_numbers` containing 101 entries
    - expect: status 400
    - expect: body `error` is `"VALIDATION_ERROR"`
