/**
 * Lo que la app guarda de un modelo además de su documento (F5a tarea 3, ADR 0239): los topes de
 * sus textos y de qué partes del documento depende una medida, para saber si su marca de
 * verificada sigue valiendo.
 */
import type { DataModel, DataModelMeasure } from "./data-model";
import { isFormulaMeasure } from "./data-model-formulas";
import { namesIn } from "./formula/names";

export const DATA_MODEL_NAME_MAX_LENGTH = 120;
export const DATA_MODEL_DESCRIPTION_MAX_LENGTH = 1000;
export const DATA_MODEL_NOTE_MAX_LENGTH = 500;

const own = <T>(map: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(map, name) ? map[name] : undefined;

/**
 * La medida y las que usa su fórmula, las de esas también: si cambia cualquiera, la cifra puede ser
 * otra. `null` si el modelo no tiene esa medida.
 */
function measuresBehind(
  model: DataModel,
  measure: string,
): ReadonlyMap<string, DataModelMeasure> | null {
  const behind = new Map<string, DataModelMeasure>();
  const pending = [measure];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const found = behind.has(name) ? undefined : own(model.measures, name);
    if (found === undefined) continue;
    behind.set(name, found);
    if (isFormulaMeasure(found)) {
      pending.push(...namesIn(found.value.formula).measures.map((one) => one.name));
    }
  }
  return behind.has(measure) ? behind : null;
}

/**
 * Si la cifra de la medida puede ser un monto que se convierte. El documento no basta para saberlo:
 * una que no dice moneda toma la de la columna del dataset (ADR 0237, punto 8), así que todo lo
 * que no cuenta puede depender de las tasas, y una fórmula también.
 */
const mayConvert = (measure: DataModelMeasure): boolean =>
  isFormulaMeasure(measure) ||
  (measure.value.agg !== "count_rows" &&
    measure.value.agg !== "count" &&
    measure.value.agg !== "count_distinct");

/** Los cortes de los `TOTAL` de una fórmula: dimensiones del modelo, que se nombran sin tabla. */
const cutsOf = (measure: DataModelMeasure): string[] =>
  isFormulaMeasure(measure)
    ? namesIn(measure.value.formula).columns.flatMap(({ table, name }) =>
        table === undefined ? [name] : [],
      )
    : [];

/** Las tablas que nombra una medida ella misma. */
function namedTables(model: DataModel, measure: DataModelMeasure): string[] {
  if (!isFormulaMeasure(measure)) return [measure.table];
  const { formula, currency } = measure.value;
  const { columns, tables } = namesIn(formula);
  return [
    ...tables.map((one) => one.name),
    ...columns.flatMap(({ table }) => (table === undefined ? [] : [table])),
    ...cutsOf(measure).flatMap((cut) => own(model.dimensions, cut)?.table ?? []),
    ...(currency?.kind === "column" ? currency.columns.map((one) => one.table) : []),
  ];
}

/**
 * Las tablas de las que puede depender el valor de una medida: las que nombra ella o las medidas que
 * usa, las que se alcanzan desde ellas por las relaciones (todas, no solo las marcadas por defecto),
 * el calendario y, si puede ser un monto, las tasas. `null` si el modelo no tiene esa medida.
 */
export function dataModelMeasureTables(model: DataModel, measure: string): string[] | null {
  const behind = measuresBehind(model, measure);
  if (behind === null) return null;
  const parts = [...behind.values()];
  const reached = new Set(parts.flatMap((one) => namedTables(model, one)));
  const relations = Object.values(model.relations);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { from, to, cardinality } of relations) {
      // Una `one_to_one` se recorre también al revés.
      const back = cardinality === "one_to_one" && reached.has(to) ? from : null;
      const next = reached.has(from) && !reached.has(to) ? to : back;
      if (next !== null && !reached.has(next)) {
        reached.add(next);
        grew = true;
      }
    }
  }
  if (model.time?.calendar) reached.add(model.time.calendar.table);
  if (model.rates && parts.some(mayConvert)) reached.add(model.rates.table);
  return [...reached].sort();
}

/**
 * Lo del espacio de trabajo que puede cambiar la cifra sin que cambien el modelo ni sus datasets:
 * la zona horaria y el primer día de la semana los reciben las consultas de los datasets, y la
 * moneda es la de un monto que no dice la suya. El idioma y los formatos solo cambian cómo se
 * ordena y se muestra, y no entran.
 */
export interface DataModelMeasureSettings {
  readonly timezone: string;
  readonly weekStart: number;
  /** Solo si la cifra puede ser un monto. */
  readonly currency?: string | undefined;
}

/**
 * Los ajustes del espacio con que se calcula una medida, para guardarlos con su marca. Peca de
 * amplia, como `dataModelMeasureBasis`: no mira si las consultas usan la zona o la semana. `null`
 * si el modelo no tiene esa medida.
 */
export function dataModelMeasureSettings(
  model: DataModel,
  measure: string,
  workspace: { readonly timezone: string; readonly weekStart: number; readonly currency: string },
): DataModelMeasureSettings | null {
  const definition = own(model.measures, measure);
  if (definition === undefined) return null;
  const { timezone, weekStart, currency } = workspace;
  return { timezone, weekStart, ...(mayConvert(definition) ? { currency } : {}) };
}

/**
 * Las partes del documento que dicen cuánto vale una medida. Dos modelos con la misma base
 * calculan lo mismo con los mismos datos; si cambia algo de ella, una marca de verificada deja de
 * valer. Peca de amplia a propósito: entra todo lo que la medida alcanza, lo use hoy o no.
 */
export function dataModelMeasureBasis(model: DataModel, measure: string) {
  const tables = dataModelMeasureTables(model, measure);
  const behind = measuresBehind(model, measure);
  if (tables === null || behind === null) return null;
  const inside = new Set(tables);
  const parts = [...behind.values()];
  return {
    measures: Object.fromEntries(behind),
    cuts: Object.fromEntries(
      parts.flatMap(cutsOf).map((name) => [name, own(model.dimensions, name) ?? null]),
    ),
    tables: Object.fromEntries(tables.map((name) => [name, own(model.tables, name) ?? null])),
    relations: Object.fromEntries(
      Object.entries(model.relations).filter(([, relation]) => inside.has(relation.from)),
    ),
    time: model.time ?? null,
    rates: parts.some(mayConvert) ? (model.rates ?? null) : null,
    openTables: model.openTables
      .filter((one) => inside.has(one.table))
      .map((one) => JSON.stringify([one.table, one.attribute]))
      .sort(),
  };
}

/**
 * Qué tabla queda abierta, sobre qué dataset y para qué atributo (ADR 0225, punto 4.5). Van los
 * dos: apuntar el mismo nombre a otro dataset abre otra cosa, y abrir otra tabla del mismo dataset
 * también, porque lo que la limita son sus relaciones.
 */
export function dataModelOpened(model: DataModel): string[] {
  const opened = model.openTables.map((one) =>
    JSON.stringify([one.table, own(model.tables, one.table)?.datasetId ?? null, one.attribute]),
  );
  return [...new Set(opened)].sort();
}
