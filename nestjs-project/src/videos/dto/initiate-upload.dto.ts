import {
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_VIDEO_SIZE_BYTES,
} from '../videos.constants';

export class InitiateUploadDto {
  /** Name of the file being uploaded. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename: string;

  /** Declared MIME type of the file. */
  @IsIn(ALLOWED_VIDEO_MIME_TYPES)
  mime_type: string;

  /** File size in bytes, up to 10 GiB. */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size: number;
}
