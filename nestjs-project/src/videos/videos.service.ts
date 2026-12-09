import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  FileTooLargeException,
  UploadCompletionFailedException,
  VideoNotFoundException,
  VideoNotInDraftException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { isPgUniqueViolationOnColumn } from '../database/pg-errors';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import {
  StorageService,
  type CompletedPartInput,
  type StoredPart,
} from '../storage/storage.service';
import { videoStorageKeys } from '../storage/video-storage-keys';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { generatePublicId } from './public-id.util';
import {
  MAX_VIDEO_SIZE_BYTES,
  PROCESSING_ERROR_CODES,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_COMPLETION_REJECTIONS,
} from './videos.constants';

const PUBLIC_ID_COLUMN = 'public_id';

export interface InitiateUploadInput {
  filename: string;
  mime_type: string;
  size: number;
}

export interface InitiatedUpload {
  video: Video;
  partSize: number;
  partCount: number;
}

export interface PresignedParts {
  parts: { partNumber: number; url: string }[];
  expiresIn: number;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    private readonly producer: VideoProcessingProducer,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  /**
   * Pre-registers the video as a draft and opens the multipart upload the
   * browser sends the bytes to (videos/TD-04, TD-05).
   */
  async initiate(
    userId: string,
    input: InitiateUploadInput,
  ): Promise<InitiatedUpload> {
    const channel = await this.channelsService.findByUserId(userId);
    // The id is generated here because the storage key derives from it.
    const id = randomUUID();
    const key = videoStorageKeys.original(id);
    const uploadId = await this.storage.createMultipartUpload(
      key,
      input.mime_type,
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id,
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
        original_filename: input.filename,
        mime_type: input.mime_type,
        declared_size: input.size,
        upload_id: uploadId,
      });
    } catch (err) {
      await this.storage.abortMultipartUpload(key, uploadId);
      throw err;
    }

    const partSize = this.config.partSizeBytes;
    return { video, partSize, partCount: Math.ceil(input.size / partSize) };
  }

  /** Non-owners get the same 404 as a missing video (videos/TD-09 revision). */
  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
      relations: { channel: true },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async presignParts(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<PresignedParts> {
    const video = await this.findOwnedDraft(userId, publicId);
    const key = videoStorageKeys.original(video.id);
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.presignUploadPart(
          key,
          video.upload_id!,
          partNumber,
        ),
      })),
    );
    return { parts, expiresIn: this.config.presignTtlSeconds };
  }

  async listParts(userId: string, publicId: string): Promise<StoredPart[]> {
    const video = await this.findOwnedDraft(userId, publicId);
    return this.storage.listParts(
      videoStorageKeys.original(video.id),
      video.upload_id!,
    );
  }

  /**
   * Completes the upload, enforces the real size (videos/TD-08) and moves the
   * video to `processing` before enqueueing it (videos/TD-12).
   */
  async complete(
    userId: string,
    publicId: string,
    parts: CompletedPartInput[],
  ): Promise<Video> {
    const video = await this.findOwnedDraft(userId, publicId);
    const key = videoStorageKeys.original(video.id);

    try {
      await this.storage.completeMultipartUpload(key, video.upload_id!, parts);
    } catch (err) {
      if (
        err instanceof S3ServiceException &&
        UPLOAD_COMPLETION_REJECTIONS.includes(err.name)
      ) {
        throw new UploadCompletionFailedException();
      }
      throw err;
    }

    const object = await this.storage.headObject(key);
    if (!object) {
      throw new Error(`Completed upload ${key} is missing from storage`);
    }
    if (object.size > MAX_VIDEO_SIZE_BYTES) {
      await this.storage.deletePrefix(videoStorageKeys.prefix(video.id));
      await this.videoRepository.update(
        { id: video.id, status: VideoStatus.DRAFT },
        {
          status: VideoStatus.FAILED,
          upload_id: null,
          processing_error_code: PROCESSING_ERROR_CODES.FILE_TOO_LARGE,
          processing_error_message: `Uploaded file has ${object.size} bytes, above the ${MAX_VIDEO_SIZE_BYTES} byte limit`,
          processing_failed_at: new Date(),
        },
      );
      throw new FileTooLargeException();
    }

    // Conditional on `draft` so a concurrent complete cannot enqueue twice.
    const result = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING, upload_id: null },
    );
    if (!result.affected) {
      throw new VideoNotInDraftException();
    }
    await this.producer.enqueue(video.id);

    video.status = VideoStatus.PROCESSING;
    video.upload_id = null;
    return video;
  }

  private async findOwnedDraft(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoNotInDraftException();
    }
    return video;
  }

  /**
   * Each attempt is a standalone INSERT (no surrounding transaction), so a
   * unique violation leaves nothing to roll back before retrying.
   */
  private async insertDraft(fields: Partial<Video>): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videoRepository.create({
        ...fields,
        public_id: generatePublicId(),
      });
      try {
        await this.videoRepository.insert(video);
        return video;
      } catch (err) {
        if (
          !isPgUniqueViolationOnColumn(err, PUBLIC_ID_COLUMN) ||
          attempt >= PUBLIC_ID_MAX_ATTEMPTS
        ) {
          throw err;
        }
      }
    }
  }
}
