/**
 * What is typed in a tab of the dataset editor and not yet saved (ADR 0341). The editor holds it,
 * so changing tab or running does not lose it, and knows which tabs have something to save.
 *
 * Only what was typed is kept: the other fields go on showing what the server says.
 */
export interface TabDraft<F> {
  edits: Partial<F>;
  /** Saving would send something else than what is stored. */
  unsaved: boolean;
}

export const noDraft = <F>(): TabDraft<F> => ({ edits: {}, unsaved: false });

/** The form as it is seen: what the server holds, with what was typed over it. */
export const withEdits = <F>(stored: F, draft: TabDraft<F>): F => ({ ...stored, ...draft.edits });

/**
 * Whether saving the form would send something else than what is stored. It compares what is sent,
 * not what is typed: a space that saving drops, or a field the chosen option does not use, is
 * nothing to lose.
 */
export function differs<F>(stored: F, draft: TabDraft<F>, sends: (form: F) => unknown): boolean {
  return JSON.stringify(sends(withEdits(stored, draft))) !== JSON.stringify(sends(stored));
}

/** `draft` with `part` typed over it. */
export function typed<F>(
  stored: F,
  draft: TabDraft<F>,
  part: Partial<F>,
  sends: (form: F) => unknown,
): TabDraft<F> {
  const edits = { ...draft.edits, ...part };
  return { edits, unsaved: differs(stored, { edits, unsaved: false }, sends) };
}

/**
 * The draft once `sent` was saved: what was sent is no longer an edit, and what was typed while the
 * save was on its way stays.
 */
export function afterSave<F>(draft: TabDraft<F>, sent: F): TabDraft<F> {
  const edits: Partial<F> = { ...draft.edits };
  for (const key of Object.keys(edits) as (keyof F)[]) {
    if (edits[key] === sent[key]) delete edits[key];
  }
  return { edits, unsaved: draft.unsaved && Object.keys(edits).length > 0 };
}
