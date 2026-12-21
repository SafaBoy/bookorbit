import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { conversionConfig } from '../../config/config';
import {
  ConversionFailedError,
  ConversionFormatNotSupportedError,
  ConversionPathNotAllowedError,
  ConversionSourceTooLargeError,
  ConversionWorkerUnavailableError,
} from './conversion.errors';

export interface ConversionWorkerInput {
  jobId: number;
  sourcePath: string;
  sourceFormat: string;
  targetFormat: string;
  outputPath: string;
}

export interface ConversionWorkerHealth {
  ok: boolean;
  tools: { ebookConvert: boolean; kepubify: boolean };
}

/** Worker errors are echoed into the UI, so only a short single-line slice is kept. */
function sanitizeMessage(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

@Injectable()
export class ConversionWorkerClient {
  constructor(@Inject(conversionConfig.KEY) private readonly config: ConfigType<typeof conversionConfig>) {}

  isConfigured(): boolean {
    return Boolean(this.config.workerUrl && this.config.workerToken);
  }

  health(): Promise<ConversionWorkerHealth> {
    return this.request<ConversionWorkerHealth>('/health', { method: 'GET' });
  }

  convert(input: ConversionWorkerInput): Promise<{ outputPath: string; sizeBytes: number }> {
    return this.request<{ outputPath: string; sizeBytes: number }>('/convert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    if (!this.config.workerUrl || !this.config.workerToken) {
      throw new ConversionWorkerUnavailableError('The conversion worker is not configured');
    }

    let response: Response;
    try {
      response = await fetch(`${this.config.workerUrl}${path}`, {
        ...init,
        // The bearer token goes with every request, so it must never follow a redirect elsewhere.
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        headers: { ...init.headers, Authorization: `Bearer ${this.config.workerToken}` },
      });
    } catch (error) {
      throw new ConversionWorkerUnavailableError('The conversion worker is unreachable', { cause: error });
    }

    if (response.ok) return (await readJson(response)) as T;

    const body = (await readJson(response)) as { error?: unknown } | null;
    const message =
      typeof body?.error === 'string' && body.error.trim() ? sanitizeMessage(body.error) : `The conversion worker returned ${response.status}`;

    if (response.status === 401) throw new ConversionWorkerUnavailableError('The conversion worker rejected the shared token');
    if (response.status === 403) throw new ConversionPathNotAllowedError(message);
    if (response.status === 413) throw new ConversionSourceTooLargeError(message);
    if (response.status === 400) throw new ConversionFormatNotSupportedError(message);
    if (response.status === 429 || response.status >= 500) throw new ConversionWorkerUnavailableError(message);
    throw new ConversionFailedError(message);
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
