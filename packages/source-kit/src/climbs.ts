/**
 * Whether a path or a name written by a person can go up a folder. The connectors that build an
 * address with that text toward a server the person chooses (the API one and the remote file one)
 * use it: there is a single rule.
 */

const PERCENT_ESCAPE = /^%[0-9a-f]{2}$/i;

/**
 * Whether a character is a blank: spaces and controls (except the null byte, which cuts the
 * segment), `+`, which some services read as a space, and Unicode blanks (NBSP, BOM, the
 * ideographic space and the others `\s` knows, plus NEL). There are servers and address readers
 * that remove them.
 */
function isBlank(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  if ((point >= 0x01 && point <= 0x20) || point === 0x7f || point === 0x85) return true;
  return char === "+" || /^\s$/u.test(char);
}

/**
 * How many characters at the end of `out` are a blank, or 0. Each character is a decoded byte or a
 * character of the path. A Unicode blank may arrive written in UTF-8, in two or three bytes
 * (`%C2%A0`, `%EF%BB%BF`); it also counts loose in one byte (`%A0`), as Latin-1 would read it. The
 * overlong forms of UTF-8 do not count (ADR 0156, "Lo que se supone").
 */
function blankAtEnd(out: readonly string[], nulIsBlank: boolean): number {
  const byteAt = (back: number) => out[out.length - back]?.codePointAt(0) ?? -1;
  const [b1, b2, b3] = [byteAt(3), byteAt(2), byteAt(1)];
  const continues = (byte: number) => byte >= 0x80 && byte <= 0xbf;
  if (b1 >= 0xe0 && b1 <= 0xef && continues(b2) && continues(b3)) {
    const point = ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
    if (point >= 0x800 && isBlank(String.fromCodePoint(point))) return 3;
  }
  if (b2 >= 0xc2 && b2 <= 0xdf && continues(b3)) {
    const point = ((b2 & 0x1f) << 6) | (b3 & 0x3f);
    if (isBlank(String.fromCodePoint(point))) return 2;
  }
  const last = out[out.length - 1] ?? "";
  return isBlank(last) || (nulIsBlank && last === "\0") ? 1 : 0;
}

/**
 * The path as a service that decodes it and removes its blanks would read it, as many times as
 * needed and in any order: `%252F` and `%%32F` end up as `/`, and `%2%20e` as `.`. Each byte comes
 * out as a character, without looking at whether it forms valid UTF-8, so it fails with no text. It
 * walks the path only once: what comes out of a `%XX`, or what ends up together on removing a
 * blank, may complete another `%XX` or another blank with what came before, and is checked on the
 * spot. Neither `%` nor a hexadecimal digit is a blank or can be, and `%` is not a hexadecimal
 * digit: two steps never step on each other, so the order does not change the dots and slashes
 * left. Each step shortens what was read, so the walk is linear in the length of the path.
 *
 * The null byte cuts the segment for some servers and is removed for others: with `nulIsBlank` it
 * is read the second way.
 */
function readAsService(path: string, nulIsBlank: boolean): string {
  const out: string[] = [];
  for (const char of path) {
    out.push(char);
    for (;;) {
      const blank = blankAtEnd(out, nulIsBlank);
      if (blank > 0) {
        out.splice(-blank, blank);
        continue;
      }
      const tail = out.slice(-3).join("");
      if (out.length < 3 || !PERCENT_ESCAPE.test(tail)) break;
      out.splice(-3, 3, String.fromCharCode(Number.parseInt(tail.slice(1), 16)));
    }
  }
  return out.join("");
}

/**
 * Whether a segment, already without blanks, can be read as `.` or `..`: it is looked at up to the
 * first `;` (there are servers that remove what follows as segment parameters), `?`, `#` or null
 * byte.
 */
function isDotSegment(segment: string): boolean {
  const end = segment.search(/[;?#]|\0/);
  const name = end === -1 ? segment : segment.slice(0, end);
  return name === "." || name === "..";
}

/**
 * Whether the path can go up a folder for a service that decodes it, and perhaps removes its
 * blanks, before resolving the dots. The fully read path is looked at, split by `/` and by `\`, in
 * both ways of treating the null byte. That is enough for any number and order of decodings and
 * trims: the dots and slashes already seen halfway are still there at the end, and what is removed
 * at the end is no longer there. An encoded slash that leaves no dot segment (`a%2Fb`) is accepted
 * and travels as written (ADR 0156).
 */
export function climbs(path: string): boolean {
  return [false, true].some((nulIsBlank) =>
    readAsService(path, nulIsBlank).split(/[/\\]/).some(isDotSegment),
  );
}
