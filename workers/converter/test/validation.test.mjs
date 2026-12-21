import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConversionOutputError, UnsupportedConversionError, validateConversionPair, validateOutputFile } from "../dist/validation.js";

function withFile(contents, run) {
  const dir = mkdtempSync(join(tmpdir(), "converter-validation-"));
  const file = join(dir, "output.bin");
  writeFileSync(file, contents);
  try {
    return run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("accepts a supported conversion pair", () => {
  assert.doesNotThrow(() => validateConversionPair("pdf", "epub"));
  assert.doesNotThrow(() => validateConversionPair("EPUB", "KEPUB"));
});

test("rejects unsupported conversion pairs", () => {
  assert.throws(() => validateConversionPair("epub", "epub"), UnsupportedConversionError);
  assert.throws(() => validateConversionPair("pdf", "mobi"), UnsupportedConversionError);
  assert.throws(() => validateConversionPair("unknown", "epub"), UnsupportedConversionError);
});

test("accepts a zip-looking epub and rejects it for pdf", () => {
  withFile("PK\u0003\u0004rest of zip", (file) => {
    assert.doesNotThrow(() => validateOutputFile(file, "epub"));
    assert.throws(() => validateOutputFile(file, "pdf"), ConversionOutputError);
  });
});

test("accepts a %PDF- header for pdf", () => {
  withFile("%PDF-1.7\n...", (file) => {
    assert.doesNotThrow(() => validateOutputFile(file, "pdf"));
  });
});

test("rejects an empty output file", () => {
  withFile("", (file) => {
    assert.throws(() => validateOutputFile(file, "epub"), ConversionOutputError);
  });
});
