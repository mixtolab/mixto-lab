/**
 * Lo que la pantalla de edición de páginas necesita además del servicio de páginas (tarea 21 de F2,
 * ADR 0236): los tipos de widget instalados, para la galería y el autocompletado, y los datasets
 * publicados que quien edita puede leer.
 */
import {
  type Actor,
  can,
  type DatasetColumnType,
  datasetDefinitionDocument,
  GRANULARITIES,
  pageDocument,
} from "@mixto/core";
import {
  type DataModel,
  dataModelDatasetIds,
  isFormulaMeasure,
  usesComparison,
} from "@mixto/core/data-model";
import { datasetVersion, workspace } from "@mixto/db";
import {
  askedOption,
  type DataDeclaration,
  type WidgetRegistry,
  type WidgetVersion,
} from "@mixto/widgets";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type {
  EditorAsked,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorModelLevel,
  EditorTotals,
  EditorTrend,
  EditorWidgetType,
} from "@/lib/page-editor/model";
import {
  type DataModelDeps,
  datasetsOf,
  listDataModels,
  type ModelDatasetRow,
  publishedDataModels,
} from "./data-models";
import { type DatasetDeps, listDatasets, MAX_LIST_LIMIT } from "./datasets";

/** La ranura cuyas medidas acompañan las formas adicionales: la primera obligatoria que las acepte. */
const measureSource = (data: DataDeclaration) =>
  Object.entries(data.slots).find(([, slot]) => slot.min > 0 && slot.roles.includes("measure"));

/** La forma adicional de solo medidas: el total. */
function totalsOf(data: DataDeclaration): EditorTotals | null {
  const source = measureSource(data);
  if (source === undefined) return null;
  for (const [extra, declaration] of Object.entries(data.extra)) {
    const [only, other] = Object.entries(declaration.slots);
    if (only === undefined || other !== undefined) continue;
    const [values, slot] = only;
    if (slot.min > 0 && slot.roles.every((role) => role === "measure")) {
      return { extra, values, source: source[0], max: slot.max };
    }
  }
  return null;
}

/** La forma adicional que sigue una medida en el tiempo: la que solo pide un eje de fechas y valores. */
function trendOf(data: DataDeclaration): EditorTrend | null {
  const source = measureSource(data);
  if (source === undefined) return null;
  for (const [extra, declaration] of Object.entries(data.extra)) {
    const slots = Object.entries(declaration.slots);
    const axis = slots.find(
      ([, slot]) =>
        slot.roles.every((role) => role === "dimension") &&
        slot.types.every((type) => type === "date" || type === "datetime"),
    );
    const values = slots.find(([, slot]) => slot.roles.includes("measure"));
    if (slots.length === 2 && axis !== undefined && values !== undefined) {
      return {
        extra,
        axis: axis[0],
        values: values[0],
        source: source[0],
        max: values[1].max,
      };
    }
  }
  return null;
}

/** Las opciones de `askOnAdd`, leídas del esquema y con sus nombres. */
function askedBy(version: WidgetVersion, schema: unknown) {
  const read = (paths: readonly string[] = []): EditorAsked[] =>
    paths.flatMap((path) => {
      const option = askedOption(schema, path);
      const label = version.optionLabels[path];
      // El registro ya rechazó las que no se pueden preguntar o no tienen nombre.
      if (option === null || label === undefined) return [];
      return [{ ...option, label, valueLabels: version.valueLabels[path] ?? {} }];
    });
  return { compare: read(version.askOnAdd?.compare), trend: read(version.askOnAdd?.trend) };
}

