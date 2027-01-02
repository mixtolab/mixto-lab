/**
 * What the page editing screen needs besides the page service (F2 task 21, ADR 0236): the installed
 * widget types, for the gallery and autocomplete, and the published datasets whoever edits can
 * read.
 */
import { type Actor, can, datasetDefinitionDocument, pageDocument } from "@mixto/core";
import { dataModelDatasetIds } from "@mixto/core/data-model";
import { datasetVersion, workspace } from "@mixto/db";
import {
  askedOption,
  conditionsOf,
  conditionValues,
  type DataDeclaration,
  type PanelCondition,
  type PanelControl,
  panelControl,
  placedControl,
  seriesLists,
  type WidgetRegistry,
  type WidgetVersion,
} from "@mixto/widgets";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { isRecord } from "@/lib/page-editor/document";
import type {
  EditorAlongside,
  EditorAsked,
  EditorCondition,
  EditorDataset,
  EditorModel,
  EditorNamed,
  EditorNamedAreas,
  EditorPanel,
  EditorPanelOption,
  EditorTotals,
  EditorTrend,
  EditorWidgetType,
} from "@/lib/page-editor/model";
import { modelFields, modelJoins, modelSets, modelTables } from "@/lib/page-editor/model-fields";
import { keptColumns } from "./data-access";
import { type DataModelDeps, datasetsOf, listDataModels, publishedDataModels } from "./data-models";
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

/**
 * What goes by place with the fields of a slot (ADR 0388): what the slot says and, in the one that is
 * configured field by field, what the panel already said of it.
 */
function alongsideOf(
  version: WidgetVersion,
  schema: unknown,
  name: string,
): EditorAlongside | null {
  const declared = version.data?.slots[name]?.alongside;
  const lists = version.panel === undefined ? [] : seriesLists(version.panel);
  const series = lists.find(({ slot }) => slot === name);
  if (declared === undefined && series === undefined) return null;
  const all = (...lists: (readonly string[] | undefined)[]) => [
    ...new Set(lists.flatMap((one) => one ?? [])),
  ];
  return {
    slots: all(declared?.slots, series?.paired),
    options: all(declared?.options, series?.options).map((option) => {
      const control = panelControl(schema, option);
      if (control?.kind === "values") return { option, empty: control.item.fallback };
      const properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
      const node = properties[option];
      return isRecord(node) && node.default !== undefined ? { option, empty: {} } : { option };
    }),
    // What names one by its place counts those of every list: one that goes moves the next ones.
    places: all(declared?.places, ...(series === undefined ? [] : lists.map((one) => one.places))),
  };
}

/** The option whoever builds the page names the areas of a container in, or `null` if there is none. */
function namedAreas(version: WidgetVersion, schema: unknown): EditorNamedAreas | null {
  const { areas } = version;
  if (areas?.kind !== "option") return null;
  const control = panelControl(schema, areas.option);
  const fields = control?.kind === "items" ? Object.entries(control.fields) : [];
  const named = fields.find(([, field]) => field.kind === "text");
  return { option: areas.option, key: areas.key, label: named?.[0] ?? areas.key };
}

