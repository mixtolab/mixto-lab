/**
 * The sums of the screen that marks the class of each column of a dataset (ADR 0273), with nothing
 * of the screen: which rows are shown, what changed, what is sent and what has to be warned before
 * saving. That way they are tested without a browser.
 */
import {
  COLUMN_CLASSES,
  type ColumnClass,
  DATASET_MAX_COLUMN_CLASSES,
  type DatasetColumn,
  type DatasetColumnType,
  isAccessColumnName,
  isPositionalColumnName,
} from "@mixto/core";
import { namesIn, withCalculatedFrom } from "@mixto/core/formula";
import type { ColumnClassesInput, DatasetAccessDto } from "./data-access-api";

/**
 * Where a row of the list comes from:
 * - `published`: the published version brings it, which is the one pages and agents read.
 * - `draft`: it is in the draft of whoever looks and not in the published version.
 * - `stored`: it has a saved class and is in neither of the two.
 * - `added`: whoever looks added it by its name, and it is not yet saved.
 */
export type ColumnOrigin = "published" | "draft" | "stored" | "added";

export interface AccessRow {
  name: string;
  /** The type, if known. A column named by hand has none. */
  type: DatasetColumnType | null;
  label: string | null;
  origin: ColumnOrigin;
  /** How many columns of the result carry this name. The class holds for all (ADR 0032). */
  times: number;
  /**
   * The name says a place and not a column: if the query or the source changes, it has to be
   * confirmed again (ADR 0349).
   */
  byPosition: boolean;
  /** The saved class. */
  stored: ColumnClass;
  /** The class chosen on screen. */
  chosen: ColumnClass;
}

export interface KnownColumn {
  name: string;
  type: DatasetColumnType;
  label: string | null;
  /** What it is calculated with, if it is (ADR 0520). */
  formula?: DatasetColumn["formula"];
}

type Related = readonly Pick<DatasetColumn, "name" | "formula">[];

export interface AccessFormState {
  sheet: DatasetAccessDto;
  /** The columns of the draft of whoever looks, as the editor has them. */
  draftColumns: readonly KnownColumn[];
  /** The names that were added by hand, in the order they were added. */
  added: readonly string[];
  /** What was chosen on screen, by name. What is not here stays as it is saved. */
  choices: ReadonlyMap<string, ColumnClass>;
}

/**
 * What someone chose on the screen and has not saved yet, with the last sheet they read. The
 * dataset editor carries it and not the tab, so that leaving it does not lose it.
 */
export interface AccessDraft {
  /** The last sheet read; `null` until the first arrives. */
  sheet: DatasetAccessDto | null;
  /** The names that were added by hand, in the order they were added. */
  added: readonly string[];
  /** What was chosen on screen, by name. What is not here stays as it is saved. */
  choices: ReadonlyMap<string, ColumnClass>;
  /**
   * A save is on the way. It also belongs to the editor: whoever leaves the tab and comes back
   * before it finishes finds it saving, and cannot choose or save again on top.
   */
  saving: boolean;
}

/** Nothing read or chosen: this is how the editor starts. */
export const EMPTY_ACCESS_DRAFT: AccessDraft = {
  sheet: null,
  added: [],
  choices: new Map(),
  saving: false,
};

/**
 * The rows of the list, without repeating a name: first those of the published version in its
 * order, then those only in the draft, those that have a saved class and are in neither, and at the
 * end those added by hand.
 */
export function accessRows(state: AccessFormState): AccessRow[] {
  const stored = new Map<string, ColumnClass>(
    state.sheet.columns.map((rule) => [rule.column, rule.class]),
  );
  const rows = new Map<string, AccessRow>();
  const see = (column: KnownColumn, origin: "published" | "draft") => {
    const found = rows.get(column.name);
    if (found !== undefined) {
      // The same column in the draft is not another row; a repeated name in the same result does
      // count.
      if (found.origin === origin) found.times += 1;
      return;
    }
    rows.set(column.name, {
      name: column.name,
      type: column.type,
      label: column.label,
      origin,
      times: 1,
      byPosition: isPositionalColumnName(column.name),
      stored: stored.get(column.name) ?? "normal",
      chosen: "normal",
    });
  };
  for (const column of state.sheet.published?.columns ?? []) see(column, "published");
  for (const column of state.draftColumns) see(column, "draft");
  const name = (column: string, origin: "stored" | "added") => {
    if (rows.has(column)) return;
    rows.set(column, {
      name: column,
      type: null,
      label: null,
      origin,
      times: 1,
      byPosition: isPositionalColumnName(column),
      stored: stored.get(column) ?? "normal",
      chosen: "normal",
    });
  };
  for (const rule of state.sheet.columns) name(rule.column, "stored");
  for (const column of state.added) name(column, "added");
  for (const row of rows.values()) row.chosen = state.choices.get(row.name) ?? row.stored;
  return [...rows.values()];
}

/**
 * The class a column ends up with: one that is calculated is as closed as the most closed of those it comes from
 * (ADR 0520), whatever is chosen for it.
 */
