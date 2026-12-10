import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { PresignPartsDto } from './dto/presign-parts.dto';
import { VideoStatus } from './entities/video-status.enum';
import { VideosService, type VideoDetails } from './videos.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Pre-registers the video as a draft in the caller's channel and starts a multipart upload; the client then uploads the parts directly to storage.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload started',
    schema: {
      properties: {
        public_id: { type: 'string', example: 'AbCdEfGhIjK' },
        status: { type: 'string', enum: [VideoStatus.DRAFT] },
        upload_id: { type: 'string' },
        part_size: { type: 'integer', example: 67108864 },
        part_count: { type: 'integer', example: 1 },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async initiate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<{
    public_id: string;
    status: VideoStatus;
    upload_id: string;
    part_size: number;
    part_count: number;
  }> {
    const { video, partSize, partCount } = await this.videosService.initiate(
      user.sub,
      dto,
    );
    return {
      public_id: video.public_id,
      status: video.status,
      upload_id: video.upload_id!,
      part_size: partSize,
      part_count: partCount,
    };
  }

  @Post(':publicId/upload/parts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Presign upload parts',
    description:
      'Returns presigned URLs the browser uses to PUT each requested part directly to storage. Only the owner of a draft video may request them.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned part URLs',
    schema: {
      properties: {
        parts: {
          type: 'array',
          items: {
            properties: {
              part_number: { type: 'integer', example: 1 },
              url: { type: 'string', format: 'uri' },
            },
          },
        },
        expires_in: { type: 'integer', example: 3600 },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is no longer a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async presignParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: PresignPartsDto,
  ): Promise<{
    parts: { part_number: number; url: string }[];
    expires_in: number;
  }> {
    const { parts, expiresIn } = await this.videosService.presignParts(
      user.sub,
      publicId,
      dto.part_numbers,
    );
    return {
      parts: parts.map((p) => ({ part_number: p.partNumber, url: p.url })),
      expires_in: expiresIn,
    };
  }

  @Get(':publicId/upload/parts')
  @ApiOperation({
    summary: 'List uploaded parts',
    description:
      'Lists the parts already stored for a draft video, so an interrupted upload can resume by sending only the missing parts.',
  })
  @ApiResponse({
    status: 200,
    description: 'Parts already stored',
    schema: {
      properties: {
        parts: {
          type: 'array',
          items: {
            properties: {
              part_number: { type: 'integer', example: 1 },
              etag: { type: 'string' },
              size: { type: 'integer', example: 67108864 },
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is no longer a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ parts: { part_number: number; etag: string; size: number }[] }> {
    const parts = await this.videosService.listParts(user.sub, publicId);
    return {
      parts: parts.map((p) => ({
        part_number: p.partNumber,
        etag: p.etag,
        size: p.size,
      })),
    };
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Closes the multipart upload with the uploaded parts, checks the stored size and starts processing; the video moves to processing.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload completed and processing enqueued',
    schema: {
      properties: {
        public_id: { type: 'string', example: 'AbCdEfGhIjK' },
        status: { type: 'string', enum: [VideoStatus.PROCESSING] },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is no longer a draft (upload already completed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'Stored file exceeds 10 GiB; the video is marked failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'Storage rejected the part list (missing part or wrong ETag); the video stays a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<{ public_id: string; status: VideoStatus }> {
    const video = await this.videosService.complete(
      user.sub,
      publicId,
      dto.parts.map((p) => ({ partNumber: p.part_number, etag: p.etag })),
    );
    return { public_id: video.public_id, status: video.status };
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video',
    description:
      "Returns the video's place in the status cycle (draft → processing → ready | failed) and, once processed, the extracted metadata; a failed video carries its processing error. Only the owner may read it.",
  })
  @ApiResponse({
    status: 200,
    description: 'Video status and metadata',
    schema: {
      properties: {
        public_id: { type: 'string', example: 'AbCdEfGhIjK' },
        status: { type: 'string', enum: Object.values(VideoStatus) },
        original_filename: { type: 'string', example: 'holiday.mov' },
        duration: { type: 'number', nullable: true, example: 3.04 },
        width: { type: 'integer', nullable: true, example: 1280 },
        height: { type: 'integer', nullable: true, example: 720 },
        video_codec: { type: 'string', nullable: true, example: 'h264' },
        audio_codec: { type: 'string', nullable: true, example: 'aac' },
        file_size: { type: 'integer', nullable: true, example: 123456 },
        container: {
          type: 'string',
          nullable: true,
          example: 'mov,mp4,m4a,3gp,3g2,mj2',
        },
        processing_error_code: {
          type: 'string',
          nullable: true,
          example: 'NO_VIDEO_STREAM',
        },
        processing_error_message: { type: 'string', nullable: true },
        created_at: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetails> {
    return this.videosService.getOwned(user.sub, publicId);
  }

  @Get(':publicId/media')
  @ApiOperation({
    summary: 'Get media URLs',
    description:
      'Returns short-lived presigned URLs, served directly by storage, for streaming the processed MP4 (supports HTTP Range), its thumbnail and a download as an attachment. Only for the owner of a ready video.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned media URLs',
    schema: {
      properties: {
        stream_url: { type: 'string', format: 'uri' },
        thumbnail_url: { type: 'string', format: 'uri' },
        download_url: { type: 'string', format: 'uri' },
        expires_in: { type: 'integer', example: 3600 },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video has not finished processing',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getMedia(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{
    stream_url: string;
    thumbnail_url: string;
    download_url: string;
    expires_in: number;
  }> {
    const urls = await this.videosService.getMediaUrls(user.sub, publicId);
    return {
      stream_url: urls.streamUrl,
      thumbnail_url: urls.thumbnailUrl,
      download_url: urls.downloadUrl,
      expires_in: urls.expiresIn,
    };
  }

  @Post(':publicId/reprocess')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Reprocess a failed video',
    description:
      'Sends a video that failed during processing back to the processing queue, clearing the stored error. Videos whose original no longer exists (abandoned upload, file over the size cap) cannot be reprocessed. Only the owner may request it.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing enqueued again',
    schema: {
      properties: {
        public_id: { type: 'string', example: 'AbCdEfGhIjK' },
        status: { type: 'string', enum: [VideoStatus.PROCESSING] },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'Video is not failed, or its original is gone (UPLOAD_ABANDONED, FILE_TOO_LARGE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async reprocess(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ public_id: string; status: VideoStatus }> {
    const video = await this.videosService.reprocess(user.sub, publicId);
    return { public_id: video.public_id, status: video.status };
  }
}