/** The panel a type declares, with the control and the names of each option (ADR 0329). */
function panelOf(version: WidgetVersion, schema: unknown): EditorPanel | null {
  const { panel } = version;
  if (panel === undefined) return null;
  const condition = (declared: PanelCondition): EditorCondition => ({
    option: declared.option,
    is: conditionValues(declared),
    not: declared.not,
    orCompared: declared.orCompared,
    orOf: declared.orOf,
    orFilled: declared.orFilled,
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
    filled: panel.filled?.[path] ?? null,
    gray: grayOf(path),
    empty: panel.empty?.[path] ?? null,
  });
  const lists = seriesLists(panel);
  const areas = namedAreas(version, schema);
  const places = lists.flatMap((one) => one.places ?? []);
  const about = (path: string) => ({
    ofNumbers: panel.ofNumbers?.[path] ?? null,
    needs: panel.needs?.[path] ?? {},
  });
  // What names a field of one slot alone by its place; what counts those of every list goes apart.
  const declared = Object.entries(version.data?.slots ?? {}).map(([slot, { alongside }]) => ({
    slot,
    places: (alongside?.places ?? []).filter((path) => !places.includes(path)),
    options: alongside?.options ?? [],
  }));
  const ofFields = new Set(declared.flatMap(({ options }) => options));
  const namedIn = (slot: string): EditorNamed[] =>
    declared
      .filter((one) => one.slot === slot)
      .flatMap((one) => one.places)
      .map((path) => ({ path, own: ofFields.has(path.split(".")[0] ?? "") }));
  const slotNamed = (path: string) =>
    declared.find((one) => one.places.includes(path))?.slot ?? null;
  /** An option, or a list inside each one of another: `key` is what it is called where it goes. */
  const optionOf = (path: string, key: string, control: PanelControl): EditorPanelOption => {
    const fields = control.kind === "items" ? Object.entries(control.fields) : [];
    const inner = control.kind === "items" ? Object.entries(control.lists ?? {}) : [];
    return {
      option: key,
      control,
      ...names(path, control.kind === "values" || control.kind === "set" ? `${path}.*` : path),
      ...about(path),
      add: panel.add?.[path] ?? null,
      multiline: panel.multiline?.includes(path) ?? false,
      ordered: panel.ordered?.includes(path) ?? false,
      ...(areas?.option === path ? { areas: true as const } : {}),
      names: slotNamed(path),
      fields: fields.map(([name, field]) => {
        const at = `${path}.*.${name}`;
        return {
          key: name,
          control: field,
          ...names(at),
          ...about(at),
          slot: panel.slotValues?.[at] ?? null,
          place: places.includes(at),
          names: slotNamed(at),
        };
      }),
      lists: inner.map(([name, list]) => optionOf(`${path}.*.${name}`, name, list)),
    };
  };
  const read = (options: readonly string[]): EditorPanelOption[] =>
    options.flatMap((option) => {
      const control = placedControl(panel, schema, option);
      return control === null ? [] : [optionOf(option, option, control)];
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
      named: namedIn(series.slot),
    })),
    sections: panel.sections.map(({ label, options }) => ({ label, options: read(options) })),
    compare: read([...(version.askOnAdd?.compare ?? []), ...(panel.compared ?? [])]),
    code: (panel.code ?? []).map((option) => names(option).label),
    asks: Object.entries(panel.asks ?? {}).map(([extra, ask]) => ({
      extra,
      slots: Object.keys(version.data?.extra[extra]?.slots ?? {}),
      from: ask.from ?? {},
      onlyFigures: Object.entries(version.data?.extra[extra]?.slots ?? {}).flatMap(
        ([slot, { roles }]) => (roles.every((role) => role === "measure") ? [slot] : []),
      ),
      optional: Object.entries(version.data?.extra[extra]?.slots ?? {}).flatMap(
        ([slot, { min }]) => (min === 0 ? [slot] : []),
      ),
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
        icon: manifest.icon,
        areas: version.areas?.kind === "fixed" ? Object.keys(version.areas.names) : null,
        areasFrom: namedAreas(version, optionSchema),
        data:
          data === null
            ? null
            : {
                required: data.required,
                slots: Object.entries(data.slots).map(([name, { alongside: _, ...slot }]) => {
                  const alongside = alongsideOf(version, optionSchema, name);
                  return {
                    name,
                    ...slot,
                    ...(data.compare ? { compares: true as const } : {}),
                    ...(alongside === null ? {} : { alongside }),
                  };
                }),
                // What belongs to a model is a single result and always carries some metric.
                model:
                  Object.values(data.extra).every((extra) => !extra.required) &&
                  Object.values(data.slots).some((slot) => slot.roles.includes("measure")),
                compare: data.compare,
                ...(data.before === undefined ? {} : { before: data.before }),
                trend: trendOf(data),
                totals: totalsOf(data, version.panel),
                ...(data.wholes === undefined ? {} : { wholes: Object.keys(data.wholes) }),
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
        events: Object.fromEntries(
          Object.entries(version.events).map(([name, { label, point, value }]) => [
            name,
            { label, point, fields: value.includes("field") },
          ]),
        ),
        clears: version.events.clear !== undefined,
        ...(version.starts === undefined ? {} : { starts: version.starts }),
        ...(version.startsCompared === true ? { startsCompared: true as const } : {}),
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
 * their published version: what a page can use. Without `query.use` the list goes empty.
 */
export async function editorDatasets(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<EditorDataset[]> {
  if (!can(actor, "query.use", { type: "query", workspaceId })) return [];
  const found = await listDatasets(deps, actor, workspaceId, { limit: MAX_LIST_LIMIT });
  const published = found.flatMap((d) => (d.published ? [{ ...d, version: d.published.id }] : []));
  if (published.length === 0) return [];
  const [rows, kept] = await Promise.all([
    deps.db
      .select({ id: datasetVersion.id, definition: datasetVersion.definition })
      .from(datasetVersion)
      .where(
        inArray(
          datasetVersion.id,
          published.map((d) => d.version),
        ),
      ),
    keptColumns(deps.db, workspaceId),
  ]);
  const definitions = new Map(rows.map((r) => [r.id, r.definition]));
  return published.flatMap((d) => {
    const raw = definitions.get(d.version);
    if (raw === undefined) return [];
    const definition = datasetDefinitionDocument.parse(raw).value;
    const closed = kept(d.id, definition.columns);
    return [
      {
        id: d.id,
        name: d.name,
        columns: definition.columns.map(
          ({ name, type, label, role, format, decimals, currency, unit, dateUnit, formula }) => ({
            name,
            type,
            label,
            role,
            format,
            decimals,
            unit,
            ...(currency ? { currency } : {}),
            ...(dateUnit ? { dateUnit } : {}),
            ...(formula ? { calculated: true } : {}),
            ...(closed.has(name) ? { hidden: true } : {}),
          }),
        ),
        source:
          d.connectionName === null || d.connectorId === null
            ? null
            : {
                name: d.connectionName,
                connector: d.connectorId,
                family: deps.registry?.get(d.connectorId)?.manifest.family ?? null,
              },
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

/**
 * The published models the person can put in a page: those they can use and whose datasets they
 * can all read, which is what saving the page asks for (ADR 0246).
 */
export async function editorModels(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<EditorModel[]> {
  if (!can(actor, "query.use", { type: "query", workspaceId })) return [];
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
      can(actor, "query.use", { type: "query", workspaceId, id: dataset }),
    );
    return reads ? [{ id, name, model }] : [];
  });
  if (readable.length === 0) return [];
  const [datasets, kept] = await Promise.all([
    datasetsOf(
      deps.db,
      workspaceId,
      readable.flatMap(({ model }) => dataModelDatasetIds(model)),
    ),
    keptColumns(deps.db, workspaceId),
  ]);
  const [settings] = await deps.db
    .select({ currency: workspace.currency, locale: workspace.locale })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  const order = new Intl.Collator(settings?.locale);
  const columns = new Map(
    [...datasets].map(([id, one]) => [id, one.published?.definition.columns ?? []]),
  );
  const closed = new Map([...columns].map(([id, all]) => [id, kept(id, all)]));
  return readable.map(({ id, name, model }) => ({
    id,
    name,
    fields: modelFields(model, columns, order).map((field) =>
      (field.columns ?? []).some(({ table, column }) =>
        closed.get(model.tables[table]?.datasetId ?? "")?.has(column),
      )
        ? { ...field, hidden: true }
        : field,
    ),
    tables: modelTables(model),
    joins: modelJoins(model),
    sets: modelSets(model),
    currencies:
      model.rates === undefined
        ? []
        : [...new Set([settings?.currency, model.rates.baseCurrency])].filter(
            (code): code is string => Boolean(code),
          ),
  }));
}
