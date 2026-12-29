/**
 * What is typed and not saved is left in the browser (ADR 0236): that way it survives the Back
 * button, a reload, an ended session or any exit that does not ask. Each open editor has its own
 * entry, with a random identifier: two tabs of the same person do not overwrite each other. An
 * entry is only deleted when its text is already saved, when another editor took it or when the
 * person discards it. If the browser does not let write (full or blocked), nothing is saved and the
 * warning on leaving stays.
 */
import { sameDocument } from "./document";

const PREFIX = "mixto.page-draft";
/** The shape of what is left in the browser. Another shape is not read. */
const SCHEMA_VERSION = 1;

export interface Draft {
  /** The editor that wrote it. */
  readonly id: string;
  /** The number of the saved version it was written on. */
  readonly base: number;
  readonly text: string;
  /** When it was written: it only orders which is offered first. */
  readonly at: number;
}

export type DraftStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

/** A new identifier. `randomUUID` does not exist without HTTPS; this does. */
export function newDraftId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const prefixOf = (owner: string, pageId: string) => `${PREFIX}:${owner}:${pageId}:`;

/** Where an editor's draft is left: with this it recognizes that another tab deleted it. */
export const draftKey = (owner: string, pageId: string, id: string) =>
  `${prefixOf(owner, pageId)}${id}`;

/** Returns whether it was written. */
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
    // No room or no permission: the warning on leaving still holds.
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
    // The same as on writing.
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

/** The drafts of a page, from the last written to the first. */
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

/** Deletes the drafts that say the same as what is saved: there is nothing left to lose in them. */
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
