import { describe, expect, it } from "vitest";
import type { CachePolicyDto } from "./cache-api";
import { policyFormOf, policyFromForm, staleFormOf, staleFromForm } from "./cache-policy-form";
import { afterSave, differs, noDraft, typed, withEdits } from "./tab-draft";

interface Fields {
  name: string;
  folder: string;
}
const stored: Fields = { name: "Sales", folder: "" };
const sends = ({ name, folder }: Fields) => ({ name, folder: folder.trim() || null });

describe("what is typed in a tab and not saved (ADR 0340)", () => {
  it("shows what was typed over what is stored, and the rest follows the server", () => {
    const draft = typed(stored, noDraft<Fields>(), { name: "Orders" }, sends);
    expect(draft.unsaved).toBe(true);
    expect(withEdits({ name: "Sales", folder: "a/b" }, draft)).toEqual({
      name: "Orders",
      folder: "a/b",
    });
  });

  it("is nothing to save if saving would send the same", () => {
    const changed = typed(stored, noDraft<Fields>(), { name: "Orders" }, sends);
    expect(typed(stored, changed, { name: "Sales" }, sends).unsaved).toBe(false);
    expect(typed(stored, noDraft<Fields>(), { folder: "   " }, sends).unsaved).toBe(false);
  });

  it("is something to save if what was typed is not valid yet", () => {
    const form = policyFormOf({ kind: "duration", seconds: 60 } satisfies CachePolicyDto);
    const draft = typed(form, noDraft<typeof form>(), { amount: "" }, policyFromForm);
    expect(draft.unsaved).toBe(true);
  });

  it("ignores a field the chosen option does not use, and keeps it typed", () => {
    const stale = staleFormOf(null);
    const draft = typed(stale, noDraft<typeof stale>(), { amount: "9" }, staleFromForm);
    expect(draft.unsaved).toBe(false);
    expect(withEdits(stale, draft).amount).toBe("9");
    expect(differs(stale, typed(stale, draft, { on: true }, staleFromForm), staleFromForm)).toBe(
      true,
    );
  });

  it("after saving keeps only what was typed while the save was on its way", () => {
    const sent = { name: "Orders", folder: "" };
    let draft = typed(stored, noDraft<Fields>(), { name: "Orders" }, sends);
    expect(afterSave(draft, sent)).toEqual({ edits: {}, unsaved: false });
    draft = typed(stored, draft, { folder: "late" }, sends);
    expect(afterSave(draft, sent)).toEqual({ edits: { folder: "late" }, unsaved: true });
  });
});
