import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { FfmpegService } from './ffmpeg.service';
import { ProcessRunner } from './process-runner';

const TIMEOUT = { timeoutMs: 60_000 };

// Top-level MP4 box types in file order (size 1 = 64-bit size follows).
async function topLevelBoxes(path: string): Promise<string[]> {
  const data = await readFile(path);
  const boxes: string[] = [];
  let offset = 0;
  while (offset + 8 <= data.length) {
    const size32 = data.readUInt32BE(offset);
    const size =
      size32 === 1 ? Number(data.readBigUInt64BE(offset + 8)) : size32;
    boxes.push(data.toString('latin1', offset + 4, offset + 8));
    if (size === 0) break;
    offset += size;
  }
  return boxes;
}

describe('FfmpegService (integration)', () => {
  let service: FfmpegService;
  let runner: ProcessRunner;
  let dir: string;
  let h264Mp4: string;
  let audioOnly: string;
  let vp9Webm: string;

  async function ffmpeg(...args: string[]): Promise<string> {
    const { stdout } = await runner.run(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', ...args],
      TIMEOUT,
    );
    return stdout;
  }

  // MD5 of the copied video packets: equal only when nothing was re-encoded.
  function videoPacketsMd5(path: string): Promise<string> {
    return ffmpeg('-i', path, '-map', '0:v:0', '-c', 'copy', '-f', 'md5', '-');
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [FfmpegService, ProcessRunner],
    }).compile();
    service = moduleRef.get(FfmpegService);
    runner = moduleRef.get(ProcessRunner);
    dir = await mkdtemp(join(tmpdir(), 'ffmpeg-it-'));

    h264Mp4 = join(dir, 'h264.mp4');
    audioOnly = join(dir, 'audio.m4a');
    vp9Webm = join(dir, 'vp9.webm');
    const testsrc = [
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=640x360:rate=25',
    ];
    const sine = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
    // The default MP4 muxer writes moov after mdat, i.e. not faststart.
    await ffmpeg(
      ...testsrc,
      ...sine,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      h264Mp4,
    );
    await ffmpeg(...sine, '-c:a', 'aac', audioOnly);
    await ffmpeg(
      ...testsrc,
      ...sine,
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
      '-shortest',
      vp9Webm,
    );
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('probes an H.264/AAC clip', async () => {
    const probe = await service.probe(h264Mp4);

    expect(probe.duration).toBeCloseTo(3, 0);
    expect(probe).toMatchObject({
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
      hasVideoStream: true,
    });
    expect(probe.container.split(',')).toContain('mp4');
  });

  it('probes an audio-only file as having no video stream', async () => {
    const probe = await service.probe(audioOnly);

    expect(probe.hasVideoStream).toBe(false);
    expect(probe.audio_codec).toBe('aac');
  });

  it('remuxes an H.264/AAC MP4 to faststart without re-encoding', async () => {
    const output = join(dir, 'remuxed.mp4');
    const boxesBefore = await topLevelBoxes(h264Mp4);
    expect(boxesBefore.indexOf('moov')).toBeGreaterThan(
      boxesBefore.indexOf('mdat'),
    );

    await service.normalize(h264Mp4, output, await service.probe(h264Mp4));

    const boxes = await topLevelBoxes(output);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat'));
    expect(await videoPacketsMd5(output)).toBe(await videoPacketsMd5(h264Mp4));
  });

  it('transcodes a VP9 WebM to an H.264/AAC MP4', async () => {
    const output = join(dir, 'transcoded.mp4');

    await service.normalize(vp9Webm, output, await service.probe(vp9Webm));

    const probe = await service.probe(output);
    expect(probe).toMatchObject({ video_codec: 'h264', audio_codec: 'aac' });
    expect(probe.container.split(',')).toContain('mp4');
    const boxes = await topLevelBoxes(output);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat'));
  });

  it('extracts a 1280 px wide JPEG thumbnail', async () => {
    const output = join(dir, 'thumbnail.jpg');

    await service.extractThumbnail(h264Mp4, output, 3);

    const bytes = await readFile(output);
    expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const probe = await service.probe(output);
    expect(probe).toMatchObject({ width: 1280, height: 720 });
  });
});
