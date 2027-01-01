/**
 * What the page editing screen needs besides the page service (F2 task 21, ADR 0236): the installed
 * widget types, for the gallery and autocomplete, and the published datasets whoever edits can
 * read.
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
  dataModelMeasureRowTables,
  dataModelPaths,
  isFormulaMeasure,
  usesComparison,
} from "@mixto/core/data-model";
import { datasetVersion, workspace } from "@mixto/db";
import {
  askedOption,
  conditionsOf,
  conditionValues,
  type DataDeclaration,
  type PanelCondition,
  panelControl,
  seriesLists,
  type WidgetRegistry,
  type WidgetVersion,
} from "@mixto/widgets";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type {
  EditorAsked,
  EditorCondition,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorModelLevel,
  EditorPanel,
  EditorPanelOption,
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

/**
 * The slot whose measures accompany the additional shapes: the first mandatory one that accepts them.
 */
const measureSource = (data: DataDeclaration) =>
  Object.entries(data.slots).find(([, slot]) => slot.min > 0 && slot.roles.includes("measure"));

/** The additional shape of measures only: the total. That of an option is asked for by its option. */
function totalsOf(data: DataDeclaration, panel: WidgetVersion["panel"]): EditorTotals | null {
  const source = measureSource(data);
  if (source === undefined) return null;
  for (const [extra, declaration] of Object.entries(data.extra)) {
    if (panel?.asks?.[extra] !== undefined) continue;
    const [only, other] = Object.entries(declaration.slots);
    if (only === undefined || other !== undefined) continue;
    const [values, slot] = only;
    if (slot.min > 0 && slot.roles.every((role) => role === "measure")) {
      return { extra, values, source: source[0], max: slot.max };
    }
  }
  return null;
}

/**
 * The additional shape that follows a measure over time: the one that only asks for an axis of dates and
 * values.
 */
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

/** The `askOnAdd` options, read from the schema and with their names. */
function askedBy(version: WidgetVersion, schema: unknown) {
  const read = (paths: readonly string[] = []): EditorAsked[] =>
    paths.flatMap((path) => {
      const option = askedOption(schema, path);
      const label = version.optionLabels[path];
      // The registry already rejected those that cannot be asked or have no name.
      if (option === null || label === undefined) return [];
      return [{ ...option, label, valueLabels: version.valueLabels[path] ?? {} }];
    });
  return { compare: read(version.askOnAdd?.compare), trend: read(version.askOnAdd?.trend) };
}

/** The panel a type declares, with the control and the names of each option (ADR 0329). */
function panelOf(version: WidgetVersion, schema: unknown): EditorPanel | null {
  const { panel } = version;
  if (panel === undefined) return null;
  const condition = (declared: PanelCondition): EditorCondition => ({
    option: declared.option,
    is: conditionValues(declared),
    or: declared.or && condition(declared.or),
  });
  const grayOf = (path: string) => {
    const declared = panel.gray?.[path];
    if (declared === undefined) return null;
    return declared === null ? ("always" as const) : condition(declared);
  };
  const names = (path: string, valuePath = path) => ({
    // The registry already rejected an option without a name.
    label: panel.labels?.[path] ?? version.optionLabels[path] ?? { es: path, en: path },
    valueLabels: version.valueLabels[valuePath] ?? {},
    when: conditionsOf(panel.when?.[path]).map(condition),
    gray: grayOf(path),
    empty: panel.empty?.[path] ?? null,
  });
  const lists = seriesLists(panel);
  const places = lists.flatMap((one) => one.places ?? []);
  const read = (options: readonly string[]): EditorPanelOption[] =>
    options.flatMap((option) => {
      const control = panelControl(schema, option);
      if (control === null) return [];
      const fields = control.kind === "items" ? Object.entries(control.fields) : [];
      return [
        {
          option,
          control,
          ...names(option, control.kind === "values" ? `${option}.*` : option),
          add: panel.add?.[option] ?? null,
          multiline: panel.multiline?.includes(option) ?? false,
          ordered: panel.ordered?.includes(option) ?? false,
          fields: fields.map(([key, field]) => {
            const path = `${option}.*.${key}`;
            return {
              key,
              control: field,
              ...names(path),
              slot: panel.slotValues?.[path] ?? null,
              place: places.includes(path),
            };
          }),
        },
      ];
    });
  return {
    series: lists.map((series, at) => ({
      slot: series.slot,
      name: series.name,
      add: series.add,
      remove: series.remove,
      options: read(series.options),
      paired: series.paired ?? [],
      // What names one by its place counts them all: one that goes moves those of the next lists.
      places: [...new Set(places)],
      before: lists.slice(0, at).map(({ slot }) => slot),
    })),
    sections: panel.sections.map(({ label, options }) => ({ label, options: read(options) })),
    compare: read([...(version.askOnAdd?.compare ?? []), ...(panel.compared ?? [])]),
    code: (panel.code ?? []).map((option) => names(option).label),
    asks: Object.entries(panel.asks ?? {}).map(([extra, ask]) => ({
      extra,
      slots: Object.keys(version.data?.extra[extra]?.slots ?? {}),
      when: conditionsOf(ask.when).map(condition),
      unless: ask.unless ?? [],
    })),
  };
}

