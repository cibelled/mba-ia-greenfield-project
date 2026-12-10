import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';
import {
  arrangeVideo,
  cleanVideoStorage,
  initiateDraft,
} from './helpers/videos';

const OWNER_EMAIL = 'owner@example.com';

const METADATA_FIELDS = [
  'duration',
  'width',
  'height',
  'video_codec',
  'audio_codec',
  'file_size',
  'container',
  'processing_error_code',
  'processing_error_message',
] as const;

describe('GET /videos/:publicId (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let ownerToken: string;
  let strangerToken: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, OWNER_EMAIL);
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await app.close();
  });

  function getVideo(token: string, publicId: string): request.Test {
    return request(app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${token}`);
  }

  it('fresh-draft-has-null-metadata', async () => {
    const draft = await initiateDraft(app, ownerToken, {
      filename: 'first-cut.mp4',
    });

    const res = await getVideo(ownerToken, draft.public_id).expect(200);

    expect(res.body).toMatchObject({
      public_id: draft.public_id,
      status: 'draft',
      original_filename: 'first-cut.mp4',
    });
    for (const field of METADATA_FIELDS) {
      expect(res.body).toHaveProperty(field, null);
    }
  });

  it('ready-video-exposes-metadata', async () => {
    const metadata = {
      duration: 3.04,
      width: 1280,
      height: 720,
      video_codec: 'h264',
      audio_codec: 'aac',
      file_size: 123456,
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
    };
    const video = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.READY,
      ...metadata,
    });

    const res = await getVideo(ownerToken, video.public_id).expect(200);

    expect(res.body).toMatchObject({ status: 'ready', ...metadata });
  });

  it('failed-video-exposes-error', async () => {
    const video = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.FAILED,
      processing_error_code: 'NO_VIDEO_STREAM',
      processing_error_message: 'The uploaded file has no video stream',
      processing_failed_at: new Date(),
    });

    const res = await getVideo(ownerToken, video.public_id).expect(200);

    expect(res.body).toMatchObject({
      status: 'failed',
      processing_error_code: 'NO_VIDEO_STREAM',
      processing_error_message: 'The uploaded file has no video stream',
    });
  });

  it('non-owner-gets-not-found-and-no-internal-id', async () => {
    const video = await arrangeVideo(app, OWNER_EMAIL, {
      status: VideoStatus.READY,
    });

    const strangerRes = await getVideo(strangerToken, video.public_id).expect(
      404,
    );
    expect((strangerRes.body as { error: string }).error).toBe(
      'VIDEO_NOT_FOUND',
    );

    const ownerRes = await getVideo(ownerToken, video.public_id).expect(200);
    expect(ownerRes.body).not.toHaveProperty('id');
  });
});
