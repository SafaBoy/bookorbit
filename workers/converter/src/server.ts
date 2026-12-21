import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";

import type { ConverterConfig } from "./config.js";
import { SourceTooLargeError, type ConvertInput, type ConvertResult } from "./convert.js";
import { PathNotAllowedError, resolveAllowedPath } from "./paths.js";
import { UnsupportedConversionError, validateConversionPair } from "./validation.js";

const MAX_BODY_BYTES = 1024 * 1024;

export interface ServerDeps {
  config: ConverterConfig;
  tools: { ebookConvert: boolean; kepubify: boolean };
  convert: (input: ConvertInput) => Promise<ConvertResult>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
  response.end(payload);
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(provided).digest();
  return timingSafeEqual(a, b);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
}

function parseConvertRequest(body: unknown): Omit<ConvertInput, "maxSourceBytes" | "timeoutMs"> & { jobId: number } {
  if (typeof body !== "object" || body === null) throw new HttpError(400, "Invalid conversion request");
  const record = body as Record<string, unknown>;
  const strings = ["sourcePath", "sourceFormat", "targetFormat", "outputPath"] as const;
  if (!Number.isInteger(record.jobId)) throw new HttpError(400, "jobId must be an integer");
  for (const key of strings) {
    if (typeof record[key] !== "string" || record[key] === "") throw new HttpError(400, `${key} is required`);
  }
  return {
    jobId: record.jobId as number,
    sourcePath: record.sourcePath as string,
    sourceFormat: record.sourceFormat as string,
    targetFormat: record.targetFormat as string,
    outputPath: record.outputPath as string,
  };
}

function statusFor(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof PathNotAllowedError) return 403;
  if (error instanceof UnsupportedConversionError) return 400;
  if (error instanceof SourceTooLargeError) return 413;
  return 422;
}

async function handleConvert(request: IncomingMessage, response: ServerResponse, deps: ServerDeps): Promise<void> {
  const authorization = request.headers.authorization ?? "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined;
  if (!tokenMatches(deps.config.token, provided)) {
    json(response, 401, { error: "Unauthorized" });
    return;
  }

  const parsed = parseConvertRequest(await readBody(request));
  const sourcePath = resolveAllowedPath(deps.config.booksRoot, parsed.sourcePath);
  const outputPath = resolveAllowedPath(deps.config.outputRoot, parsed.outputPath);
  validateConversionPair(parsed.sourceFormat, parsed.targetFormat);

  const result = await deps.convert({
    ...parsed,
    sourcePath,
    outputPath,
    maxSourceBytes: deps.config.maxSourceBytes,
    timeoutMs: deps.config.requestTimeoutMs,
  });
  json(response, 200, result);
}

export function createServer(deps: ServerDeps): ReturnType<typeof createHttpServer> {
  return createHttpServer((request, response) => {
    void (async () => {
      try {
        if (request.method === "GET" && request.url === "/health") {
          json(response, 200, { ok: true, tools: deps.tools });
          return;
        }
        if (request.method === "POST" && request.url === "/convert") {
          await handleConvert(request, response, deps);
          return;
        }
        json(response, 404, { error: "Not found" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Conversion failed";
        json(response, statusFor(error), { error: message });
      }
    })();
  });
}
