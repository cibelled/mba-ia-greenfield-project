import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import {
  MAX_PRESIGN_PARTS_PER_REQUEST,
  MAX_UPLOAD_PART_NUMBER,
} from '../videos.constants';

export class PresignPartsDto {
  /** Part numbers to presign (1-based), up to 100 per request. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PRESIGN_PARTS_PER_REQUEST)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_UPLOAD_PART_NUMBER, { each: true })
  part_numbers: number[];
}
