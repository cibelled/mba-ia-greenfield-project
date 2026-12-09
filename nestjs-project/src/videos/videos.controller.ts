import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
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
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { VideoStatus } from './entities/video-status.enum';
import { VideosService } from './videos.service';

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
}
