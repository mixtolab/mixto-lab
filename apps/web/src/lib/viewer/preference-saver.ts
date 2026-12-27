/**
 * Guarda lo que la persona elige en las variables que se recuerdan (ADR 0178). Va una petición a la
 * vez: dos cambios seguidos no pueden llegar al servidor al revés y dejar el anterior. Lo que se
 * elige mientras hay una abierta se junta en una sola pendiente, que no pasa de las variables de
 * la página. Una que falla no se repite sola: se avisa, y el cambio siguiente guarda lo suyo.
 */
import type { PageVariableValue } from "@mixto/core";

/** Cuánto se espera al servidor antes de cortar. Sin corte, una colgada dejaría todo sin guardar. */
export const PREFERENCE_SAVE_MS = 20_000;

export interface PreferenceEdit {
  readonly changes: Readonly<Record<string, PageVariableValue>>;
  readonly forget: readonly string[];
}

/** Lo que `later` agrega a `earlier`: en cada variable manda lo último. */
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

/** La petición de verdad. `keepalive`: irse de la página no la corta. */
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
