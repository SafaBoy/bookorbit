import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

export class PathNotAllowedError extends Error {
  constructor(requested: string) {
    super(`Path is outside the allowed roots: ${requested}`);
    this.name = "PathNotAllowedError";
  }
}

function realpathOrThrow(requested: string): string {
  try {
    return realpathSync(requested);
  } catch {
    throw new PathNotAllowedError(requested);
  }
}

// Resolves a requested path and requires the real location to stay inside root. The root is
// realpathed too, so a root reached through a symlink still compares correctly. A path that does
// not exist yet (a conversion output) is checked through its parent directory.
export function resolveAllowedPath(root: string, requested: string): string {
  const resolvedRoot = realpathOrThrow(resolve(root));
  const candidate = resolve(root, requested);
  const resolved = (() => {
    try {
      return realpathSync(candidate);
    } catch {
      const parent = realpathOrThrow(dirname(candidate));
      return join(parent, basename(candidate));
    }
  })();

  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + sep)) {
    throw new PathNotAllowedError(requested);
  }
  return resolved;
}
