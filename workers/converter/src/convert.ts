import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { validateConversionPair, validateOutputFile } from "./validation.js";

export class SourceTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceTooLargeError";
  }
}

export interface ConvertInput {
  sourcePath: string;
  sourceFormat: string;
  targetFormat: string;
  outputPath: string;
  maxSourceBytes: number;
  timeoutMs: number;
}

export interface ConvertResult {
  outputPath: string;
  sizeBytes: number;
}

function commandFor(input: ConvertInput, tmpPath: string): string[] {
  if (input.targetFormat.toLowerCase() === "kepub") {
    return ["kepubify", "--outfile", tmpPath, input.sourcePath];
  }
  const args = ["ebook-convert", input.sourcePath, tmpPath];
  if (input.targetFormat.toLowerCase() === "pdf") {
    args.push("--output-profile", "tablet");
  }
  return args;
}

function runCommand(command: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${signal ?? `exit ${code}`}): ${stderr.trim()}`));
    });
  });
}

export async function convertFile(input: ConvertInput): Promise<ConvertResult> {
  validateConversionPair(input.sourceFormat, input.targetFormat);

  const source = await stat(input.sourcePath);
  if (source.size > input.maxSourceBytes) {
    throw new SourceTooLargeError(`Source is ${source.size} bytes, over the ${input.maxSourceBytes} byte limit: ${input.sourcePath}`);
  }

  await mkdir(dirname(input.outputPath), { recursive: true });
  const tmpPath = join(dirname(input.outputPath), `.${basename(input.outputPath)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const [command, ...args] = commandFor(input, tmpPath);
    await runCommand(command, args, input.timeoutMs);
    validateOutputFile(tmpPath, input.targetFormat);
    await rename(tmpPath, input.outputPath);
    const output = await stat(input.outputPath);
    return { outputPath: input.outputPath, sizeBytes: output.size };
  } finally {
    await unlink(tmpPath).catch(() => {});
  }
}
