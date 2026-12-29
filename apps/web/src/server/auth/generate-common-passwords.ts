/**
 * Builds `./common-passwords.ts`, the list of common passwords that travels with the app (ADR
 * 0096). It is run by hand, with the source downloaded apart, and leaves the file ready for the
 * repo:
 *
 * curl -sSL -o fuente.txt <SOURCE.url>
 * pnpm --filter @mixto/web exec tsx src/server/auth/generate-common-passwords.ts fuente.txt
 *
 * The source is pinned by its commit and its SHA-256: if the downloaded file is not that one, it
 * writes nothing. With the same source, the result is the same byte for byte.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { comparisonKey, letterCore, listHash } from "./password-words";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";

export const SOURCE = {
  project: "SecLists, de Daniel Miessler (licencia MIT)",
  commit: "64e7d0b910015fa4e8dffa9fed7aba7d73e4673d",
  path: "Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt",
  url: "https://raw.githubusercontent.com/danielmiessler/SecLists/64e7d0b910015fa4e8dffa9fed7aba7d73e4673d/Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt",
  sha256: "424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51",
} as const;

/** The most frequent ones that meet the password length: they are rejected as is. */
export const WHOLE_COUNT = 10_000;
/** The most frequent ones of any length that start and end with a letter: the common core. */
export const CORE_COUNT = 10_000;

const MIT_NOTICE = `MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** From the source, in its order (from most used to least), the two lists of fingerprints. */
export function selectLists(source: string): { whole: string[]; core: string[] } {
  const whole = new Set<string>();
  const core = new Set<string>();
  for (const line of source.split("\n")) {
    const key = comparisonKey(line.replace(/\r$/, ""));
    if (key === "") continue;
    if (
      whole.size < WHOLE_COUNT &&
      key.length >= PASSWORD_MIN_LENGTH &&
      key.length <= PASSWORD_MAX_LENGTH
    ) {
      whole.add(listHash(key));
    }
    if (core.size < CORE_COUNT && letterCore(key) === key) core.add(listHash(key));
    if (whole.size >= WHOLE_COUNT && core.size >= CORE_COUNT) break;
  }
  return { whole: [...whole], core: [...core] };
}

const PER_LINE = 6;

function block(hashes: string[]): string {
  const lines: string[] = [];
  for (let i = 0; i < hashes.length; i += PER_LINE) {
    lines.push(hashes.slice(i, i + PER_LINE).join(""));
  }
  return lines.join("\n");
}

export function renderModule(lists: { whole: string[]; core: string[] }): string {
  const notice = MIT_NOTICE.split("\n")
    .map((line) => (line === "" ? " *" : ` *   ${line}`))
    .join("\n");
  return `/**
 * Contraseñas comunes, como huellas (ADR 0096). Archivo armado por
 * \`./generate-common-passwords.ts\`: no se edita a mano.
 *
 * Fuente: ${SOURCE.project}, commit ${SOURCE.commit},
 * \`${SOURCE.path}\`
 * (SHA-256 ${SOURCE.sha256}).
 * Los datos de esa lista vienen de los diez millones de contraseñas que Mark Burnett publicó en
 * 2015 y dejó en el dominio público ("I am releasing to the public domain").
 *
 * - \`WHOLE\`: las ${lists.whole.length} más usadas que cumplen el largo de la contraseña.
 * - \`CORE\`: las ${lists.core.length} más usadas de cualquier largo que empiezan y terminan en letra.
 *
 * Cada huella son los primeros 64 bits, en hex, del SHA-256 de la contraseña en su forma de
 * comparar (\`comparisonKey\`). Se guardan huellas y no el texto: la lista trae marcas, nombres
 * ajenos y groserías que no van escritas en el repo.
 *
 * Aviso de la licencia de la fuente:
 *
${notice}
 */

export const WHOLE = \`
${block(lists.whole)}
\`;

export const CORE = \`
${block(lists.core)}
\`;
`;
}

// The path goes resolved: called through a link, without resolving it it would do nothing and exit
// with 0. It is the same question as `deploy/llamado-directo.mjs`, which a package cannot import.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error(
      "Uso: tsx src/server/auth/generate-common-passwords.ts <fuente.txt> (ver SOURCE.url)",
    );
    process.exit(2);
  }
  const bytes = readFileSync(file);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== SOURCE.sha256) {
    console.error(`La fuente no es la fijada: su SHA-256 es ${digest}, no ${SOURCE.sha256}.`);
    process.exit(1);
  }
  const lists = selectLists(bytes.toString("utf8"));
  const out = fileURLToPath(new URL("./common-passwords.ts", import.meta.url));
  writeFileSync(out, renderModule(lists));
  console.log(`Escrito ${out}: ${lists.whole.length} enteras y ${lists.core.length} de centro.`);
}
