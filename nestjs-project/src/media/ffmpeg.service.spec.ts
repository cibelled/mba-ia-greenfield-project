import { stat } from 'node:fs/promises';
import { Test } from '@nestjs/testing';
import {
  FfmpegService,
  thumbnailOffset,
  type ProbeResult,
} from './ffmpeg.service';
import { ProcessFailedError, ProcessRunner } from './process-runner';

jest.mock('node:fs/promises', () => ({ stat: jest.fn() }));

const MP4_FORMAT = 'mov,mp4,m4a,3gp,3g2,mj2';

function probeResult(overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    duration: 3,
    width: 640,
    height: 360,
    video_codec: 'h264',
    audio_codec: 'aac',
    container: MP4_FORMAT,
    hasVideoStream: true,
    ...overrides,
  };
}

describe('FfmpegService', () => {
  const statMock = stat as unknown as jest.Mock;
  let service: FfmpegService;
  let runner: { run: jest.Mock };

  beforeEach(async () => {
    runner = { run: jest.fn().mockResolvedValue({ stdout: '', stderr: '' }) };
    statMock.mockReset().mockResolvedValue({ size: 1024 });
    const moduleRef = await Test.createTestingModule({
      providers: [FfmpegService, { provide: ProcessRunner, useValue: runner }],
    }).compile();
    service = moduleRef.get(FfmpegService);
  });

  function lastArgs(): string[] {
    const [, args] = runner.run.mock.lastCall as [string, string[]];
    return args;
  }

  function stdout(json: unknown): void {
    runner.run.mockResolvedValue({ stdout: JSON.stringify(json), stderr: '' });
  }

  describe('probe', () => {
    it('parses streams and format into a typed result', async () => {
      stdout({
        streams: [
          { codec_type: 'video', codec_name: 'h264', width: 640, height: 360 },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
        format: { format_name: MP4_FORMAT, duration: '3.000000' },
      });

      await expect(service.probe('/tmp/in')).resolves.toEqual(probeResult());
      expect(runner.run).toHaveBeenCalledWith(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_streams',
          '-show_format',
          '/tmp/in',
        ],
        { timeoutMs: expect.any(Number) as number },
      );
    });

    it('treats cover art as no video stream', async () => {
      stdout({
        streams: [
          { codec_type: 'audio', codec_name: 'mp3' },
          {
            codec_type: 'video',
            codec_name: 'mjpeg',
            width: 500,
            height: 500,
            disposition: { attached_pic: 1 },
          },
        ],
        format: { format_name: 'mp3', duration: '12.5' },
      });

      await expect(service.probe('/tmp/in')).resolves.toEqual({
        duration: 12.5,
        width: null,
        height: null,
        video_codec: null,
        audio_codec: 'mp3',
        container: 'mp3',
        hasVideoStream: false,
      });
    });

    it('falls back to the video stream duration when the format has none', async () => {
      stdout({
        streams: [{ codec_type: 'video', codec_name: 'vp9', duration: '4.2' }],
        format: { format_name: 'matroska,webm', duration: 'N/A' },
      });

      const result = await service.probe('/tmp/in');

      expect(result.duration).toBe(4.2);
      expect(result.audio_codec).toBeNull();
    });

    it('rejects output without a format name', async () => {
      stdout({ streams: [] });

      await expect(service.probe('/tmp/in')).rejects.toThrow(
        'ffprobe output has no format name',
      );
    });

    it('propagates a failed ffprobe run', async () => {
      const failure = new ProcessFailedError('ffprobe', 1, null, false, '');
      runner.run.mockRejectedValue(failure);

      await expect(service.probe('/tmp/in')).rejects.toBe(failure);
    });
  });

  describe('normalize', () => {
    it.each([
      ['H.264/AAC MP4', probeResult()],
      ['H.264 MP4 without audio', probeResult({ audio_codec: null })],
    ])('remuxes %s with stream copy and faststart', async (_, probe) => {
      await service.normalize('/tmp/in', '/tmp/out.mp4', probe);

      const args = lastArgs();
      expect(args).toEqual(
        expect.arrayContaining(['-c', 'copy', '-movflags', '+faststart']),
      );
      expect(args).not.toContain('libx264');
      expect(args.slice(-3)).toEqual(['-f', 'mp4', '/tmp/out.mp4']);
    });

    it.each([
      [
        'VP9 WebM',
        probeResult({
          container: 'matroska,webm',
          video_codec: 'vp9',
          audio_codec: 'opus',
        }),
      ],
      ['MP4 with MP3 audio', probeResult({ audio_codec: 'mp3' })],
      ['HEVC MP4', probeResult({ video_codec: 'hevc' })],
    ])('transcodes %s to H.264/AAC with faststart', async (_, probe) => {
      await service.normalize('/tmp/in', '/tmp/out.mp4', probe);

      const args = lastArgs();
      expect(args).toEqual(
        expect.arrayContaining([
          '-c:v',
          'libx264',
          '-c:a',
          'aac',
          '-movflags',
          '+faststart',
        ]),
      );
      expect(args).not.toContain('copy');
    });
  });

  describe('extractThumbnail', () => {
    it.each([
      [30, 3],
      [3, 1],
      [1, 1],
      [0.5, 0],
      [null, 0],
    ])('uses offset %p s -> %p s', (duration, offset) => {
      expect(thumbnailOffset(duration)).toBe(offset);
    });

    it('seeks to the offset and scales to 1280 px wide JPEG', async () => {
      await service.extractThumbnail('/tmp/in', '/tmp/thumb.jpg', 30);

      const args = lastArgs();
      expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2)).toEqual([
        '-ss',
        '3.000',
      ]);
      expect(args).toEqual(
        expect.arrayContaining(['-frames:v', '1', '-vf', 'scale=1280:-2']),
      );
      expect(args.at(-1)).toBe('/tmp/thumb.jpg');
    });

    it('rejects when ffmpeg wrote no frame', async () => {
      statMock.mockResolvedValue({ size: 0 });

      await expect(
        service.extractThumbnail('/tmp/in', '/tmp/thumb.jpg', 3),
      ).rejects.toThrow('ffmpeg produced no thumbnail');
    });
  });
});
