/**
 * A widget that asks a data model (ADR 0246): what can be chosen in each slot and what is left
 * written. Nothing about how anything is summed is chosen here: the model metric says that.
 */
import type { PageModelField } from "@mixto/core";
import { isDate } from "./column-use";
import type { EditorModel, EditorModelField, EditorSlot, EditorWidgetType } from "./model";
import { fitsModelSlot, levelOf, startsWith } from "./model-slots";
import {
  type Brought,
  bringing,
  columnsOf,
  goTogether,
  proposals,
  proposalTurns,
  startLevel,
  usesFor,
} from "./own-columns";

/** What a question accepts of different cutoffs (the page contract). */
const MAX_CUTS = 10;

export interface ModelChoice {
  readonly model: EditorModel;
  /** Per slot, the names of the chosen metrics and cutoffs, or the key of a variable (`touchedKey`). */
  readonly picks: Readonly<Record<string, readonly string[]>>;
  /** The metrics each variable of `picks` can choose, by its name (ADR 0438). */
  readonly touched?: Readonly<Record<string, readonly string[]>>;
  /** Per date cutoff, how often; empty is the date as is. */
  readonly levels: Readonly<Record<string, string>>;
  /** In which currency to see amounts; empty, each in its own. */
  readonly currency: string;
}

const TOUCHED = "$";
/** A place whose metric is said by a variable, in `picks`. No name of a model starts like this. */
export const touchedKey = (variable: string): string => `${TOUCHED}${variable}`;
const touchedBy = (pick: string): string | null =>
  pick.startsWith(TOUCHED) ? pick.slice(TOUCHED.length) : null;

/** Everything the question asks for: what its slots name, and what its variables can choose. */
export const askedNames = ({ picks, touched }: ModelChoice): ReadonlySet<string> =>
  new Set(Object.values(picks).flatMap((names) => names.flatMap((one) => metricsOf(one, touched))));

function metricsOf(pick: string, touched: ModelChoice["touched"]): readonly string[] {
  const variable = touchedBy(pick);
  return variable === null ? [pick] : (touched?.[variable] ?? []);
}

/** The metrics and cutoffs a slot accepts. */
export function modelFieldsFor(slot: EditorSlot, model: EditorModel): readonly EditorModelField[] {
  return model.fields.filter((field) => fitsModelSlot(slot, field));
}

/**
 * What completes a slot of the question: the first of the model that serves, is not there yet and goes
 * together with what is already asked. If the model declares none, one of its columns, or how many rows
 * a table has (ADR 0368). A cutoff is not repeated in the whole question (it is a single column); a
 * metric, not in the same slot. Nothing is proposed for what says what another is looked at against.
 */
export function nextModelField(slot: EditorSlot, choice: ModelChoice): Brought | null {
  if (slot.goalOf !== undefined) return null;
  const { model } = choice;
  const own = choice.picks[slot.name] ?? [];
  const names = askedNames(choice);
  const picked = model.fields.filter((field) => names.has(field.name));
  const cuts = picked.filter((field) => field.role === "dimension").length;
  const serves = (field: EditorModelField) =>
    (field.role === "measure"
      ? !own.includes(field.name)
      : !names.has(field.name) && cuts < MAX_CUTS) &&
    picked.every((one) => goTogether(model, one, field));
  const near = new Set(
    picked.flatMap(({ tables = [], columns = [] }) => [...tables, ...columns.map((c) => c.table)]),
  );
  const fields = modelFieldsFor(slot, model);
  const named = slot.named === true;
  const turn = proposalTurns(model, near, named);
  const turnOf = (field: EditorModelField) =>
    field.role === "measure"
      ? -1
      : turn({ tables: (field.columns ?? []).map((one) => one.table), date: isDate(field) });
  const declared = fields.toSorted((a, b) => turnOf(a) - turnOf(b)).find(serves);
  if (declared !== undefined) return { model, field: declared };
  for (const role of slot.roles) {
    for (const loose of proposals(model, role, near, named)) {
      const [use] = usesFor(slot, model, loose);
      if (use === undefined) continue;
      const brought = bringing(model, loose, use);
      if (brought.field.role === role && serves(brought.field)) return brought;
    }
  }
  return null;
}

/** The question with one more field in that slot, at its end; `null` if there is none to propose. */
export function withNext(slot: EditorSlot, choice: ModelChoice): ModelChoice | null {
  const next = nextModelField(slot, choice);
  return next === null ? null : withField(slot, choice, next);
}

