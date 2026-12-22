import type { Readable } from 'node:stream';

import { MailTransportError } from './mail-transport';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_MESSAGE_CHARS = 300;

export interface PostJsonInput {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs?: number;
}

export interface PostJsonResponse {
  status: number;
  body: unknown;
  text: string;
  headers: Record<string, string>;
}

export class MailTransportProbeUnavailableError extends MailTransportError {
  constructor(message: string) {
    super(message, { retryable: false });
    this.name = 'MailTransportProbeUnavailableError';
  }
}

export async function probeFetch(url: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new MailTransportError('Provider took too long', { retryable: false, indeterminate: true });
    }
    throw new MailTransportError(error instanceof Error ? error.message : 'Network error', { retryable: true });
  }
}

export async function postJson({ url, headers, body, timeoutMs = DEFAULT_TIMEOUT_MS }: PostJsonInput): Promise<PostJsonResponse> {
  const response = await probeFetch(
    url,
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
    timeoutMs,
  );

  const text = await response.text();
  const responseHeaders: Record<string, string> = {};
  response.headers?.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });
  return { status: response.status, body: parseJson(text), text, headers: responseHeaders };
}

export function providerMessage(body: unknown, fallback: string): string {
  const message = extractMessage(body) ?? fallback;
  return message.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE_CHARS);
}

export function httpTransportError(status: number, message: string): MailTransportError {
  const retryable = status === 408 || status === 429 || status >= 500;
  return new MailTransportError(message, { retryable, statusCode: status });
}

export async function readAttachmentStream(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buffer.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new MailTransportError('Attachment is larger than ' + maxBytes + ' bytes', { retryable: false });
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof MailTransportError) throw error;
    stream.destroy();
    throw new MailTransportError('Could not read attachment: ' + (error instanceof Error ? error.message : 'unknown error'), {
      retryable: false,
    });
  }
  return Buffer.concat(chunks);
}

export async function encodeAttachments(
  attachments: Array<{ filename: string; contentType?: string; open(): Promise<Readable> }> | undefined,
  maxBytes = 25 * 1024 * 1024,
): Promise<Array<{ filename: string; contentType?: string; content: string }>> {
  const encoded: Array<{ filename: string; contentType?: string; content: string }> = [];
  if (!attachments) return encoded;
  for (const attachment of attachments) {
    const buffer = await readAttachmentStream(await attachment.open(), maxBytes);
    encoded.push({ filename: attachment.filename, contentType: attachment.contentType, content: buffer.toString('base64') });
  }
  return encoded;
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractMessage(body: unknown): string | null {
  if (typeof body === 'string') return body.trim() ? body : null;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  for (const key of ['message', 'error', 'Error', 'Message']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  const errors = record.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0];
    if (typeof first === 'string' && first.trim()) return first;
    if (first && typeof first === 'object' && typeof (first as Record<string, unknown>).message === 'string') {
      return (first as Record<string, string>).message;
    }
  }
  return null;
}
