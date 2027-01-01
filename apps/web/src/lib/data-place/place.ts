/** What there is to work with (ADR 0389): where it comes from, its tables and the models that join them. */
import type { DataModel } from "@mixto/core/data-model";
import type { EditorDataset, EditorSource } from "@/lib/page-editor/model";

export interface PlaceSource {
  readonly id: string;
  readonly name: string;
  /** What its connector is called (`PostgreSQL`); its key if it is not installed. */
  readonly kind: string;
  readonly family: string | null;
  readonly icon: string | null;
  readonly installed: boolean;
  /** Its last test; `null` if it was never tested or whoever looks does not manage it. */
  readonly test: { readonly at: string; readonly ok: boolean } | null;
}

export interface PlaceTable {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly folder: string | null;
  readonly published: boolean;
  /** Where its rows come from, also through other tables. */
  readonly sources: readonly string[];
  /** The one its query runs on; `null` if it is made from other tables. */
  readonly source: EditorSource | null;
  /** What its published version brings; `null` if there is none or whoever looks cannot read it. */
  readonly columns: EditorDataset["columns"] | null;
  /** The columns its source no longer brings. */
  readonly lost: readonly { readonly name: string; readonly label: string }[];
  /** It is read from a copy; if not, live. */
  readonly saved: boolean;
  /** When its data left the source for the last time; `null` if it never did. */
  readonly readAt: string | null;
  /** `failed`: the last reading did not work. `late`: its copy is older than what is asked of it. */
  readonly state: "ok" | "failed" | "late";
  /** How many rows whoever looks received the last time they read it. */
  readonly rows: { readonly count: number; readonly more: boolean } | null;
}

export interface PlaceModel {
  readonly id: string;
  readonly name: string;
  readonly published: boolean;
  /**
   * What is published or, while nothing is, what whoever looks has started. `null` if there is
   * nothing yet or it has tables they cannot see.
   */
  readonly document: DataModel | null;
  /** The pages that draw something of it. One that cannot be seen is only counted. */
  readonly pages: {
    readonly seen: readonly { id: string; name: string }[];
    readonly total: number;
  };
  /** In how many pages each measure is. */
  readonly asked: Readonly<Record<string, number>>;
}

export interface Place {
  readonly sources: readonly PlaceSource[];
  readonly tables: readonly PlaceTable[];
  readonly models: readonly PlaceModel[];
}
