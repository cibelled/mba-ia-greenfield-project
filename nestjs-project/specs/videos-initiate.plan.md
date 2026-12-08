---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: nestjs-project/test/videos-initiate.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

`POST /videos` pre-registers a video as `draft` in the caller's channel and starts the S3 multipart upload, returning the short `public_id`, the `upload_id` and the part sizing the client needs to upload bytes directly to storage. It validates the declared file against the MIME allowlist and the 10 GiB cap before anything reaches storage.

## Test Scenarios

### 1. Pré-cadastro do vídeo (POST /videos)

**Setup:** `beforeAll` bootstraps `AppModule` via `Test.createTestingModule` and applies the `main.ts` globals (`ValidationPipe` with `whitelist`/`forbidNonWhitelisted`/`transform`, `DomainExceptionFilter`, `ValidationExceptionFilter`); `beforeEach` runs `cleanAllTables` (including `videos`), clears the throttler storage, and registers + confirms + logs in a user to obtain an access token. Requires the Compose `db`, `minio` and `redis` services.

#### 1.1. creates-draft-and-starts-multipart

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos with `Authorization: Bearer <token>` and body `{ "filename": "clip.mp4", "mime_type": "video/mp4", "size": 1048576 }`
    - expect: status 201
    - expect: body `status` is `"draft"`
    - expect: body `public_id` is an 11-character base64url string
    - expect: body has a non-empty `upload_id`, and `part_size` and `part_count` integers with `part_count = ceil(1048576 / part_size)`
    - expect: the `videos` table has one row with this `public_id`, `status = 'draft'`, `upload_id` set, linked to the user's channel

#### 1.2. rejects-mime-outside-allowlist

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos with a valid token and body `{ "filename": "image.png", "mime_type": "image/png", "size": 1048576 }`
    - expect: status 400
    - expect: body `error` is `"VALIDATION_ERROR"`
    - expect: no row is created in `videos`

#### 1.3. rejects-size-above-10gib

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos with a valid token and body `{ "filename": "big.mp4", "mime_type": "video/mp4", "size": 10737418241 }`
    - expect: status 400
    - expect: body `error` is `"VALIDATION_ERROR"`
    - expect: no row is created in `videos`

#### 1.4. requires-authentication

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T20:43:07Z

**Steps:**
  1. POST /videos without an `Authorization` header and a valid body
    - expect: status 401
    - expect: no row is created in `videos`