/** The question with that field in a place of a slot; without a place, at its end. */
export function withField(
  slot: EditorSlot,
  choice: ModelChoice,
  { model, field }: Brought,
  index = choice.picks[slot.name]?.length ?? 0,
): ModelChoice {
  const names = [...(choice.picks[slot.name] ?? [])];
  names[Math.min(index, names.length)] = field.name;
  const level = startLevel(slot, field);
  return {
    ...choice,
    model,
    picks: { ...choice.picks, [slot.name]: names },
    levels:
      level === null || choice.levels[field.name] !== undefined
        ? choice.levels
        : { ...choice.levels, [field.name]: level },
  };
}

/**
 * What is proposed on choosing a model: one field in each slot it cannot be without or asks to
 * start with. A table starts with a cutoff and a metric.
 */
export function initialModelChoice(type: EditorWidgetType, model: EditorModel): ModelChoice {
  let choice: ModelChoice = { model, picks: {}, levels: {}, currency: "" };
  for (const slot of type.data?.slots ?? []) {
    if (startsWith(slot) === 0) continue;
    const parts =
      type.category === "tables" && slot.max > 1
        ? (["dimension", "measure"] as const)
            .filter((role) => slot.roles.includes(role))
            .map((role) => ({ ...slot, roles: [role] }))
        : [slot];
    for (const part of parts) choice = withNext(part, choice) ?? choice;
  }
  return choice;
}

/** The required slots that do not yet have the fields they ask for. */
export function missingModelSlots(
  type: EditorWidgetType,
  choice: ModelChoice,
): readonly EditorSlot[] {
  return (type.data?.slots ?? []).filter(
    (slot) => (choice.picks[slot.name]?.length ?? 0) < slot.min,
  );
}

const measureNames = (model: EditorModel) =>
  new Set(model.fields.filter((f) => f.role === "measure").map((f) => f.name));

/** A question to a model carries at least one metric. */
export function hasMeasure(choice: ModelChoice): boolean {
  const names = measureNames(choice.model);
  return [...askedNames(choice)].some((name) => names.has(name));
}

/**
 * Some chosen metric is an amount in the currency of each row, and the model knows how to convert
 * it.
 */
export function offersCurrency(choice: ModelChoice): boolean {
  if (choice.model.currencies.length === 0) return false;
  const picked = askedNames(choice);
  return choice.model.fields.some((field) => field.money && picked.has(field.name));
}

/**
 * How far back that type starts looking over a model (ADR 0457); `null` if it only looks at the period
 * chosen, or if the model has no date to go back by.
 */
export const startingLookBack = ({ data }: EditorWidgetType, model: EditorModel) =>
  data?.before !== undefined && model.fields.some((field) => field.levelRequired)
    ? { amount: data.before }
    : null;

/** The `modelData` part of a widget, with the alias the page gives the model. */
export function modelDataFor(type: EditorWidgetType, choice: ModelChoice, alias: string) {
  const fields = new Map(choice.model.fields.map((field) => [field.name, field]));
  const slots: Record<string, PageModelField[]> = {};
  const measures: string[] = [];
  const by: { dimension: string; level?: string }[] = [];
  for (const slot of type.data?.slots ?? []) {
    const picks = choice.picks[slot.name] ?? [];
    if (picks.length === 0) continue;
    slots[slot.name] = picks.map((pick) => {
      const variable = touchedBy(pick);
      return variable === null ? pick : { kind: "variable", name: variable };
    });
    for (const name of picks.flatMap((pick) => metricsOf(pick, choice.touched))) {
      const field = fields.get(name);
      if (field === undefined) continue;
      if (field.role === "measure") {
        if (!measures.includes(name)) measures.push(name);
      } else if (!by.some((one) => one.dimension === name)) {
        const level = levelOf(slot, field, choice.levels[name]);
        by.push(level === "" ? { dimension: name } : { dimension: name, level });
      }
    }
  }
  return {
    model: alias,
    measures,
    ...(by.length > 0 ? { by } : {}),
    ...(choice.currency !== "" && offersCurrency(choice) ? { currency: choice.currency } : {}),
    // A metric that looks at the other period comes with one to look at.
    ...(measures.some((name) => fields.get(name)?.compares === true)
      ? { compare: { against: { kind: "previous_period" }, until: "same_point" } }
      : {}),
    ...columnsOf([...measures, ...by.map((one) => one.dimension)], choice.model),
    slots,
  };
}
