import { Body, Controller, Get, Param, ParseIntPipe, Post, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { Permission, type BookFormatsResponse, type ConversionJobStatusResponse } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { ConversionService } from './conversion.service';
import { ConvertBookDto } from './dto/convert-book.dto';

@Controller('books')
export class ConversionController {
  constructor(private readonly conversion: ConversionService) {}

  @Get(':bookId/formats')
  @RequirePermission(Permission.LibraryDownload)
  formats(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser): Promise<BookFormatsResponse> {
    return this.conversion.formats(bookId, user);
  }

  @Post(':bookId/convert')
  @RequirePermission(Permission.LibraryDownload)
  convert(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: ConvertBookDto, @CurrentUser() user: RequestUser): Promise<{ jobId: number }> {
    return this.conversion.convert(bookId, dto.targetFormat, user);
  }

  @Get(':bookId/conversions/:jobId')
  @RequirePermission(Permission.LibraryDownload)
  status(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('jobId', ParseIntPipe) jobId: number,
    @CurrentUser() user: RequestUser,
  ): Promise<ConversionJobStatusResponse> {
    return this.conversion.status(bookId, jobId, user);
  }

  @Get(':bookId/download/:format')
  @RequirePermission(Permission.LibraryDownload)
  @RouteConfig({ compress: false })
  download(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('format') format: string,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ jobId: number } | void> {
    return this.conversion.download(bookId, format, user, reply);
  }
}
