/**
 * Saves what the person chooses in the variables that are remembered (ADR 0178). One request at a
 * time: two changes in a row cannot reach the server the other way round and leave the earlier one.
 * What is chosen while one is open is joined into a single pending one, which does not go past the
 * page variables. One that fails is not repeated on its own: it is warned, and the next change
 * saves its own.
 */
import type { PageVariableValue } from "@mixto/core";

/**
 * How long the server is waited for before cutting. Without a cut, a hung one would leave everything
 * unsaved.
 */
export const PREFERENCE_SAVE_MS = 20_000;

export interface PreferenceEdit {
  readonly changes: Readonly<Record<string, PageVariableValue>>;
  readonly forget: readonly string[];
}

/** What `later` adds to `earlier`: in each variable the last one rules. */
function merge(earlier: PreferenceEdit, later: PreferenceEdit): PreferenceEdit {
  const kept = Object.entries(earlier.changes).filter(([name]) => !later.forget.includes(name));
  return {
    changes: { ...Object.fromEntries(kept), ...later.changes },
    forget: [
      ...new Set([
        ...earlier.forget.filter((name) => !Object.hasOwn(later.changes, name)),
        ...later.forget,
      ]),
    ],
  };
}

export interface PreferenceSaver {
  save(edit: PreferenceEdit): void;
}

export function createPreferenceSaver(
  send: (edit: PreferenceEdit) => Promise<boolean>,
  onResult: (saved: boolean) => void,
): PreferenceSaver {
  let busy = false;
  let pending: PreferenceEdit | null = null;
  const drain = async () => {
    busy = true;
    while (pending) {
      const edit: PreferenceEdit = pending;
      pending = null;
      onResult(await send(edit).catch(() => false));
    }
    busy = false;
  };
  return {
    save(edit) {
      if (Object.keys(edit.changes).length === 0 && edit.forget.length === 0) return;
      pending = pending ? merge(pending, edit) : edit;
      if (!busy) void drain();
    },
  };
}

/** The real request. `keepalive`: leaving the page does not cut it. */
export const sendPreference =
  (url: string, versionId: string) =>
  async (edit: PreferenceEdit): Promise<boolean> => {
    const response = await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId, ...edit }),
      keepalive: true,
      signal: AbortSignal.timeout(PREFERENCE_SAVE_MS),
    });
    return response.ok;
  };
