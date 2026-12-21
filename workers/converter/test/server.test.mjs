import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createServer } from "../dist/server.js";

function withServer(run) {
  const root = mkdtempSync(join(tmpdir(), "converter-server-"));
  const booksRoot = join(root, "books");
  const outputRoot = join(root, "conversions");
  mkdirSync(booksRoot);
  mkdirSync(outputRoot);
  writeFileSync(join(booksRoot, "book.epub"), "PK\u0003\u0004");
  const config = {
    token: "secret-token",
    booksRoot,
    outputRoot,
    maxSourceBytes: 1024,
    requestTimeoutMs: 1000,
    port: 0,
  };
  const converted = [];
  const server = createServer({
    config,
    tools: { ebookConvert: true, kepubify: true },
    convert: async (input) => {
      converted.push(input);
      return { outputPath: input.outputPath, sizeBytes: 42 };
    },
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", async () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      try {
        await run({ base, booksRoot, outputRoot, converted });
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        server.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
}

function postConvert(base, body, token) {
  return fetch(`${base}/convert`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
}

test("GET /health is unauthenticated and lists the tools", () =>
  withServer(async ({ base }) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, tools: { ebookConvert: true, kepubify: true } });
  }));

test("POST /convert without a token is 401", () =>
  withServer(async ({ base, booksRoot, outputRoot }) => {
    const response = await postConvert(
      base,
      { jobId: 1, sourcePath: join(booksRoot, "book.epub"), sourceFormat: "epub", targetFormat: "pdf", outputPath: join(outputRoot, "out.pdf") },
      undefined,
    );
    assert.equal(response.status, 401);
  }));

test("POST /convert with a wrong token is 401", () =>
  withServer(async ({ base, booksRoot, outputRoot }) => {
    const response = await postConvert(
      base,
      { jobId: 1, sourcePath: join(booksRoot, "book.epub"), sourceFormat: "epub", targetFormat: "pdf", outputPath: join(outputRoot, "out.pdf") },
      "wrong",
    );
    assert.equal(response.status, 401);
  }));

test("POST /convert with the right token converts a supported pair", () =>
  withServer(async ({ base, booksRoot, outputRoot, converted }) => {
    const outputPath = join(outputRoot, "out.pdf");
    const response = await postConvert(
      base,
      { jobId: 7, sourcePath: join(booksRoot, "book.epub"), sourceFormat: "epub", targetFormat: "pdf", outputPath },
      "secret-token",
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { outputPath, sizeBytes: 42 });
    assert.equal(converted.length, 1);
    assert.equal(converted[0].jobId, 7);
  }));

test("POST /convert with a path outside the roots is 403", () =>
  withServer(async ({ base, booksRoot, outputRoot }) => {
    const response = await postConvert(
      base,
      { jobId: 1, sourcePath: "/etc/passwd", sourceFormat: "epub", targetFormat: "pdf", outputPath: join(outputRoot, "out.pdf") },
      "secret-token",
    );
    assert.equal(response.status, 403);

    const outputResponse = await postConvert(
      base,
      { jobId: 1, sourcePath: join(booksRoot, "book.epub"), sourceFormat: "epub", targetFormat: "pdf", outputPath: "/tmp/out.pdf" },
      "secret-token",
    );
    assert.equal(outputResponse.status, 403);
  }));

test("POST /convert with an unsupported pair is 400", () =>
  withServer(async ({ base, booksRoot, outputRoot }) => {
    const response = await postConvert(
      base,
      { jobId: 1, sourcePath: join(booksRoot, "book.epub"), sourceFormat: "epub", targetFormat: "epub", outputPath: join(outputRoot, "out.epub") },
      "secret-token",
    );
    assert.equal(response.status, 400);
  }));
