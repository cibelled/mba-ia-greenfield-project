---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: nestjs-project/test/videos-upload-parts-list.e2e-spec.ts
---

# GET /videos/:publicId/upload/parts Test Plan

## Application Overview

`GET /videos/:publicId/upload/parts` lists the parts already stored for a draft video's multipart upload, so a client whose connection dropped can resume by uploading only the missing parts. Owner-only.

## Test Scenarios

### 1. Listagem de partes para retomada

**Setup:** Same bootstrap as the other video E2E specs (`AppModule` + `main.ts` globals; `cleanAllTables` incl. `videos`; throttler storage cleared). `beforeEach` logs in an owner and a second confirmed user and creates a draft via `POST /videos` as the owner. Parts are uploaded by issuing an HTTP `PUT` of a 5 MiB buffer to the URL returned by `POST /videos/{publicId}/upload/parts`. Requires `db`, `minio`, `redis`.

#### 1.1. lists-uploaded-part

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. Obtain the presigned URL for part 1 and PUT a 5 MiB buffer to it
    - expect: storage responds 200 with an `ETag` header
  2. GET /videos/{publicId}/upload/parts as the owner
    - expect: status 200
    - expect: body `parts` has exactly one item with `part_number: 1`, the same `etag` returned by storage, and `size: 5242880`

#### 1.2. empty-list-for-fresh-draft

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts as the owner, without uploading any part
    - expect: status 200
    - expect: body `parts` is `[]`

#### 1.3. non-owner-gets-not-found

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts as the second user
    - expect: status 404
    - expect: body `error` is `"VIDEO_NOT_FOUND"`
