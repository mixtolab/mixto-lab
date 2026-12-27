/**
 * Qué contraseña nueva se acepta (SA-04, ADR 0096). Rige igual en los cuatro caminos que ponen
 * una: el primer arranque, la invitación, la pantalla de cuenta y el enlace para elegir otra (que
 * también es el del comando de consola).
 *
 * 1. Largo de `PASSWORD_MIN_LENGTH` a `PASSWORD_MAX_LENGTH`, sin reglas de composición.
 * 2. **No es de las comunes.** Ni tal cual (`WHOLE`), ni una común de cualquier largo rellenada
 *    con números o símbolos en las puntas (`CORE`): `"Password123456!"` cae por `password`. La
 *    lista viaja con la app (`./common-passwords`); no se le pregunta nada a internet.
 * 3. **No se arma con las palabras del contexto**: el correo de la persona y sus partes, su nombre
 *    y sus partes, y el nombre del producto. Sacando esas palabras, lo que queda tiene que cumplir
 *    el largo y no ser común. `"mixto12345678"` no pasa; una frase larga que además lleva el
 *    nombre, sí. Las palabras de menos de `MIN_CONTEXT_WORD` letras y el final del dominio (`com`,
 *    `org`) no cuentan: aparecen dentro de cualquier frase ("como", "mañana").
 *
 * Se compara sin tildes ni mayúsculas (`comparisonKey`).
 */
import { CORE, WHOLE } from "./common-passwords";
import { comparisonKey, LIST_HASH_HEX, letterCore, listHash } from "./password-words";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";

/** Por qué no se acepta una contraseña. Va en `details.problem` del `validation_failed`. */
export type PasswordProblem = "too_short" | "too_long" | "common" | "context";

/** Las palabras de quien elige la contraseña. Faltan si el camino todavía no las conoce. */
export interface PasswordContext {
  email?: string | undefined;
  name?: string | undefined;
}

/** El nombre del producto: es palabra del contexto en toda instalación. */
export const PRODUCT_WORDS: readonly string[] = ["mixto"];

/**
 * Una palabra del contexto más corta que esto no se saca. Con 3, "ana" se sacaba de "mañana" y
 * "com" de "como", y una frase propia como "como comer compota" se rechazaba.
 */
export const MIN_CONTEXT_WORD = 4;

function hashSet(block: string): Set<string> {
  const hex = block.replace(/\s+/g, "");
  const out = new Set<string>();
  for (let i = 0; i < hex.length; i += LIST_HASH_HEX) out.add(hex.slice(i, i + LIST_HASH_HEX));
  return out;
}

let lists: { whole: Set<string>; core: Set<string> } | undefined;

/** Las dos listas, armadas la primera vez que hacen falta. */
function commonLists() {
  lists ??= { whole: hashSet(WHOLE), core: hashSet(CORE) };
  return lists;
}

/** ¿Es común, tal cual o rellenada en las puntas? Recibe la forma de comparar. */
function isCommonKey(key: string): boolean {
  const { whole, core } = commonLists();
  if (whole.has(listHash(key))) return true;
  const center = letterCore(key);
  return center !== "" && core.has(listHash(center));
}

/** Las palabras del contexto en su forma de comparar, de la más larga a la más corta. */
export function contextWords(context: PasswordContext): string[] {
  const words = new Set<string>();
  const add = (text: string | undefined) => {
    if (text === undefined) return;
    const key = comparisonKey(text.trim());
    if (key.length >= MIN_CONTEXT_WORD) words.add(key);
  };
  const addWithParts = (text: string | undefined) => {
    if (text === undefined) return;
    add(text);
    for (const part of comparisonKey(text).split(/[^\p{L}\p{N}]+/u)) add(part);
  };
  if (context.email !== undefined) {
    const at = context.email.lastIndexOf("@");
    const local = at < 0 ? context.email : context.email.slice(0, at);
    // El final del dominio (`com`, `cl`, `example`) es de todos, no de la persona.
    const domain = at < 0 ? "" : context.email.slice(at + 1).replace(/\.[^.]*$/, "");
    add(context.email);
    addWithParts(local);
    addWithParts(domain);
  }
  addWithParts(context.name);
  for (const word of PRODUCT_WORDS) add(word);
  return [...words].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** Lo que queda de la contraseña al sacar todas las palabras del contexto, todas las veces. */
function withoutContext(key: string, words: readonly string[]): string {
  let rest = key;
  let changed = true;
  while (changed) {
    changed = false;
    for (const word of words) {
      if (rest.includes(word)) {
        rest = rest.replaceAll(word, "");
        changed = true;
      }
    }
  }
  return rest;
}

/** Por qué no se acepta la contraseña, o nulo si se acepta. */
export function passwordProblem(
  password: string,
  context: PasswordContext = {},
): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "too_short";
  if (password.length > PASSWORD_MAX_LENGTH) return "too_long";
  const key = comparisonKey(password);
  if (isCommonKey(key)) return "common";
  const rest = withoutContext(key, contextWords(context));
  if (rest !== key && (rest.length < PASSWORD_MIN_LENGTH || isCommonKey(rest))) return "context";
  return null;
}
