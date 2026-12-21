export interface ConverterConfig {
  token: string;
  booksRoot: string;
  outputRoot: string;
  maxSourceBytes: number;
  requestTimeoutMs: number;
  port: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ConverterConfig {
  const token = env.CONVERTER_TOKEN?.trim();
  if (!token) throw new Error("CONVERTER_TOKEN is required");

  return {
    token,
    booksRoot: env.CONVERTER_BOOKS_ROOT || "/books",
    outputRoot: env.CONVERTER_OUTPUT_ROOT || "/data/conversions",
    maxSourceBytes: positiveInt(env.CONVERTER_MAX_SOURCE_BYTES, 268435456),
    requestTimeoutMs: positiveInt(env.CONVERTER_REQUEST_TIMEOUT_MS, 600000),
    port: positiveInt(env.PORT, 8788),
  };
}
