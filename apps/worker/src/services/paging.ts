import { z } from "zod";
import { fromB64url, toB64url, utf8Bytes } from "../lib/encoding.js";
import type { PageCursor } from "./ports.js";

// Paging of lists ordered newest first by (at, id). The cursor is the last row of the page before,
// so pages have no gaps or duplicates, also when rows share a timestamp.

export interface Page<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}

const CURSOR = /^(\d{1,15})\.([0-9a-f-]{36})$/;

export const encodeCursor = ({ at, id }: PageCursor): string =>
  toB64url(utf8Bytes(`${String(at)}.${id}`));

/** Undefined for anything `encodeCursor` did not make. */
export function decodeCursor(text: string): PageCursor | undefined {
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(fromB64url(text));
  } catch {
    return undefined; // not base64url
  }
  const [, at, id] = CURSOR.exec(decoded) ?? [];
  if (at === undefined || !z.uuid().safeParse(id).success || id === undefined) return undefined;
  return { at: Number(at), id };
}

/** Reads one row more than asked for, to know whether there is a next page. */
export async function readPage<T extends PageCursor>(
  limit: number,
  read: (limit: number) => Promise<T[]>,
): Promise<Page<T>> {
  const rows = await read(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const more = rows.length > limit && last !== undefined;
  return { items, nextCursor: more ? encodeCursor(last) : null };
}
