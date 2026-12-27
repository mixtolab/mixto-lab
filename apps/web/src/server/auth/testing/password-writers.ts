/**
 * Los lugares de la app que transforman o escriben una contraseña, leídos del código (ADR 0207). Solo lo usan las pruebas.
 *
 * El punto común es `hashPassword` de `password-hash.ts`: es lo único que arma el hash que se
 * guarda (`password-writes.guard.test.ts` cuida que no haya otro). Se buscan dos cosas, sin
 * depender del nombre de ninguna función de la app:
 *
 * - quién llama a `hashPassword`;
 * - cada escritura de la columna `password` de `account` (`update(account).set({ password })` o
 *   `insert(account).values({ password })`). Una misma transformación puede terminar en más de una
 *   escritura (cambiar la contraseña o crearla, al restablecer), y cada rama es un lugar.
 *
 * `password-storage.test.ts` observa, mientras corre con el costo de la app, desde qué línea se
 * llamó a cada una, y exige haber pasado por todas las que encuentra esto.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** `apps/web/src`, con la barra del sistema al final. */
export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..") + sep;

/** Un lugar del código: el archivo, relativo a `src`, y su línea. */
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

/** Los archivos de la app: todo `src` menos las pruebas y las carpetas `testing/`. */
export function appSources(): SourceFile[] {
  return walk(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join("/"),
    text: blankComments(readFileSync(path, "utf8")),
  }));
}

/**
 * Cambia cada comentario por espacios, sin mover las líneas: un `hashPassword(` dentro de un
 * comentario no es una llamada. Respeta las cadenas, para no tomar `//` de una dirección.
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

/** El argumento de la llamada que abre en `open` (el índice del paréntesis), o nulo. */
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

/** Cada llamada a `hashPassword` fuera de `password-hash.ts`, que la define. */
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
 * Cada escritura de la columna `password` de `account`. La línea es la de `update` o `insert`,
 * que es la que se ve desde dónde se llamó.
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
 * El primer lugar de la app en una pila de llamadas: el que no es una prueba, ni `testing/`, ni
 * de fuera de `src` (vitest, drizzle). Nulo si no hay ninguno.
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

/** Una forma que `passwordWriteSites` no sabe leer, y por eso se prohíbe (ADR 0207). */
export interface ForbiddenForm {
  site: Site;
  form: string;
}

/**
 * Lo que la app puede llamar del `internalAdapter` de better-auth, por archivo. Ninguno escribe
 * contraseñas; el resto del adaptador (`updatePassword`, `linkAccount`, `createAccount`…) sí
 * podría, sin pasar por las escrituras que lee `passwordWriteSites`.
 */
export const INTERNAL_ADAPTER_USES: Record<string, readonly string[]> = {
  "server/auth/start-session.ts": ["createSession", "findSession", "findUserById"],
};

/** Las llamadas encadenadas que siguen a la que cierra en `close` (el índice del paréntesis). */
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
    // Lo que sigue al paréntesis que cierra esta llamada.
    at = open + argument.length + 2;
  }
}

/** Cada cadena o plantilla del texto, con dónde empieza y si es una plantilla con `sql`. */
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

/** Un `.set(` o `.values(` sobre `account` que sí se lee: un objeto con claves escritas. */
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
 * Las formas de escribir la contraseña de `account` que `passwordWriteSites` no ve. No se intenta
 * leerlas: se prohíben, y cada prohibición tiene su ejemplo en `password-writes.guard.test.ts`.
 *
 * - `update(account)`/`insert(account)` que no sigue con `.set(`/`.values(` en la misma cadena
 *   (`const q = tx.update(account); q.set(…)`), o cuyo objeto no está a la vista: sin `{`, con
 *   `...`, o con una clave entre comillas o calculada.
 * - `onConflictDoUpdate` sobre `account`: su `set` escribe sin `.set(`.
 * - SQL escrito a mano sobre `account`: una plantilla `sql` que nombra `account` y `password`, o
 *   cualquier cadena que diga `update … account`, `insert into … account` o `set … password =`.
 * - El `internalAdapter` de better-auth fuera de `INTERNAL_ADAPTER_USES`, y la función
 *   `password.hash` de la librería (`ctx.context.password`, `auth.$context`).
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
