import type { EmailProviderKind, EmailProviderUpdateRequest } from '@bookorbit/types';
import { EMAIL_PROVIDER_KINDS } from '@bookorbit/types';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class UpdateEmailProviderDto implements EmailProviderUpdateRequest {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsIn(EMAIL_PROVIDER_KINDS)
  providerType?: EmailProviderKind;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  apiDomain?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  apiRegion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  fromName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  fromAddress?: string;

  @IsOptional()
  @IsBoolean()
  auth?: boolean;

  @IsOptional()
  @IsBoolean()
  ssl?: boolean;

  @IsOptional()
  @IsBoolean()
  startTls?: boolean;

  @IsOptional()
  @IsBoolean()
  tlsRejectUnauthorized?: boolean;
}
