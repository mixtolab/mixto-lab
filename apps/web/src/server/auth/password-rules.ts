/**
 * Which new password is accepted (SA-04, ADR 0096). It rules the same in the four ways that set
 * one: the first start, the invitation, the account screen and the link to choose another (which is
 * also that of the console command).
 *
 * 1. Length from `PASSWORD_MIN_LENGTH` to `PASSWORD_MAX_LENGTH`, without composition rules.
 * 2. **It is not one of the common ones.** Neither as is (`WHOLE`), nor a common one of any length
 *    padded with numbers or symbols at the ends (`CORE`): `"Password123456!"` falls because of
 *    `password`. The list travels with the app (`./common-passwords`); nothing is asked of the
 *    internet.
 * 3. **It is not built from the context words**: the person's email and its parts, their name and
 *    its parts, and the product name. Taking those words out, what is left has to meet the length
 *    and not be common. `"mixto12345678"` does not pass; a long phrase that also carries the name
 *    does. Words shorter than `MIN_CONTEXT_WORD` letters and the end of the domain (`com`, `org`)
 *    do not count: they show up inside any phrase ("como", "mañana").
 *
 * It is compared without accents or capitals (`comparisonKey`).
 */
import { CORE, WHOLE } from "./common-passwords";
import { comparisonKey, LIST_HASH_HEX, letterCore, listHash } from "./password-words";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";

/** Why a password is not accepted. It goes in `details.problem` of the `validation_failed`. */
export type PasswordProblem = "too_short" | "too_long" | "common" | "context";

/**
 * The words of whoever chooses the password. They are missing if the way does not know them yet.
 */
export interface PasswordContext {
  email?: string | undefined;
  name?: string | undefined;
}

/** The product name: it is a context word in every installation. */
export const PRODUCT_WORDS: readonly string[] = ["mixto"];

/**
 * A context word shorter than this is not taken out. With 3, "ana" was taken out of "mañana" and
 * "com" out of "como", and a phrase of one's own like "como comer compota" was rejected.
 */
export const MIN_CONTEXT_WORD = 4;

function hashSet(block: string): Set<string> {
  const hex = block.replace(/\s+/g, "");
  const out = new Set<string>();
  for (let i = 0; i < hex.length; i += LIST_HASH_HEX) out.add(hex.slice(i, i + LIST_HASH_HEX));
  return out;
}

let lists: { whole: Set<string>; core: Set<string> } | undefined;

/** The two lists, built the first time they are needed. */
function commonLists() {
  lists ??= { whole: hashSet(WHOLE), core: hashSet(CORE) };
  return lists;
}

/** Is it common, as is or padded at the ends? Receives the comparing form. */
function isCommonKey(key: string): boolean {
  const { whole, core } = commonLists();
  if (whole.has(listHash(key))) return true;
  const center = letterCore(key);
  return center !== "" && core.has(listHash(center));
}

/** The context words in their comparing form, from the longest to the shortest. */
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
    // The end of the domain (`com`, `cl`, `example`) is everyone's, not the person's.
    const domain = at < 0 ? "" : context.email.slice(at + 1).replace(/\.[^.]*$/, "");
    add(context.email);
    addWithParts(local);
    addWithParts(domain);
  }
  addWithParts(context.name);
  for (const word of PRODUCT_WORDS) add(word);
  return [...words].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** What is left of the password after taking out all the context words, every time. */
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

/** Why the password is not accepted, or null if it is accepted. */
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