/** Los tipos de widget instalados, con lo que hace falta para agregarlos. Ninguno se nombra. */
export function editorWidgetTypes(registry: WidgetRegistry): EditorWidgetType[] {
  return registry.list().flatMap((manifest) => {
    const version = registry.require(manifest.type).versions[manifest.version];
    if (!version) return [];
    const { data } = version;
    const optionSchema = z.toJSONSchema(version.options, {
      target: "draft-2020-12",
      io: "input",
    });
    return [
      {
        type: manifest.type,
        version: manifest.version,
        name: manifest.name,
        description: manifest.description,
        category: manifest.category,
        areas: version.areas?.kind === "fixed" ? Object.keys(version.areas.names) : null,
        data:
          data === null
            ? null
            : {
                required: data.required,
                slots: Object.entries(data.slots).map(([name, slot]) => ({ name, ...slot })),
                // Lo de un modelo es un solo resultado y siempre lleva alguna métrica.
                model:
                  Object.values(data.extra).every((extra) => !extra.required) &&
                  Object.values(data.slots).some((slot) => slot.roles.includes("measure")),
                compare: data.compare,
                trend: trendOf(data),
                totals: totalsOf(data),
                asked: askedBy(version, optionSchema),
              },
        sizes: {
          phone: version.size.phone.recommended,
          tablet: version.size.tablet.recommended,
          desktop: version.size.desktop.recommended,
        },
        minSizes: {
          phone: version.size.phone.min,
          tablet: version.size.tablet.min,
          desktop: version.size.desktop.min,
        },
        writes: version.events.change?.value ?? [],
        optionSchema,
      },
    ];
  });
}

/** El esquema JSON del documento de página, para autocompletar. */
export function pageJsonSchema(): unknown {
  const current = pageDocument.versions[pageDocument.currentVersion];
  return current ? z.toJSONSchema(current, { target: "draft-2020-12", io: "input" }) : {};
}

/**
 * Los datasets publicados del espacio que la persona puede leer, con las columnas y los parámetros
 * de su versión publicada: lo que una página puede usar. Sin `query.edit` la lista va vacía.
 */
