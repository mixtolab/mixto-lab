"use client";

import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { afterSave, differs, noDraft, type TabDraft, typed, withEdits } from "./tab-draft";

export type TabDraftState<F> = [TabDraft<F>, Dispatch<SetStateAction<TabDraft<F>>>];

/**
 * A form of a tab whose draft lives above it (ADR 0341). `stored` is what the server holds, or
 * `null` while it has not been read; without `held`, the draft lives in the form itself.
 */
export function useTabDraft<F>(
  stored: F | null,
  held: TabDraftState<F> | undefined,
  sends: (form: F) => unknown,
) {
  const local = useState<TabDraft<F>>(noDraft);
  const [draft, setDraft] = held ?? local;
  const known = stored !== null;
  const unsaved = stored !== null && differs(stored, draft, sends);
  // What the server holds may change under what was typed: read again, or saved by someone else.
  useEffect(() => {
    if (!known) return;
    setDraft((current) => (current.unsaved === unsaved ? current : { ...current, unsaved }));
  }, [known, unsaved, setDraft]);
  return {
    form: stored === null ? null : withEdits(stored, draft),
    change(part: Partial<F>) {
      if (stored !== null) setDraft((current) => typed(stored, current, part, sends));
    },
    saved(sent: F) {
      setDraft((current) => afterSave(current, sent));
    },
  };
}
