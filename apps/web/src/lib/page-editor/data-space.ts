/**
 * Which data the list beside the page shows: those of a model, or the tables on their own. It follows the
 * chosen chart, and a control only for as long as it is the chosen one: the names it offers come from a
 * table, and that does not say what the page is about.
 */
import { isControl } from "./filters";
import type { DocumentObject, EditorDataset, EditorModel } from "./model";
import { sourceOf } from "./place-field";

type Widget = Readonly<Record<string, unknown>>;
interface Sources {
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
}

/** What a space is called inside. */
export const TABLES_SPACE = "tables";
export const modelSpace = (model: Pick<EditorModel, "id">): string => `m:${model.id}`;

const spaceOf = (document: DocumentObject | null, widget: Widget, sources: Sources) => {
  const found = sourceOf(document, widget, sources);
  if (found === null) return null;
  return found.kind === "model" ? modelSpace(found.model) : TABLES_SPACE;
};

/** That of the first chart of the page: that is what whoever opens it works with. */
export function firstSpace(document: DocumentObject | null, sources: Sources): string | null {
  const widgets = Array.isArray(document?.widgets) ? (document.widgets as Widget[]) : [];
  for (const widget of widgets) {
    if (document !== null && isControl(document, widget)) continue;
    const space = spaceOf(document, widget, sources);
    if (space !== null) return space;
  }
  return null;
}

/** What the chosen widget reads, and whether it is a control. */
export interface Followed {
  readonly id: string;
  readonly space: string;
  readonly control: boolean;
}

export function followedBy(
  document: DocumentObject | null,
  id: string | null,
  widget: Widget | null,
  sources: Sources,
): Followed | null {
  if (document === null || id === null || widget === null) return null;
  const space = spaceOf(document, widget, sources);
  return space === null ? null : { id, space, control: isControl(document, widget) };
}

export interface ListedSpace {
  /** `null`: nobody said which one. */
  readonly space: string | null;
  /** The one to go back to when the control is left; `null`, none. */
  readonly back: string | null;
}

/** What is listed once another widget, or none, is the chosen one. */
export function nextSpace(
  before: ListedSpace,
  seen: string,
  followed: Followed | null,
): ListedSpace {
  if (followed === null) return { space: before.back ?? before.space ?? seen, back: null };
  return { space: followed.space, back: followed.control ? (before.back ?? seen) : null };
}
