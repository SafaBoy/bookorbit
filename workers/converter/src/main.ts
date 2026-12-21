import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

import pino from "pino";

import { loadConfig } from "./config.js";
import { convertFile } from "./convert.js";
import { createServer } from "./server.js";

function hasCommand(name: string): boolean {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

const logger = pino({ name: "converter-worker" });
const config = loadConfig(process.env);
const server = createServer({
  config,
  tools: { ebookConvert: hasCommand("ebook-convert"), kepubify: hasCommand("kepubify") },
  convert: convertFile,
});

server.listen(config.port, "0.0.0.0", () => {
  logger.info({ port: config.port, booksRoot: config.booksRoot, outputRoot: config.outputRoot }, "converter worker listening");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    logger.info({ signal }, "converter worker stopping");
    server.close(() => process.exit(0));
  });
}
