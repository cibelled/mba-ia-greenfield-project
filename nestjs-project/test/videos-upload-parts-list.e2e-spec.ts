import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  clearThrottler,
  createE2eApp,
  registerConfirmAndLogin,
} from './helpers/e2e-app';
import {
  cleanVideoStorage,
  initiateDraft,
  uploadPart,
  type InitiatedDraft,
} from './helpers/videos';

const FIVE_MIB = 5 * 1024 * 1024;

interface ListBody {
  parts: { part_number: number; etag: string; size: number }[];
  error: string;
}

describe('GET /videos/:publicId/upload/parts (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let ownerToken: string;
  let strangerToken: string;
  let draft: InitiatedDraft;

  beforeAll(async () => {
    app = await createE2eApp({ reachableStorage: true });
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    clearThrottler(app);
    ownerToken = await registerConfirmAndLogin(app, 'owner@example.com');
    strangerToken = await registerConfirmAndLogin(app, 'stranger@example.com');
    draft = await initiateDraft(app, ownerToken, { size: FIVE_MIB * 2 });
  });

  afterAll(async () => {
    await cleanVideoStorage(app);
    await cleanAllTables(dataSource);
    await app.close();
  });

  function listParts(token: string): request.Test {
    return request(app.getHttpServer())
      .get(`/videos/${draft.public_id}/upload/parts`)
      .set('Authorization', `Bearer ${token}`);
  }

  it('lists-uploaded-part', async () => {
    const etag = await uploadPart(
      app,
      ownerToken,
      draft.public_id,
      1,
      FIVE_MIB,
    );

    const res = await listParts(ownerToken).expect(200);

    expect((res.body as ListBody).parts).toEqual([
      { part_number: 1, etag, size: FIVE_MIB },
    ]);
  });

  it('empty-list-for-fresh-draft', async () => {
    const res = await listParts(ownerToken).expect(200);

    expect((res.body as ListBody).parts).toEqual([]);
  });

  it('non-owner-gets-not-found', async () => {
    const res = await listParts(strangerToken).expect(404);

    expect((res.body as ListBody).error).toBe('VIDEO_NOT_FOUND');
  });
});
