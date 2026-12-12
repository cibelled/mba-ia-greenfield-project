import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_UPLOAD_PART_NUMBER } from '../videos.constants';

export class CompletedPartDto {
  /** Part number (1-based). */
  @IsInt()
  @Min(1)
  @Max(MAX_UPLOAD_PART_NUMBER)
  part_number: number;

  /** ETag storage returned when the part was uploaded. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its ETag; order does not matter. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_UPLOAD_PART_NUMBER)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
