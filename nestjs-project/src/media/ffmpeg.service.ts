import { stat } from 'node:fs/promises';
import { Injectable } from '@nestjs/common';
import {
  MEDIA_BINARIES,
  MEDIA_TIMEOUTS_MS,
  THUMBNAIL_POLICY,
} from './media.constants';
import { ProcessRunner } from './process-runner';

export interface ProbeResult {
  duration: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  container: string;
  hasVideoStream: boolean;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string };
}

const FFMPEG_COMMON_ARGS = ['-hide_banner', '-loglevel', 'error', '-y'];

// First video stream and first audio stream if any; subtitle, data and
// timecode tracks are dropped because the MP4 muxer may reject them.
const STREAM_MAP_ARGS = ['-map', '0:v:0', '-map', '0:a:0?'];

@Injectable()
export class FfmpegService {
  constructor(private readonly runner: ProcessRunner) {}

  async probe(path: string): Promise<ProbeResult> {
    const { stdout } = await this.runner.run(
      MEDIA_BINARIES.FFPROBE,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        path,
      ],
      { timeoutMs: MEDIA_TIMEOUTS_MS.PROBE },
    );
    return parseProbe(JSON.parse(stdout) as FfprobeOutput);
  }

  async normalize(
    input: string,
    output: string,
    probe: ProbeResult,
  ): Promise<void> {
    const codecArgs = canRemux(probe)
      ? ['-c', 'copy']
      : [
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          // yuv420p needs even dimensions.
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
        ];
    await this.runner.run(
      MEDIA_BINARIES.FFMPEG,
      [
        ...FFMPEG_COMMON_ARGS,
        '-i',
        input,
        ...STREAM_MAP_ARGS,
        ...codecArgs,
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        output,
      ],
      { timeoutMs: MEDIA_TIMEOUTS_MS.NORMALIZE },
    );
  }

  async extractThumbnail(
    input: string,
    output: string,
    duration: number | null,
  ): Promise<void> {
    await this.runner.run(
      MEDIA_BINARIES.FFMPEG,
      [
        ...FFMPEG_COMMON_ARGS,
        '-ss',
        thumbnailOffset(duration).toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale=${THUMBNAIL_POLICY.WIDTH}:-2`,
        '-q:v',
        '2',
        '-update',
        '1',
        '-f',
        'image2',
        output,
      ],
      { timeoutMs: MEDIA_TIMEOUTS_MS.THUMBNAIL },
    );
    // ffmpeg exits 0 when the seek lands past the last frame and nothing is
    // encoded.
    if (!(await isNonEmptyFile(output))) {
      throw new Error(`ffmpeg produced no thumbnail for ${input}`);
    }
  }
}

async function isNonEmptyFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

export function thumbnailOffset(duration: number | null): number {
  if (duration === null || duration < THUMBNAIL_POLICY.MIN_OFFSET_SECONDS) {
    return 0;
  }
  return Math.max(
    THUMBNAIL_POLICY.MIN_OFFSET_SECONDS,
    duration * THUMBNAIL_POLICY.OFFSET_RATIO,
  );
}

function canRemux(probe: ProbeResult): boolean {
  return (
    probe.container.split(',').includes('mp4') &&
    probe.video_codec === 'h264' &&
    (probe.audio_codec === null || probe.audio_codec === 'aac')
  );
}

function parseProbe(output: FfprobeOutput): ProbeResult {
  const streams = output.streams ?? [];
  // Cover art in audio files is reported as a video stream.
  const video = streams.find(
    (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((s) => s.codec_type === 'audio');
  const container = output.format?.format_name;
  if (!container) {
    throw new Error('ffprobe output has no format name');
  }
  return {
    duration:
      toSeconds(output.format?.duration) ?? toSeconds(video?.duration) ?? null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    video_codec: video?.codec_name ?? null,
    audio_codec: audio?.codec_name ?? null,
    container,
    hasVideoStream: video !== undefined,
  };
}

function toSeconds(value: string | undefined): number | null {
  const seconds = Number(value);
  return value !== undefined && Number.isFinite(seconds) ? seconds : null;
}
