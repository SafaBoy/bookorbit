import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PathNotAllowedError, resolveAllowedPath } from "../dist/paths.js";

function withRoot(run) {
  const root = mkdtempSync(join(tmpdir(), "converter-paths-"));
  try {
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("resolves a file inside the root", () => {
  withRoot((root) => {
    const file = join(root, "book.epub");
    writeFileSync(file, "x");

    assert.equal(resolveAllowedPath(root, file), file);
    assert.equal(resolveAllowedPath(root, "book.epub"), file);
  });
});

test("rejects a relative path escaping the root", () => {
  withRoot((root) => {
    mkdirSync(join(root, "sub"));
    assert.throws(() => resolveAllowedPath(root, "../outside"), PathNotAllowedError);
    assert.throws(() => resolveAllowedPath(join(root, "sub"), "../../outside"), PathNotAllowedError);
  });
});

test("rejects a symlink inside the root that points outside", () => {
  withRoot((root) => {
    const outside = mkdtempSync(join(tmpdir(), "converter-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "secret");
      symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

      assert.throws(() => resolveAllowedPath(root, "link.txt"), PathNotAllowedError);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("rejects an absolute path outside the root", () => {
  withRoot((root) => {
    assert.throws(() => resolveAllowedPath(root, "/etc/passwd"), PathNotAllowedError);
  });
});

test("allows a not-yet-created output whose parent is inside the root", () => {
  withRoot((root) => {
    mkdirSync(join(root, "out"));

    assert.equal(resolveAllowedPath(root, join(root, "out", "new.epub")), join(root, "out", "new.epub"));
    assert.throws(() => resolveAllowedPath(root, join(root, "missing", "new.epub")), PathNotAllowedError);
  });
});
