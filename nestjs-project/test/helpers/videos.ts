import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, IsNull, Not } from 'typeorm';
import { StorageService } from '../../src/storage/storage.service';
import { videoStorageKeys } from '../../src/storage/video-storage-keys';
import { Video } from '../../src/videos/entities/video.entity';

export interface InitiatedDraft {
  public_id: string;
  upload_id: string;
  part_size: number;
  part_count: number;
}

/** Creates a draft through `POST /videos` as the token's user. */
export async function initiateDraft(
  app: INestApplication<App>,
  token: string,
  body: { filename?: string; mime_type?: string; size?: number } = {},
): Promise<InitiatedDraft> {
  const res = await request(app.getHttpServer())
    .post('/videos')
    .set('Authorization', `Bearer ${token}`)
    .send({
      filename: 'clip.mp4',
      mime_type: 'video/mp4',
      size: 1048576,
      ...body,
    })
    .expect(201);
  return res.body as InitiatedDraft;
}

/**
 * Aborts the multipart uploads still open for draft rows, so wiping the
 * tables does not leave pending uploads behind in MinIO.
 */
export async function abortOpenUploads(
  app: INestApplication<App>,
): Promise<void> {
  const storage = app.get(StorageService);
  const videos = await app
    .get(DataSource)
    .getRepository(Video)
    .find({ where: { upload_id: Not(IsNull()) } });
  for (const video of videos) {
    await storage.abortMultipartUpload(
      videoStorageKeys.original(video.id),
      video.upload_id!,
    );
  }
}
