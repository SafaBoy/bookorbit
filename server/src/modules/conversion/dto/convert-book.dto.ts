import { IsIn } from 'class-validator';
import { CONVERSION_TARGET_FORMATS, type ConversionTargetFormat } from '@bookorbit/types';

export class ConvertBookDto {
  @IsIn(CONVERSION_TARGET_FORMATS)
  targetFormat: ConversionTargetFormat;
}
