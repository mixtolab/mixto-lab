/**
 * The places of the app that transform or write a password, read from the code (ADR 0207). Only the tests use
 * it.
 *
 * The common point is `hashPassword` of `password-hash.ts`: it is the only thing that builds the hash that is
 * saved (`password-writes.guard.test.ts` takes care there is no other). Two things are looked for, without
 * depending on the name of any app function:
 *
 * - who calls `hashPassword`;
 * - each write of the `password` column of `account` (`update(account).set({ password })` or
 *   `insert(account).values({ password })`). A single transformation may end in more than one
 *   write (changing the password or creating it, on resetting), and each branch is a place.
 *
 * `password-storage.test.ts` observes, while running with the app's cost, from which line each was called,
 * and demands having gone through all those this finds.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** `apps/web/src`, with the system separator at the end. */
export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..") + sep;

/** A place in the code: the file, relative to `src`, and its line. */
export type Site = `${string}:${number}`;

export interface SourceFile {
  name: string;
  text: string;
}

const isTestFile = (name: string) => /\.test\.tsx?$/.test(name);
const isTestingDir = (name: string) => name === "testing";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return isTestingDir(entry.name) ? [] : walk(path);
    return /\.(ts|tsx)$/.test(entry.name) && !isTestFile(entry.name) ? [path] : [];
  });
}

/** The app files: all of `src` except the tests and the `testing/` folders. */
export function appSources(): SourceFile[] {
  return walk(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join("/"),
    text: blankComments(readFileSync(path, "utf8")),
  }));
}

/**
 * Replaces each comment with spaces, without moving the lines: a `hashPassword(` inside a comment
 * is not a call. It respects strings, so as not to take the `//` of an address.
 */
