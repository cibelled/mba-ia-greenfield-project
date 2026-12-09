import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from './video.entity';
import { VideoStatus } from './video-status.enum';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: 'video_owner@example.com',
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'video_owner',
      nickname: 'video_owner',
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      public_id: 'AbCdEfGhIjK',
      channel_id: channel.id,
      original_filename: 'clip.mp4',
      mime_type: 'video/mp4',
      declared_size: 1048576,
      ...overrides,
    });
  }

  it('should default status to draft and leave metadata and error fields null', async () => {
    const saved = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found).toMatchObject({
      upload_id: null,
      duration: null,
      width: null,
      height: null,
      video_codec: null,
      audio_codec: null,
      file_size: null,
      container: null,
      processing_error_code: null,
      processing_error_message: null,
      processing_failed_at: null,
    });
  });

  it('should reject a duplicate public_id', async () => {
    await videoRepository.save(buildVideo({ public_id: 'SameId00000' }));

    await expect(
      videoRepository.save(buildVideo({ public_id: 'SameId00000' })),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should reject a channel_id that does not exist', async () => {
    await expect(
      videoRepository.save(
        buildVideo({ channel_id: '00000000-0000-4000-8000-000000000000' }),
      ),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should round-trip bigint and numeric columns as numbers', async () => {
    const tenGiB = 10 * 1024 * 1024 * 1024;
    const saved = await videoRepository.save(
      buildVideo({ declared_size: tenGiB, duration: 3.04, file_size: 123456 }),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.declared_size).toBe(tenGiB);
    expect(found.duration).toBe(3.04);
    expect(found.file_size).toBe(123456);
  });

  it('should load the owning channel through the relation', async () => {
    const saved = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneOrFail({
      where: { id: saved.id },
      relations: ['channel'],
    });

    expect(found.channel.user_id).toBe(channel.user_id);
  });
});
