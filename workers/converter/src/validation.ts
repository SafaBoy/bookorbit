import { closeSync, openSync, readSync, statSync } from "node:fs";

import { conversionTargetsFor, isConversionTargetFormat } from "@bookorbit/types";

export class UnsupportedConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedConversionError";
  }
}

export class ConversionOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversionOutputError";
  }
}

export function validateConversionPair(sourceFormat: string, targetFormat: string): void {
  const target = targetFormat.toLowerCase();
  const source = sourceFormat.toLowerCase();
  if (!isConversionTargetFormat(target) || !conversionTargetsFor(source).includes(target)) {
    throw new UnsupportedConversionError(`Unsupported conversion: ${sourceFormat} -> ${targetFormat}`);
  }
}

const MAGIC: Partial<Record<string, string[]>> = {
  epub: ["PK"],
  kepub: ["PK"],
  pdf: ["%PDF-"],
};

function head(path: string, length: number): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, read).toString("latin1");
  } finally {
    closeSync(fd);
  }
}

export function validateOutputFile(path: string, targetFormat: string): void {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new ConversionOutputError(`Conversion output is missing: ${path}`);
  }
  if (size === 0) throw new ConversionOutputError(`Conversion output is empty: ${path}`);

  const expected = MAGIC[targetFormat.toLowerCase()];
  if (!expected) return;
  const prefix = head(path, Math.max(...expected.map((magic) => magic.length)));
  if (!expected.some((magic) => prefix.startsWith(magic))) {
    throw new ConversionOutputError(`Conversion output for ${targetFormat} has unexpected content: ${path}`);
  }
}
