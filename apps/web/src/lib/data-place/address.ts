/** What is chosen in the place for data, as its address says it (ADR 0389). */
import type { Place } from "./place";

export type Narrowed =
  | { readonly kind: "source"; readonly id: string }
  | { readonly kind: "folder"; readonly name: string }
  /** Only what has something wrong. */
  | { readonly kind: "problems" }
  | null;

export interface Chosen {
  readonly search: string;
  readonly narrowed: Narrowed;
}

export const SEARCH_MAX = 200;

export function placeQuery({ search, narrowed }: Chosen): string {
  const asked = new URLSearchParams();
  if (search.trim() !== "") asked.set("search", search.trim());
  if (narrowed?.kind === "source") asked.set("source", narrowed.id);
  if (narrowed?.kind === "folder") asked.set("folder", narrowed.name);
  if (narrowed?.kind === "problems") asked.set("only", "problems");
  return asked.toString();
}

/** What is not there anymore does not leave the place empty: it is not chosen. */
export function chosenIn(
  asked: { readonly get: (name: string) => string | null },
  { sources, tables }: Pick<Place, "sources" | "tables">,
): Chosen {
  const source = asked.get("source");
  const folder = asked.get("folder");
  return {
    search: (asked.get("search") ?? "").slice(0, SEARCH_MAX),
    narrowed:
      source !== null && sources.some((one) => one.id === source)
        ? { kind: "source", id: source }
        : folder !== null && tables.some((one) => one.folder === folder)
          ? { kind: "folder", name: folder }
          : asked.get("only") === "problems"
            ? { kind: "problems" }
            : null,
  };
}
