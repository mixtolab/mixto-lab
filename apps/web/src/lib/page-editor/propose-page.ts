/**
 * What is proposed for a new page that starts from a dataset (ADR 0377): a few pieces, each over the
 * columns the dataset says serve it. No widget type is named: a type takes part by the category it
 * declares and the slots it has, and its columns are the ones the gallery would start with.
 */
import type { StartingQuestion } from "@mixto/widgets";
import { emptyPageDocument } from "./document";
import {
  addWidget,
  type FieldPick,
  GALLERY_COMPARISONS,
  initialPicks,
  missingSlots,
  nextPick,
  periodParameters,
  trendColumns,
  type WidgetChoice,
} from "./insert-widget";
import type { DocumentObject, EditorDataset, EditorSlot, EditorWidgetType } from "./model";

/** The pieces of a proposal, by the category a type declares, in the order they go on the page. */
export const PROPOSED_KINDS = ["indicators", "series", "composition", "tables"] as const;
export type ProposedKind = (typeof PROPOSED_KINDS)[number];

export interface ProposedOption {
  readonly type: EditorWidgetType;
  /** What it reads, without a title or the values of parameters, which the person writes. */
  readonly choice: WidgetChoice;
  /** The names of the columns it reads, to say what it shows before it exists. */
  readonly columns: readonly string[];
}

export interface ProposedPiece {
  readonly kind: ProposedKind;
  /** The types that can be this piece, the proposed one first. */
  readonly options: readonly [ProposedOption, ...ProposedOption[]];
}

/** One figure, or all of them, is the same question: these kinds prefer the type that takes several. */
const TAKES_ALL: readonly ProposedKind[] = ["indicators", "tables"];

/**
 * What is asked first of a kind with several types (`starts`, ADR 0369). Without it, the first would be the one whose
 * name comes first, and a type that is installed later would change what is proposed.
 */
const ASKED_FIRST: Partial<Record<ProposedKind, StartingQuestion>> = {
  // With dates, how it moves: a type that starts with names leaves it unsaid.
  series: "over_time",
  composition: "share",
};

const isDate = (column: EditorDataset["columns"][number]) =>
  column.type === "date" || column.type === "datetime";

/** Over time, the dates are looked at first; split in parts, last. */
function ordered(dataset: EditorDataset, kind: ProposedKind): EditorDataset {
  const { columns } = dataset;
  const dates = columns.filter(isDate);
  const others = columns.filter((c) => !isDate(c));
  if (kind === "series") return { ...dataset, columns: [...dates, ...others] };
  if (kind === "composition") return { ...dataset, columns: [...others, ...dates] };
  return dataset;
}

/** As many different columns as fit in the slot, of those that can be proposed without asking. */
function everyPick(slot: EditorSlot, dataset: EditorDataset): FieldPick[] {
  const picks: FieldPick[] = [];
  while (picks.length < slot.max) {
    const next = nextPick(slot, dataset, picks);
    // With nothing left to add, the first one is proposed again.
    if (next === null || picks.some((p) => p.column === next.column)) break;
    picks.push(next);
  }
  return picks;
}

function optionFor(
  type: EditorWidgetType,
  kind: ProposedKind,
  dataset: EditorDataset,
  typeName: string,
): ProposedOption | null {
  const { data } = type;
  if (data === null) return null;
  const source = ordered(dataset, kind);
  const fields = initialPicks(type, source);
  const first = data.slots[0];
  // A row of figures shows every measure the dataset declares, as far as it holds them.
  if (kind === "indicators" && first !== undefined && first.max > 1) {
    const picks = everyPick(first, source);
    if (picks.length > 0) fields[first.name] = picks;
  }
  const rangeParam = data.compare ? periodParameters(dataset)[0]?.name : undefined;
  const choice: WidgetChoice = {
    title: "",
    typeName,
    dataset,
    fields,
    compare: rangeParam === undefined ? undefined : { against: GALLERY_COMPARISONS[0], rangeParam },
    trend: data.trend ? trendColumns(dataset)[0]?.name : undefined,
  };
  const columns = [...new Set(Object.values(fields).flatMap((list) => list.map((p) => p.column)))];
  if (columns.length === 0 || missingSlots(type, choice).length > 0) return null;
  return { type, choice, columns };
}

/** The column a piece is split by: the first it reads in a slot that only groups. */
function splitBy(option: ProposedOption): string | undefined {
  const slot = option.type.data?.slots.find((s) => !s.roles.includes("measure"));
  return slot === undefined ? undefined : option.choice.fields[slot.name]?.[0]?.column;
}

/**
 * The pieces proposed over a dataset; none of a kind the dataset does not have the columns for.
 * `typeName` is the name of a type in the person's language.
 */
export function proposePage(
  types: readonly EditorWidgetType[],
  dataset: EditorDataset,
  typeName: (type: EditorWidgetType) => string,
): readonly ProposedPiece[] {
  const pieces: ProposedPiece[] = [];
  for (const kind of PROPOSED_KINDS) {
    const found = types.flatMap((type) => {
      if (type.category !== kind) return [];
      const option = optionFor(type, kind, dataset, typeName(type));
      return option === null ? [] : [option];
    });
    const several = (o: ProposedOption) => (o.type.data?.slots[0]?.max ?? 0) > 1;
    if (TAKES_ALL.includes(kind)) {
      found.sort((a, b) => Number(several(b)) - Number(several(a)));
    }
    const question = ASKED_FIRST[kind];
    if (question !== undefined) {
      const dates = new Set(dataset.columns.filter(isDate).map(({ name }) => name));
      const asked = (o: ProposedOption) =>
        o.type.starts?.question === question &&
        (question !== "over_time" || dates.has(splitBy(o) ?? ""));
      found.sort((a, b) => Number(asked(b)) - Number(asked(a)));
    }
    const [head, ...rest] = found;
    if (head === undefined) continue;
    // The parts of the same column the series is already drawn by would say it twice.
    const series = pieces.find((p) => p.kind === "series")?.options[0];
    if (kind === "composition" && series && splitBy(series) === splitBy(head)) continue;
    pieces.push({ kind, options: [head, ...rest] });
  }
  return pieces;
}

/** The new page with the accepted pieces, one after another, as the gallery would have added them. */
export function proposedDocument(
  title: string,
  dataset: EditorDataset,
  accepted: readonly ProposedOption[],
  types: readonly EditorWidgetType[],
  /** The value of each parameter the dataset asks for (`pendingParameters`). */
  values: Readonly<Record<string, unknown>> = {},
): DocumentObject {
  return accepted.reduce(
    (document, { type, choice }) =>
      addWidget(document, type, { ...choice, values }, types, {
        datasets: [dataset],
        models: [],
      }),
    emptyPageDocument(title),
  );
}