export function blankComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? "";
    const next = text[i + 1] ?? "";
    if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i += 1;
      }
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** The argument of the call that opens at `open` (the parenthesis index), or null. */
function argumentAt(text: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/** Each call to `hashPassword` outside `password-hash.ts`, which defines it. */
export function hashCallSites(files: SourceFile[] = appSources()): Site[] {
  return files
    .filter((file) => file.name !== "server/auth/password-hash.ts")
    .flatMap((file) =>
      [...file.text.matchAll(/(?<![\w$.])hashPassword\s*\(/g)].map(
        (match): Site => `${file.name}:${lineAt(file.text, match.index)}`,
      ),
    );
}

/**
 * Each write of the `password` column of `account`. The line is that of `update` or `insert`, which
 * is the one that shows where it was called from.
 */
export function passwordWriteSites(files: SourceFile[] = appSources()): Site[] {
  return files.flatMap((file) =>
    [...file.text.matchAll(/\.\s*(update|insert)\s*\(\s*account\s*\)\s*\.\s*(set|values)\s*\(/g)]
      .filter((match) => {
        const argument = argumentAt(file.text, match.index + match[0].length - 1) ?? "";
        return /(?<![\w$.])password\s*[:,}]/.test(argument);
      })
      .map((match): Site => {
        const verb = match.index + match[0].indexOf(match[1] ?? "");
        return `${file.name}:${lineAt(file.text, verb)}`;
      }),
  );
}

/**
 * The first place of the app in a call stack: the one that is not a test, nor `testing/`, nor
 * outside `src` (vitest, drizzle). Null if there is none.
 */
export function appCallerIn(stack: string): Site | null {
  for (const match of stack.matchAll(/\(?((?:file:\/\/)?\/[^\s()]+?):(\d+):\d+\)?$/gm)) {
    const path = (match[1] ?? "").replace(/^file:\/\//, "");
    if (!path.startsWith(SRC)) continue;
    const name = relative(SRC, path).split(sep).join("/");
    if (isTestFile(name) || name.split("/").some(isTestingDir)) continue;
    return `${name}:${Number(match[2])}`;
  }
  return null;
}

/** A form `passwordWriteSites` cannot read, and so is forbidden (ADR 0207). */
export interface ForbiddenForm {
  site: Site;
  form: string;
}

/**
 * What the app may call of better-auth's `internalAdapter`, by file. None writes passwords; the
 * rest of the adapter (`updatePassword`, `linkAccount`, `createAccount`…) could, without going
 * through the writes `passwordWriteSites` reads.
 */
export const INTERNAL_ADAPTER_USES: Record<string, readonly string[]> = {
  "server/auth/start-session.ts": ["createSession", "findSession", "findUserById"],
};

/** The chained calls that follow the one closing at `close` (the parenthesis index). */
function chainAfter(text: string, close: number): { name: string; argument: string }[] {
  const links: { name: string; argument: string }[] = [];
  const link = /^\s*\??\.\s*([\w$]+)\s*\(/;
  let at = close + 1;
  for (;;) {
    const match = link.exec(text.slice(at, at + 200));
    if (!match) return links;
    const open = at + match[0].length - 1;
    const argument = argumentAt(text, open);
    if (argument === null) return links;
    links.push({ name: match[1] ?? "", argument });
    // What follows the parenthesis that closes this call.
    at = open + argument.length + 2;
  }
}

/**
 * Each string or template of the text, with where it starts and whether it is a template with
 * `sql`.
 */
function literalsIn(text: string): { index: number; body: string; sqlTag: boolean }[] {
  const found: { index: number; body: string; sqlTag: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? "";
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      const sqlTag =
        c === "`" && /\bsql(?:\s*\.\s*\w+)?\s*$/.test(text.slice(Math.max(0, i - 20), i));
      found.push({ index: i, body: text.slice(i + 1, j), sqlTag });
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return found;
}

/** A `.set(` or `.values(` over `account` that is read: an object with written keys. */
function unreadableObject(argument: string): string | null {
  const trimmed = argument.trim();
  if (!trimmed.startsWith("{")) return "el objeto de .set/.values no está a la vista";
  if (trimmed.includes("...")) return "el objeto de .set/.values trae `...`";
  if (/[{,]\s*(?:["'`][^"'`]*["'`]|\[[^\]]*\])\s*:/.test(trimmed)) {
    return "el objeto de .set/.values trae una clave entre comillas o calculada";
  }
  return null;
}

/**
 * The forms of writing the `account` password that `passwordWriteSites` does not see. No attempt is
 * made to read them: they are forbidden, and each prohibition has its example in
 * `password-writes.guard.test.ts`.
 *
 * - `update(account)`/`insert(account)` not followed by `.set(`/`.values(` in the same chain
 *   (`const q = tx.update(account); q.set(…)`), or whose object is not in view: without `{`, with
 *   `...`, or with a quoted or computed key.
 * - `onConflictDoUpdate` over `account`: its `set` writes without `.set(`.
 * - Hand-written SQL over `account`: an `sql` template naming `account` and `password`, or
 *   any string saying `update … account`, `insert into … account` or `set … password =`.
 * - better-auth's `internalAdapter` outside `INTERNAL_ADAPTER_USES`, and the library's
 *   `password.hash` function (`ctx.context.password`, `auth.$context`).
 */
export function forbiddenPasswordForms(files: SourceFile[] = appSources()): ForbiddenForm[] {
  const out: ForbiddenForm[] = [];
  const add = (file: SourceFile, index: number, form: string) =>
    out.push({ site: `${file.name}:${lineAt(file.text, index)}`, form });
  for (const file of files) {
    const { text } = file;
    for (const match of text.matchAll(/\.\s*(update|insert)\s*\(\s*account\s*\)/g)) {
      const [first, ...rest] = chainAfter(text, match.index + match[0].length - 1);
      const expected = match[1] === "update" ? "set" : "values";
      if (first?.name !== expected) {
        add(
          file,
          match.index,
          `${match[1]}(account) no sigue con .${expected}( en la misma cadena`,
        );
        continue;
      }
      const unreadable = unreadableObject(first.argument);
      if (unreadable) add(file, match.index, unreadable);
      if (rest.some((link) => /^on(?:ConflictDo|DuplicateKey)Update$/.test(link.name))) {
        add(file, match.index, "onConflictDoUpdate sobre account");
      }
    }
    for (const literal of literalsIn(text)) {
      const body = literal.body;
      if (literal.sqlTag && /\baccount\b/i.test(body) && /\bpassword\b/i.test(body)) {
        add(file, literal.index, "SQL a mano que nombra account y password");
      }
      if (
        /\b(?:update|insert\s+into)\s+(?:only\s+)?(?:"?\w+"?\s*\.\s*)?"?account"?(?![\w])/i.test(
          body,
        ) ||
        /\bset\b[\s\S]*?(?<![\w.])"?password"?\s*=/i.test(body)
      ) {
        add(file, literal.index, "SQL a mano que escribe account o password");
      }
    }
    const allowed = INTERNAL_ADAPTER_USES[file.name] ?? [];
    for (const match of text.matchAll(/internalAdapter(?:\s*\??\.\s*([\w$]+)\s*\()?/g)) {
      if (!allowed.includes(match[1] ?? "")) {
        add(
          file,
          match.index,
          `internalAdapter${match[1] ? `.${match[1]}` : ""} fuera de su lista`,
        );
      }
    }
    for (const match of text.matchAll(
      /\$context\b|\bcontext\s*\??\.\s*password\b|(?<![\w$])password\s*\??\.\s*(?:hash|verify)\s*\(/g,
    )) {
      add(file, match.index, "la función de contraseñas de better-auth, fuera de auth.ts");
    }
  }
  return out;
}