/** The installed widget types, with what is needed to add them. None is named. */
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
                // What belongs to a model is a single result and always carries some metric.
                model:
                  Object.values(data.extra).every((extra) => !extra.required) &&
                  Object.values(data.slots).some((slot) => slot.roles.includes("measure")),
                compare: data.compare,
                trend: trendOf(data),
                totals: totalsOf(data, version.panel),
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
        panel: panelOf(version, optionSchema),
        clears: version.events.clear !== undefined,
        optionSchema,
      },
    ];
  });
}

/** The JSON schema of the page document, for autocomplete. */
export function pageJsonSchema(): unknown {
  const current = pageDocument.versions[pageDocument.currentVersion];
  return current ? z.toJSONSchema(current, { target: "draft-2020-12", io: "input" }) : {};
}

/**
 * The published datasets of the workspace the person can read, with the columns and parameters of
 * their published version: what a page can use. Without `query.edit` the list goes empty.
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
        columns: definition.columns.map(
          ({ name, type, label, role, format, decimals, unit, dateUnit }) => ({
            name,
            type,
            label,
            role,
            format,
            decimals,
            unit,
            ...(dateUnit ? { dateUnit } : {}),
          }),
        ),
        parameters: definition.parameters.map((p) => ({
          name: p.name,
          type: p.type,
          itemType: p.type === "list" ? p.itemType : null,
          needsValue: p.required && p.default === null,
          hasDefault: p.default !== null,
          ...(p.default === null ? {} : { default: p.default }),
          ...(p.type === "date_range" && p.column !== null ? { column: p.column } : {}),
          label: p.label,
          choices: p.type === "choice" ? p.options : [],
        })),
      },
    ];
  });
}

/** The usual levels the engine knows how to cut: by hour, not yet. */
const PERIOD_LEVELS: readonly EditorModelLevel[] = GRANULARITIES.filter(
  (level) => level !== "hour",
).map((name) => ({ name, label: null, type: "date" }));

/**
 * For one metric, the dimensions that reach all the tables it computes over, each with the dataset
 * columns it is there: a dimension is one column, and the common date, the date of each table.
 */
function cutsOf(model: DataModel): (measure: string) => NonNullable<EditorModelField["cuts"]> {
  const pathBetween = dataModelPaths(model);
  const sourceOf = (table: string, column: string) => {
    const datasetId = model.tables[table]?.datasetId;
    return datasetId === undefined ? null : { datasetId: datasetId.toLowerCase(), column };
  };
  return (measure) => {
    const tables = dataModelMeasureRowTables(model, measure) ?? [];
    if (tables.length === 0) return {};
    const cuts = Object.entries(model.dimensions).flatMap(([name, dimension]) => {
      const reached = tables.every((from) => pathBetween(from, dimension.table).kind === "one");
      const source = sourceOf(dimension.table, dimension.column);
      return reached && source !== null ? [[name, [source]] as const] : [];
    });
    const { time } = model;
    const dates = tables.map((table) => {
      const found = model.tables[table];
      const column = found === undefined || !("date" in found) ? undefined : found.date?.column;
      return column === undefined ? null : sourceOf(table, column);
    });
    const dated = dates.flatMap((one) => (one === null ? [] : [one]));
    return Object.fromEntries([
      ...cuts,
      ...(time !== undefined && dated.length === tables.length
        ? [[time.dimension, dated] as const]
        : []),
    ]);
  };
}

/**
 * The metrics and breakdowns of a model, as whoever builds a page chooses them: by their visible name,
 * with the common date before the other breakdowns. What points to a column its dataset no longer
 * brings is left out: it could not be drawn.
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
  // A widget does not yet say which period to compare with: the metrics that ask for it are not
  // offered.
  const offered = Object.entries(model.measures).filter(([name]) => !usesComparison(model, name));
  const cutsFor = cutsOf(model);
  const measures = offered.map(([name, measure]): EditorModelField => {
    // Offers to choose a currency: an amount from a formula, or one whose currency changes per row.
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
      cuts: cutsFor(name),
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
 * The published models the person can put in a page: those they can edit and whose datasets they
 * can all read, which is what saving the page asks for (ADR 0246).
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
