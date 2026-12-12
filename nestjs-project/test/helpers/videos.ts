import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { Channel } from '../../src/channels/entities/channel.entity';
import { StorageService } from '../../src/storage/storage.service';
import { videoStorageKeys } from '../../src/storage/video-storage-keys';
import { User } from '../../src/users/entities/user.entity';
import { Video } from '../../src/videos/entities/video.entity';
import { generatePublicId } from '../../src/videos/public-id.util';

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
 * Presigns one part through the API and PUTs `bytes` to it, as the browser
 * would; returns the ETag storage answered with.
 */
export async function uploadPart(
  app: INestApplication<App>,
  token: string,
  publicId: string,
  partNumber: number,
  bytes: number,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post(`/videos/${publicId}/upload/parts`)
    .set('Authorization', `Bearer ${token}`)
    .send({ part_numbers: [partNumber] })
    .expect(200);
  const { parts } = res.body as { parts: { url: string }[] };
  const put = await fetch(parts[0].url, {
    method: 'PUT',
    body: new Uint8Array(Buffer.alloc(bytes, partNumber)),
  });
  expect(put.status).toBe(200);
  const etag = put.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag!;
}

/**
 * Inserts a video row for the user with `email`, for states the HTTP flow
 * only reaches through the worker (`processing`, `ready`, `failed`).
 */
export async function arrangeVideo(
  app: INestApplication<App>,
  email: string,
  fields: Partial<Video>,
): Promise<Video> {
  const dataSource = app.get(DataSource);
  const user = await dataSource.getRepository(User).findOneByOrFail({ email });
  const channel = await dataSource
    .getRepository(Channel)
    .findOneByOrFail({ user_id: user.id });
  return dataSource.getRepository(Video).save({
    public_id: generatePublicId(),
    channel_id: channel.id,
    original_filename: 'holiday.mov',
    mime_type: 'video/quicktime',
    declared_size: 123456,
    ...fields,
  });
}

/**
 * Aborts the multipart uploads still open and deletes the stored objects of
 * every video row, so wiping the tables leaves nothing behind in MinIO.
 */
export async function cleanVideoStorage(
  app: INestApplication<App>,
): Promise<void> {
  const storage = app.get(StorageService);
  const videos = await app.get(DataSource).getRepository(Video).find();
  for (const video of videos) {
    if (video.upload_id) {
      await storage.abortMultipartUpload(
        videoStorageKeys.original(video.id),
        video.upload_id,
      );
    }
    await storage.deletePrefix(videoStorageKeys.prefix(video.id));
  }
}
