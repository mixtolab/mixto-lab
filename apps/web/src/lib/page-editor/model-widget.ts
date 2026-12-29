/**
 * A widget that asks a data model (ADR 0246): what can be chosen in each slot and what is left
 * written. Nothing about how anything is summed is chosen here: the model metric says that.
 */
import type {
  EditorModel,
  EditorModelField,
  EditorModelLevel,
  EditorSlot,
  EditorWidgetType,
} from "./model";

/** What a question accepts of different cutoffs (the page contract). */
const MAX_CUTS = 10;

export interface ModelChoice {
  readonly model: EditorModel;
  /** Per slot, the names of the chosen metrics and cutoffs. */
  readonly picks: Readonly<Record<string, readonly string[]>>;
  /** Per date cutoff, how often; empty is the date as is. */
  readonly levels: Readonly<Record<string, string>>;
  /** In which currency to see amounts; empty, each in its own. */
  readonly currency: string;
}

/** The levels of a date that give a value of a type the slot accepts. */
export function levelsFor(
  slot: Pick<EditorSlot, "types">,
  field: EditorModelField,
): readonly EditorModelLevel[] {
  return field.levels.filter((level) => slot.types.includes(level.type));
}

/** The date as is, without a level, serves in the slot. */
export const rawFits = (slot: Pick<EditorSlot, "types">, field: EditorModelField): boolean =>
  !field.levelRequired && slot.types.includes(field.type);

/** The metrics and cutoffs a slot accepts. */
export function modelFieldsFor(slot: EditorSlot, model: EditorModel): readonly EditorModelField[] {
  return model.fields.filter(
    (field) =>
      slot.roles.includes(field.role) &&
      (rawFits(slot, field) || levelsFor(slot, field).length > 0),
  );
}

/** The level a date enters with: whatever is needed, by month if possible. */
export function levelOf(
  slot: Pick<EditorSlot, "types">,
  field: EditorModelField,
  chosen: string | undefined,
): string {
  const levels = levelsFor(slot, field);
  if (chosen !== undefined && levels.some((level) => level.name === chosen)) return chosen;
  if (rawFits(slot, field)) return "";
  return (levels.find((level) => level.name === "month") ?? levels[0])?.name ?? "";
}

function cutsIn(choice: ModelChoice): ReadonlySet<string> {
  const names = new Set(
    choice.model.fields.filter((f) => f.role === "dimension").map((f) => f.name),
  );
  return new Set(
    Object.values(choice.picks)
      .flat()
      .filter((name) => names.has(name)),
  );
}

/**
 * What is proposed for a slot: the first that serves and is not there yet. A cutoff is not repeated
 * in the whole question (it is a single column); a metric, not in the same slot.
 */
export function nextModelPick(slot: EditorSlot, choice: ModelChoice): string | null {
  const picks = choice.picks[slot.name] ?? [];
  const cuts = cutsIn(choice);
  const found = modelFieldsFor(slot, choice.model).find((field) =>
    field.role === "measure"
      ? !picks.includes(field.name)
      : !cuts.has(field.name) && cuts.size < MAX_CUTS,
  );
  return found?.name ?? null;
}

/**
 * What is proposed on choosing a model: one field in each required slot. A table starts with a
 * cutoff and a metric.
 */
export function initialModelChoice(type: EditorWidgetType, model: EditorModel): ModelChoice {
  const picks: Record<string, string[]> = {};
  const choice = (): ModelChoice => ({ model, picks, levels: {}, currency: "" });
  for (const slot of type.data?.slots ?? []) {
    if (slot.min === 0) continue;
    if (type.category === "tables" && slot.max > 1) {
      const fields = modelFieldsFor(slot, model);
      const first = ["dimension", "measure"].flatMap(
        (role) => fields.find((field) => field.role === role)?.name ?? [],
      );
      picks[slot.name] = first.slice(0, slot.max);
      continue;
    }
    const first = nextModelPick(slot, choice());
    if (first !== null) picks[slot.name] = [first];
  }
  return choice();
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
  return Object.values(choice.picks).some((list) => list.some((name) => names.has(name)));
}

/**
 * Some chosen metric is an amount in the currency of each row, and the model knows how to convert
 * it.
 */
export function offersCurrency(choice: ModelChoice): boolean {
  if (choice.model.currencies.length === 0) return false;
  const picked = new Set(Object.values(choice.picks).flat());
  return choice.model.fields.some((field) => field.money && picked.has(field.name));
}

/** The `modelData` part of a widget, with the alias the page gives the model. */
export function modelDataFor(type: EditorWidgetType, choice: ModelChoice, alias: string) {
  const fields = new Map(choice.model.fields.map((field) => [field.name, field]));
  const slots: Record<string, string[]> = {};
  const measures: string[] = [];
  const by: { dimension: string; level?: string }[] = [];
  for (const slot of type.data?.slots ?? []) {
    const picks = choice.picks[slot.name] ?? [];
    if (picks.length === 0) continue;
    slots[slot.name] = [...picks];
    for (const name of picks) {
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
    slots,
  };
}
