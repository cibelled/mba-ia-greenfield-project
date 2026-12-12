import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getRepositoryToken } from '@nestjs/typeorm';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { LessThan } from 'typeorm';
import storageConfig from '../config/storage.config';
import { VIDEO_MAINTENANCE_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/entities/video-status.enum';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';

const TTL_HOURS = 24;
const NOW = new Date('2026-12-10T12:00:00.000Z');

function draft(id: string, uploadId: string | null = `upload-${id}`): Video {
  return Object.assign(new Video(), {
    id,
    status: VideoStatus.DRAFT,
    upload_id: uploadId,
  });
}

function s3Error(name: string): S3ServiceException {
  return new S3ServiceException({ name, $fault: 'client', $metadata: {} });
}

describe('AbandonedUploadSweeper', () => {
  let sweeper: AbandonedUploadSweeper;
  let videos: { find: jest.Mock; update: jest.Mock };
  let storage: { abortMultipartUpload: jest.Mock; deletePrefix: jest.Mock };
  let queue: { upsertJobScheduler: jest.Mock };

  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    videos = {
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      deletePrefix: jest.fn().mockResolvedValue(undefined),
    };
    queue = { upsertJobScheduler: jest.fn().mockResolvedValue(undefined) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AbandonedUploadSweeper,
        { provide: getRepositoryToken(Video), useValue: videos },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_MAINTENANCE_QUEUE), useValue: queue },
        {
          provide: storageConfig.KEY,
          useValue: { uploadTtlHours: TTL_HOURS },
        },
      ],
    }).compile();
    sweeper = moduleRef.get(AbandonedUploadSweeper);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should register the hourly sweep scheduler on bootstrap', async () => {
    await sweeper.onApplicationBootstrap();

    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'sweep-abandoned-uploads',
      { pattern: '0 * * * *' },
      { name: 'sweep-abandoned-uploads' },
    );
  });

  it('should select only drafts created before the upload TTL', async () => {
    await sweeper.sweep();

    expect(videos.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: VideoStatus.DRAFT,
          created_at: LessThan(new Date('2026-12-09T12:00:00.000Z')),
        },
      }),
    );
  });

  it('should abort the upload, delete the objects and mark the draft abandoned', async () => {
    videos.find.mockResolvedValue([draft('v1')]);

    await sweeper.sweep();

    expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
      'videos/v1/original',
      'upload-v1',
    );
    expect(storage.deletePrefix).toHaveBeenCalledWith('videos/v1/');
    expect(videos.update).toHaveBeenCalledWith(
      { id: 'v1', status: VideoStatus.DRAFT },
      {
        status: VideoStatus.FAILED,
        upload_id: null,
        processing_error_code: 'UPLOAD_ABANDONED',
        processing_error_message: 'Upload not completed within 24 hours',
        processing_failed_at: NOW,
      },
    );
  });

  it('should skip the abort for a draft without an upload id', async () => {
    videos.find.mockResolvedValue([draft('v1', null)]);

    await sweeper.sweep();

    expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    expect(videos.update).toHaveBeenCalled();
  });

  it('should tolerate an upload that was already aborted', async () => {
    videos.find.mockResolvedValue([draft('v1')]);
    storage.abortMultipartUpload.mockRejectedValue(s3Error('NoSuchUpload'));

    await sweeper.sweep();

    expect(storage.deletePrefix).toHaveBeenCalledWith('videos/v1/');
    expect(videos.update).toHaveBeenCalled();
  });

  it('should sweep the remaining drafts when one fails, then fail the run', async () => {
    videos.find.mockResolvedValue([draft('v1'), draft('v2')]);
    storage.abortMultipartUpload
      .mockRejectedValueOnce(s3Error('ServiceUnavailable'))
      .mockResolvedValueOnce(undefined);

    await expect(sweeper.sweep()).rejects.toThrow(
      '1 of 2 abandoned uploads failed',
    );

    expect(videos.update).toHaveBeenCalledTimes(1);
    expect(videos.update).toHaveBeenCalledWith(
      { id: 'v2', status: VideoStatus.DRAFT },
      expect.anything(),
    );
  });
});
