import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  FileTooLargeException,
  UploadCompletionFailedException,
  VideoNotFoundException,
  VideoNotInDraftException,
  VideoNotReadyException,
  VideoNotReprocessableException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import {
  MAX_VIDEO_SIZE_BYTES,
  PUBLIC_ID_MAX_ATTEMPTS,
} from './videos.constants';
import { VideosService } from './videos.service';

const PART_SIZE = 64 * 1024 * 1024;
const PRESIGN_TTL = 3600;
const USER_ID = 'user-id';
const PUBLIC_ID = 'AbCdEfGhIjK';

function makeUniqueError(column: string): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: `Key (${column})=(x) already exists.`,
  });
}

function makeS3Error(name: string): S3ServiceException {
  return new S3ServiceException({ name, $fault: 'client', $metadata: {} });
}

function makeVideo(overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: 'video-id',
    public_id: PUBLIC_ID,
    channel_id: 'channel-id',
    status: VideoStatus.DRAFT,
    upload_id: 'upload-id',
    ...overrides,
  });
}

describe('VideosService', () => {
  let service: VideosService;
  let repository: {
    create: jest.Mock;
    insert: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let channels: { findByUserId: jest.Mock };
  let storage: {
    createMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    listParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    headObject: jest.Mock;
    deletePrefix: jest.Mock;
    presignGet: jest.Mock;
  };
  let producer: { enqueue: jest.Mock; removeFailedJob: jest.Mock };

  beforeEach(async () => {
    repository = {
      create: jest.fn((fields: Partial<Video>) =>
        Object.assign(new Video(), fields),
      ),
      insert: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    channels = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-id' }),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-id'),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignUploadPart: jest.fn((_key: string, _uploadId: string, n: number) =>
        Promise.resolve(`https://storage/part-${n}`),
      ),
      listParts: jest.fn().mockResolvedValue([]),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn().mockResolvedValue({ size: 1024 }),
      deletePrefix: jest.fn().mockResolvedValue(undefined),
      presignGet: jest.fn((key: string) =>
        Promise.resolve(`https://storage/${key}`),
      ),
    };
    producer = {
      enqueue: jest.fn().mockResolvedValue(undefined),
      removeFailedJob: jest.fn().mockResolvedValue(undefined),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingProducer, useValue: producer },
        {
          provide: storageConfig.KEY,
          useValue: {
            partSizeBytes: PART_SIZE,
            presignTtlSeconds: PRESIGN_TTL,
          },
        },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('initiate', () => {
    const input = {
      filename: 'clip.mp4',
      mime_type: 'video/mp4',
      size: PART_SIZE * 2 + 1,
    };

    it('should persist a draft with the upload id under the original key and return the part plan', async () => {
      const result = await service.initiate(USER_ID, input);

      const [key, contentType] = storage.createMultipartUpload.mock
        .calls[0] as [string, string];
      expect(key).toBe(`videos/${result.video.id}/original`);
      expect(contentType).toBe('video/mp4');
      expect(result.video).toMatchObject({
        channel_id: 'channel-id',
        status: VideoStatus.DRAFT,
        upload_id: 'upload-id',
        declared_size: input.size,
      });
      expect(result.video.public_id).toHaveLength(11);
      expect(result.partSize).toBe(PART_SIZE);
      expect(result.partCount).toBe(3);
    });

    it('should retry with a new public_id when the insert hits a public_id collision', async () => {
      repository.insert
        .mockRejectedValueOnce(makeUniqueError('public_id'))
        .mockResolvedValueOnce(undefined);

      const result = await service.initiate(USER_ID, input);

      expect(repository.insert).toHaveBeenCalledTimes(2);
      const [first] = repository.insert.mock.calls[0] as [Video];
      const [second] = repository.insert.mock.calls[1] as [Video];
      expect(first.id).toBe(second.id);
      expect(result.video).toBe(second);
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload after exhausting public_id attempts', async () => {
      repository.insert.mockRejectedValue(makeUniqueError('public_id'));

      await expect(service.initiate(USER_ID, input)).rejects.toBeInstanceOf(
        QueryFailedError,
      );

      expect(repository.insert).toHaveBeenCalledTimes(PUBLIC_ID_MAX_ATTEMPTS);
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original$/),
        'upload-id',
      );
    });

    it('should abort the multipart upload and rethrow non-collision insert errors without retrying', async () => {
      const failure = new Error('connection lost');
      repository.insert.mockRejectedValue(failure);

      await expect(service.initiate(USER_ID, input)).rejects.toBe(failure);

      expect(repository.insert).toHaveBeenCalledTimes(1);
      expect(storage.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });
  });

  describe('findOwnedByPublicId', () => {
    it('should scope the lookup to the caller and throw VIDEO_NOT_FOUND when nothing matches', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.findOwnedByPublicId(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { public_id: PUBLIC_ID, channel: { user_id: USER_ID } },
        }),
      );
    });
  });

  describe('presignParts', () => {
    it('should return one presigned URL per requested part and the TTL', async () => {
      repository.findOne.mockResolvedValue(makeVideo());

      const result = await service.presignParts(USER_ID, PUBLIC_ID, [1, 2]);

      expect(result).toEqual({
        parts: [
          { partNumber: 1, url: 'https://storage/part-1' },
          { partNumber: 2, url: 'https://storage/part-2' },
        ],
        expiresIn: PRESIGN_TTL,
      });
      expect(storage.presignUploadPart).toHaveBeenCalledWith(
        'videos/video-id/original',
        'upload-id',
        1,
      );
    });

    it('should throw VIDEO_NOT_IN_DRAFT when the video left draft', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.presignParts(USER_ID, PUBLIC_ID, [1]),
      ).rejects.toBeInstanceOf(VideoNotInDraftException);
      expect(storage.presignUploadPart).not.toHaveBeenCalled();
    });
  });

  describe('listParts', () => {
    it('should throw VIDEO_NOT_IN_DRAFT when the video left draft', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.READY, upload_id: null }),
      );

      await expect(
        service.listParts(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotInDraftException);
      expect(storage.listParts).not.toHaveBeenCalled();
    });
  });

  describe('complete', () => {
    const parts = [{ partNumber: 1, etag: '"etag-1"' }];

    beforeEach(() => {
      repository.findOne.mockResolvedValue(makeVideo());
    });

    it('should move the video to processing and enqueue it', async () => {
      const result = await service.complete(USER_ID, PUBLIC_ID, parts);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/video-id/original',
        'upload-id',
        parts,
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(producer.enqueue).toHaveBeenCalledWith('video-id');
      expect(result.status).toBe(VideoStatus.PROCESSING);
    });

    it('should throw VIDEO_NOT_IN_DRAFT without touching storage when the video left draft', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.complete(USER_ID, PUBLIC_ID, parts),
      ).rejects.toBeInstanceOf(VideoNotInDraftException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('should throw VIDEO_NOT_IN_DRAFT and not enqueue when a concurrent complete won the update', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.complete(USER_ID, PUBLIC_ID, parts),
      ).rejects.toBeInstanceOf(VideoNotInDraftException);
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it.each(['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall'])(
      'should map a storage %s rejection to UPLOAD_COMPLETION_FAILED and keep the draft',
      async (name) => {
        storage.completeMultipartUpload.mockRejectedValue(makeS3Error(name));

        await expect(
          service.complete(USER_ID, PUBLIC_ID, parts),
        ).rejects.toBeInstanceOf(UploadCompletionFailedException);
        expect(repository.update).not.toHaveBeenCalled();
        expect(producer.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should rethrow storage errors that are not part-list rejections', async () => {
      const failure = makeS3Error('InternalError');
      storage.completeMultipartUpload.mockRejectedValue(failure);

      await expect(service.complete(USER_ID, PUBLIC_ID, parts)).rejects.toBe(
        failure,
      );
    });

    it('should delete the object, mark the video failed and throw FILE_TOO_LARGE above 10 GiB', async () => {
      storage.headObject.mockResolvedValue({ size: MAX_VIDEO_SIZE_BYTES + 1 });

      await expect(
        service.complete(USER_ID, PUBLIC_ID, parts),
      ).rejects.toBeInstanceOf(FileTooLargeException);

      expect(storage.deletePrefix).toHaveBeenCalledWith('videos/video-id/');
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.DRAFT },
        expect.objectContaining({
          status: VideoStatus.FAILED,
          upload_id: null,
          processing_error_code: 'FILE_TOO_LARGE',
          processing_failed_at: expect.any(Date) as Date,
        }),
      );
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should accept an object of exactly 10 GiB', async () => {
      storage.headObject.mockResolvedValue({ size: MAX_VIDEO_SIZE_BYTES });

      await service.complete(USER_ID, PUBLIC_ID, parts);

      expect(storage.deletePrefix).not.toHaveBeenCalled();
      expect(producer.enqueue).toHaveBeenCalledWith('video-id');
    });
  });

  describe('getOwned', () => {
    it('should not expose the internal id', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.READY, original_filename: 'a.mp4' }),
      );

      const details = await service.getOwned(USER_ID, PUBLIC_ID);

      expect(details).not.toHaveProperty('id');
      expect(details).not.toHaveProperty('channel_id');
      expect(details).not.toHaveProperty('upload_id');
      expect(details).toMatchObject({
        public_id: PUBLIC_ID,
        status: VideoStatus.READY,
      });
    });
  });

  describe('getMediaUrls', () => {
    it('should presign stream, thumbnail and an attachment download for a ready video', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.READY, original_filename: 'trip.mov' }),
      );

      const urls = await service.getMediaUrls(USER_ID, PUBLIC_ID);

      expect(urls).toEqual({
        streamUrl: 'https://storage/videos/video-id/processed.mp4',
        thumbnailUrl: 'https://storage/videos/video-id/thumbnail.jpg',
        downloadUrl: 'https://storage/videos/video-id/processed.mp4',
        expiresIn: PRESIGN_TTL,
      });
      expect(storage.presignGet).toHaveBeenCalledWith(
        'videos/video-id/processed.mp4',
        { contentDisposition: 'attachment; filename="trip.mp4"' },
      );
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'should reject a %s video as not ready',
      async (status) => {
        repository.findOne.mockResolvedValue(makeVideo({ status }));

        await expect(
          service.getMediaUrls(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
        expect(storage.presignGet).not.toHaveBeenCalled();
      },
    );

    it('should reject a non-owner as not found', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getMediaUrls(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('reprocess', () => {
    const failed = (code: string) =>
      makeVideo({
        status: VideoStatus.FAILED,
        upload_id: null,
        processing_error_code: code,
        processing_error_message: 'boom',
        processing_failed_at: new Date(),
      });

    it('should clear the error, move the video to processing and enqueue it', async () => {
      repository.findOne.mockResolvedValue(failed('TRANSCODE_FAILED'));

      const video = await service.reprocess(USER_ID, PUBLIC_ID);

      expect(producer.removeFailedJob).toHaveBeenCalledWith('video-id');
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.FAILED },
        {
          status: VideoStatus.PROCESSING,
          processing_error_code: null,
          processing_error_message: null,
          processing_failed_at: null,
        },
      );
      expect(producer.enqueue).toHaveBeenCalledWith('video-id');
      expect(video).toMatchObject({
        status: VideoStatus.PROCESSING,
        processing_error_code: null,
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.READY])(
      'should reject a %s video',
      async (status) => {
        repository.findOne.mockResolvedValue(makeVideo({ status }));

        await expect(
          service.reprocess(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReprocessableException);
        expect(producer.enqueue).not.toHaveBeenCalled();
      },
    );

    it.each(['UPLOAD_ABANDONED', 'FILE_TOO_LARGE'])(
      'should reject a video that failed with %s, whose original is gone',
      async (code) => {
        repository.findOne.mockResolvedValue(failed(code));

        await expect(
          service.reprocess(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReprocessableException);
        expect(repository.update).not.toHaveBeenCalled();
      },
    );

    it('should not enqueue when a concurrent call already moved the video', async () => {
      repository.findOne.mockResolvedValue(failed('TRANSCODE_FAILED'));
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.reprocess(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotReprocessableException);
      expect(producer.enqueue).not.toHaveBeenCalled();
    });
  });
});
