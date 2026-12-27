import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../log.js";

export interface PageFile {
  readonly type: string;
  readonly body: Buffer;
}
/** The files of the page by their path. */
export type Page = ReadonlyMap<string, PageFile>;

const FILES = [
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/page.js", "page.js", "text/javascript; charset=utf-8"],
  ["/page.css", "page.css", "text/css; charset=utf-8"],
] as const;

/** Reads the built page (`build:page`). Without it the connector does the rest of its work. */
export function loadPage(folder: string, log: Logger): Page {
  try {
    return new Map(
      FILES.map(([path, file, type]) => [path, { type, body: readFileSync(join(folder, file)) }]),
    );
  } catch (error) {
    // `code` only: the message contains a path of this PC.
    log.warn({ code: (error as NodeJS.ErrnoException).code }, "the local page is not built");
    return new Map();
  }
}