export async function editorDatasets(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<EditorDataset[]> {
  if (!can(actor, "query.edit", { type: "query", workspaceId })) return [];
  const found = await listDatasets(deps, actor, workspaceId, { limit: MAX_LIST_LIMIT });
  const published = found.flatMap((d) => (d.published ? [{ ...d, version: d.published.id }] : []));
  if (published.length === 0) return [];
  const rows = await deps.db
    .select({ id: datasetVersion.id, definition: datasetVersion.definition })
    .from(datasetVersion)
    .where(
      inArray(
        datasetVersion.id,
        published.map((d) => d.version),
      ),
    );
  const definitions = new Map(rows.map((r) => [r.id, r.definition]));
  return published.flatMap((d) => {
    const raw = definitions.get(d.version);
    if (raw === undefined) return [];
    const definition = datasetDefinitionDocument.parse(raw).value;
    return [
      {
        id: d.id,
        name: d.name,
        columns: definition.columns.map(({ name, type, label }) => ({ name, type, label })),
        parameters: definition.parameters.map((p) => ({
          name: p.name,
          type: p.type,
          itemType: p.type === "list" ? p.itemType : null,
          needsValue: p.required && p.default === null,
          hasDefault: p.default !== null,
          label: p.label,
          choices: p.type === "choice" ? p.options : [],
        })),
      },
    ];
  });
}

/** Los niveles de siempre que el motor sabe cortar: por hora, todavía no. */
const PERIOD_LEVELS: readonly EditorModelLevel[] = GRANULARITIES.filter(
  (level) => level !== "hour",
).map((name) => ({ name, label: null, type: "date" }));

/**
 * Las métricas y los cortes de un modelo, como los elige quien arma una página: por su nombre visible,
 * con la fecha común antes que los demás cortes. Lo que apunta a una columna que su dataset ya no trae
 * queda fuera: no se podría dibujar.
 */
export function modelFields(
  model: DataModel,
  datasets: ReadonlyMap<string, ModelDatasetRow>,
  order: Intl.Collator,
): EditorModelField[] {
  const byLabel = (a: EditorModelField, b: EditorModelField) =>
    order.compare(a.label, b.label) || order.compare(a.name, b.name);
  const columnType = (table: string, column: string): DatasetColumnType | null => {
    const datasetId = model.tables[table]?.datasetId;
    if (datasetId === undefined) return null;
    const found = datasets.get(datasetId)?.published?.definition.columns;
    return found?.find((one) => one.name === column)?.type ?? null;
  };
  // Un widget todavía no dice con qué período comparar: las métricas que lo piden no se ofrecen.
  const offered = Object.entries(model.measures).filter(([name]) => !usesComparison(model, name));
  const measures = offered.map(([name, measure]): EditorModelField => {
    // Ofrece elegir moneda: un monto de una fórmula, o uno cuya moneda cambia por fila.
    const money = isFormulaMeasure(measure)
      ? measure.format?.kind === "currency" || measure.value.currency?.kind === "column"
      : measure.format?.kind === "currency" && measure.format.currency.kind === "column";
    return {
      name,
      label: measure.label ?? name,
      description: measure.description ?? null,
      role: "measure",
      type: "decimal",
      levels: [],
      levelRequired: false,
      money,
    };
  });
  const { time } = model;
  const dates: EditorModelField[] = [];
  if (time !== undefined) {
    const own = (time.calendar?.levels ?? []).flatMap((level): EditorModelLevel[] => {
      const type = columnType(time.calendar?.table ?? "", level.column);
      return type === null ? [] : [{ name: level.name, label: level.label ?? level.name, type }];
    });
    dates.push({
      name: time.dimension,
      label: time.label ?? time.dimension,
      description: time.description ?? null,
      role: "dimension",
      type: "date",
      levels: [...PERIOD_LEVELS, ...own],
      levelRequired: true,
      money: false,
    });
  }
  const cuts = Object.entries(model.dimensions).flatMap(([name, dimension]): EditorModelField[] => {
    const type = columnType(dimension.table, dimension.column);
    if (type === null) return [];
    return [
      {
        name,
        label: dimension.label ?? name,
        description: dimension.description ?? null,
        role: "dimension",
        type,
        levels: dimension.date === undefined ? [] : PERIOD_LEVELS,
        levelRequired: false,
        money: false,
      },
    ];
  });
  return [...measures.sort(byLabel), ...dates, ...cuts.sort(byLabel)];
}

/**
 * Los modelos publicados que la persona puede poner en una página: los que puede editar y cuyos
 * datasets puede leer todos, que es lo que pide guardar la página (ADR 0246).
 */
export async function editorModels(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<EditorModel[]> {
  if (!can(actor, "query.edit", { type: "query", workspaceId })) return [];
  const listed = (await listDataModels(deps, actor, workspaceId)).filter(
    (one) => one.published !== null,
  );
  if (listed.length === 0) return [];
  const published = await publishedDataModels(
    deps.db,
    workspaceId,
    listed.map((one) => one.id),
  );
  const readable = listed.flatMap(({ id, name }) => {
    const model = published.get(id);
    if (!model) return [];
    const reads = dataModelDatasetIds(model).every((dataset) =>
      can(actor, "query.edit", { type: "query", workspaceId, id: dataset }),
    );
    return reads ? [{ id, name, model }] : [];
  });
  if (readable.length === 0) return [];
  const datasets = await datasetsOf(
    deps.db,
    workspaceId,
    readable.flatMap(({ model }) => dataModelDatasetIds(model)),
  );
  const [settings] = await deps.db
    .select({ currency: workspace.currency, locale: workspace.locale })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  const order = new Intl.Collator(settings?.locale);
  return readable.map(({ id, name, model }) => ({
    id,
    name,
    fields: modelFields(model, datasets, order),
    currencies:
      model.rates === undefined
        ? []
        : [...new Set([settings?.currency, model.rates.baseCurrency])].filter(
            (code): code is string => Boolean(code),
          ),
  }));
}
