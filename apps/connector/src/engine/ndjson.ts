/** Longest line accepted from the engine, in UTF-16 code units (a broken stream must not grow forever). */
export const MAX_LINE_LENGTH = 1024 * 1024;

export class LineTooLongError extends Error {
  override readonly name = "LineTooLongError";
}

/**
 * Splits a byte stream into non-empty text lines (NDJSON). Lines may be split anywhere across
 * chunks, including inside a multi-byte UTF-8 character; `\r\n` endings are accepted. A last line
 * without a trailing newline is yielded too. Stopping the iteration cancels the stream.
 */
export async function* readLines(
  body: AsyncIterable<Uint8Array>,
  maxLineLength = MAX_LINE_LENGTH,
): AsyncGenerator<string, void, undefined> {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = stripCr(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (line.length > maxLineLength) throw new LineTooLongError("engine line too long");
      if (line.trim() !== "") yield line;
      newline = buffer.indexOf("\n");
    }
    if (buffer.length > maxLineLength) throw new LineTooLongError("engine line too long");
  }
  const last = stripCr(buffer + decoder.decode());
  if (last.trim() !== "") yield last;
}

function stripCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
