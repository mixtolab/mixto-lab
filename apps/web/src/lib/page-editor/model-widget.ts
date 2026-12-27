/**
 * Un widget que pregunta a un modelo de datos (ADR 0246): qué se puede elegir en cada ranura y qué
 * queda escrito. Aquí no se elige cómo se suma nada: eso lo dice la métrica del modelo.
 */
import type {
  EditorModel,
  EditorModelField,
  EditorModelLevel,
  EditorSlot,
  EditorWidgetType,
} from "./model";

/** Lo que una pregunta acepta de cortes distintos (el contrato de la página). */
const MAX_CUTS = 10;

export interface ModelChoice {
  readonly model: EditorModel;
  /** Por ranura, los nombres de las métricas y los cortes elegidos. */
  readonly picks: Readonly<Record<string, readonly string[]>>;
  /** Por corte de fecha, cada cuánto; vacío es la fecha tal cual. */
  readonly levels: Readonly<Record<string, string>>;
  /** En qué moneda ver los montos; vacío, cada uno en la suya. */
  readonly currency: string;
}

/** Los niveles de una fecha que dan un valor de un tipo que la ranura acepta. */
export function levelsFor(
  slot: Pick<EditorSlot, "types">,
  field: EditorModelField,
): readonly EditorModelLevel[] {
  return field.levels.filter((level) => slot.types.includes(level.type));
}

/** La fecha tal cual, sin nivel, sirve en la ranura. */
export const rawFits = (slot: Pick<EditorSlot, "types">, field: EditorModelField): boolean =>
  !field.levelRequired && slot.types.includes(field.type);

/** Las métricas y los cortes que una ranura acepta. */
export function modelFieldsFor(slot: EditorSlot, model: EditorModel): readonly EditorModelField[] {
  return model.fields.filter(
    (field) =>
      slot.roles.includes(field.role) &&
      (rawFits(slot, field) || levelsFor(slot, field).length > 0),
  );
}

/** El nivel con que entra una fecha: el que haga falta, por mes si se puede. */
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
 * Lo que se propone para una ranura: lo primero que sirve y todavía no está. Un corte no se repite
 * en toda la pregunta (es una sola columna); una métrica, no en la misma ranura.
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
 * Lo que se propone al elegir un modelo: un campo en cada ranura obligatoria. Una tabla parte con un
 * corte y una métrica.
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

/** Las ranuras obligatorias que todavía no tienen los campos que piden. */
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

/** Una pregunta a un modelo lleva al menos una métrica. */
export function hasMeasure(choice: ModelChoice): boolean {
  const names = measureNames(choice.model);
  return Object.values(choice.picks).some((list) => list.some((name) => names.has(name)));
}

/** Alguna métrica elegida es un monto en la moneda de cada fila, y el modelo sabe convertirlo. */
export function offersCurrency(choice: ModelChoice): boolean {
  if (choice.model.currencies.length === 0) return false;
  const picked = new Set(Object.values(choice.picks).flat());
  return choice.model.fields.some((field) => field.money && picked.has(field.name));
}

/** La parte `modelData` de un widget, con el alias que la página le da al modelo. */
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
