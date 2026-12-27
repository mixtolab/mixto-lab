/**
 * Lo escrito y no guardado se deja en el navegador (ADR 0236): así sobrevive al botón Atrás, a una
 * recarga, a una sesión terminada o a cualquier salida que no pregunta. Cada editor abierto tiene
 * su propia entrada, con un identificador al azar: dos pestañas de la misma persona no se pisan.
 * Una entrada solo se borra cuando su texto ya está guardado, cuando otro editor se la llevó o
 * cuando la persona la descarta. Si el navegador no deja escribir (lleno o bloqueado), no se guarda
 * nada y queda el aviso al salir.
 */
import { sameDocument } from "./document";

const PREFIX = "mixto.page-draft";
/** La forma de lo que se deja en el navegador. Otra forma no se lee. */
const SCHEMA_VERSION = 1;

export interface Draft {
  /** El editor que lo escribió. */
  readonly id: string;
  /** El número de la versión guardada sobre la que se escribió. */
  readonly base: number;
  readonly text: string;
  /** Cuándo se escribió: solo ordena cuál se ofrece primero. */
  readonly at: number;
}

export type DraftStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

/** Un identificador nuevo. `randomUUID` no existe sin HTTPS; esto sí. */
export function newDraftId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const prefixOf = (owner: string, pageId: string) => `${PREFIX}:${owner}:${pageId}:`;

/** Dónde queda el borrador de un editor: con esto reconoce que otra pestaña lo borró. */
export const draftKey = (owner: string, pageId: string, id: string) =>
  `${prefixOf(owner, pageId)}${id}`;

/** Devuelve si quedó escrito. */
export function writeDraft(
  storage: DraftStorage,
  owner: string,
  pageId: string,
  { id, base, text, at }: Draft,
): boolean {
  try {
    storage.setItem(
      draftKey(owner, pageId, id),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, base, text, at }),
    );
    return true;
  } catch {
    // Sin lugar o sin permiso: el aviso al salir sigue valiendo.
    return false;
  }
}

export function removeDraft(
  storage: DraftStorage,
  owner: string,
  pageId: string,
  id: string,
): void {
  try {
    storage.removeItem(draftKey(owner, pageId, id));
  } catch {
    // Lo mismo que al escribir.
  }
}

function parse(id: string, stored: string): Draft | null {
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== "object" || value === null) return null;
    const { schemaVersion, base, text, at } = value as Record<string, unknown>;
    if (schemaVersion !== SCHEMA_VERSION) return null;
    if (typeof base !== "number" || typeof text !== "string" || typeof at !== "number") return null;
    return { id, base, text, at };
  } catch {
    return null;
  }
}

/** Los borradores de una página, del último escrito al primero. */
export function readDrafts(storage: DraftStorage, owner: string, pageId: string): Draft[] {
  const prefix = prefixOf(owner, pageId);
  const found: Draft[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const stored = storage.getItem(key);
      const draft = stored === null ? null : parse(key.slice(prefix.length), stored);
      if (draft) found.push(draft);
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => b.at - a.at);
}

/** Borra los borradores que dicen lo mismo que lo guardado: ya no hay nada que perder en ellos. */
export function removeSavedDrafts(
  storage: DraftStorage,
  owner: string,
  pageId: string,
  saved: string,
): void {
  for (const draft of readDrafts(storage, owner, pageId)) {
    if (sameDocument(draft.text, saved)) removeDraft(storage, owner, pageId, draft.id);
  }
}