export function effectiveClass(
  name: string,
  columns: Related,
  classOf: (name: string) => ColumnClass,
): ColumnClass {
  const isClosed = (by: ColumnClass) =>
    withCalculatedFrom(
      columns.flatMap((one) => (classOf(one.name) === by ? [one.name] : [])),
      columns,
    ).has(name);
  return isClosed("hidden") ? "hidden" : isClosed("sensitive") ? "sensitive" : "normal";
}

/** From less to more closed. */
export const isMoreClosed = (one: ColumnClass, other: ColumnClass): boolean =>
  COLUMN_CLASSES.indexOf(one) > COLUMN_CLASSES.indexOf(other);

/**
 * How closed a calculated column is because of those it is calculated with, and which ones they are. It cannot
 * be left more open than that: what is chosen for it only closes it more.
 */
export function inheritedClass(
  name: string,
  columns: Related,
  classOf: (name: string) => ColumnClass,
): { readonly class: ColumnClass; readonly from: readonly string[] } {
  const formula = columns.find((one) => one.name === name)?.formula;
  if (formula === undefined) return { class: "normal", from: [] };
  const floor = effectiveClass(name, columns, (one) => (one === name ? "normal" : classOf(one)));
  const from = namesIn(formula)
    .columns.map((one) => one.name)
    .filter((one) => effectiveClass(one, columns, classOf) === floor);
  return { class: floor, from: floor === "normal" ? [] : from };
}

/** The rows whose chosen class is not the saved one. */
export const changedRows = (rows: readonly AccessRow[]): AccessRow[] =>
  rows.filter((row) => row.chosen !== row.stored);

/**
 * How many columns have a chosen class that is not the saved one: what would be lost on leaving
 * without saving. Without a sheet read there is nothing chosen. It counts the same the screen says
 * is unsaved.
 */
export function unsavedClasses(draft: AccessDraft, draftColumns: readonly KnownColumn[]): number {
  if (draft.sheet === null) return 0;
  const rows = accessRows({
    sheet: draft.sheet,
    draftColumns,
    added: draft.added,
    choices: draft.choices,
  });
  return changedRows(rows).length;
}

/** What is sent: all the columns that are left with a class. */
export const classesToSave = (rows: readonly AccessRow[]): ColumnClassesInput["columns"] =>
  rows
    .filter((row) => row.chosen !== "normal")
    .map((row) => ({ column: row.name, class: row.chosen }));

/** Do the chosen classes fit in the cap of a dataset? */
export const fitsClassLimit = (rows: readonly AccessRow[]): boolean =>
  classesToSave(rows).length <= DATASET_MAX_COLUMN_CLASSES;

/**
 * The columns with a saved class that the published version does not bring. While they stay marked,
 * that version delivers nothing to anyone (ADR 0032, rule 6). Empty if there is no published
 * version or it is not known which columns it brings.
 */
export function brokenColumns(sheet: DatasetAccessDto, rows: readonly AccessRow[]): string[] {
  if (!sheet.published?.columns) return [];
  return rows
    .filter((row) => row.stored !== "normal" && row.origin !== "published")
    .map((row) => row.name);
}

/**
 * The columns named by their place that have to be confirmed again, without those that are already
 * told as missing. While there is one, the dataset delivers nothing (ADR 0349).
 */
export function columnsToConfirm(sheet: DatasetAccessDto, rows: readonly AccessRow[]): string[] {
  const broken = brokenColumns(sheet, rows);
  return (sheet.unconfirmed ?? []).filter((name) => !broken.includes(name));
}

/** What has to be said before saving. */
export interface SaveConfirmation {
  /**
   * This save sets the first policy of the connection: from there on, free SQL against it and
   * publishing, moving or deleting its datasets is left to whoever sees everything protected.
   */
  firstProtection: boolean;
  /**
   * The columns marked now of which it cannot be confirmed that the published version brings them
   * with that name. If any is missing, that version stops delivering data.
   */
  unconfirmed: string[];
}

/** What this save asks to confirm, or `null` if it is saved without asking. */
export function confirmationOf(
  sheet: DatasetAccessDto,
  rows: readonly AccessRow[],
): SaveConfirmation | null {
  // Without a connection (it reads from other datasets) there is no free SQL to close: there is no
  // first protection.
  const firstProtection =
    sheet.connection !== null && !sheet.connection.governed && classesToSave(rows).length > 0;
  // Without a published version nobody reads the dataset yet: there is nothing that can stop
  // delivering.
  const unconfirmed =
    sheet.published === null
      ? []
      : rows
          .filter(
            (row) =>
              row.stored === "normal" && row.chosen !== "normal" && row.origin !== "published",
          )
          .map((row) => row.name);
  return firstProtection || unconfirmed.length > 0 ? { firstProtection, unconfirmed } : null;
}

export type AddedName =
  | { ok: true; name: string }
  | { ok: false; problem: "empty" | "invalid" | "exists" };

/**
 * The name someone typed to add a column to the list. The spaces at the edges are removed: a column
 * that really carries them appears in the list without typing it.
 */
export function addedName(rows: readonly AccessRow[], typed: string): AddedName {
  const name = typed.trim();
  if (name === "") return { ok: false, problem: "empty" };
  if (!isAccessColumnName(name)) return { ok: false, problem: "invalid" };
  if (rows.some((row) => row.name === name)) return { ok: false, problem: "exists" };
  return { ok: true, name };
}
