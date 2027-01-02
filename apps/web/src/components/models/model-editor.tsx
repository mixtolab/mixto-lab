"use client";

/**
 * A model seen as a map (ADR 0360): its tables with what they bring, how they join, what is measured
 * in them and which pages ask for it. Whatever is chosen is said in one line over the map, where it is
 * also changed, and is tried with its data under it. Whoever does not change it sees what is published
 * and, in that line, asks for what should change (ADR 0393).
 */
import type { DataModelRelation } from "@mixto/core/data-model";
import { printFormula } from "@mixto/core/formula";
import { iconButtonClass } from "@mixto/ui";
import type { WidgetFormatEnvironment } from "@mixto/widgets";
import { CalendarDays, History, Lock, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { AskData, type Wanted } from "@/components/data-requests/ask-data";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { FootNotice, InFoot } from "@/components/workbench/foot";
import { SidePanel } from "@/components/workbench/side-panel";
import { Strip } from "@/components/workbench/strip";
import { UndoTools, useUndoKeys } from "@/components/workbench/undo-tools";
import { UnsavedMark, Workbench, WorkbenchBar } from "@/components/workbench/workbench";
import { createDatasetClient } from "@/lib/dataset-client";
import { createModelClient } from "@/lib/model-client";
import { removeMeasure, removeRelation, removeSet, withSet } from "@/lib/model-editor/document";
import {
  emptyMeasureForm,
  type MeasureForm,
  measureForm,
  startedMeasureForm,
} from "@/lib/model-editor/measure-form";
import type { ModelDataset } from "@/lib/model-editor/types";
import type { ModelPlace } from "@/lib/model-map/address";
import {
  type ModelStart,
  offers as offersOf,
  withMeasure,
  withoutTable,
  withRelation,
  withSummary,
  withTable,
} from "@/lib/model-map/changes";
import { type MapChoice, type MapTable, modelMap, stillThere } from "@/lib/model-map/graph";
import { joinableWith, joinedTables, joinOf } from "@/lib/model-map/joinable";
import type { ModelPage } from "@/lib/model-map/pages";
import type { AskedCut } from "@/lib/model-map/questions";
import { workspaceHref } from "@/lib/nav";
import type {
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorModelTable,
} from "@/lib/page-editor/model";
import { modelFields, modelJoins, modelSets, modelTables } from "@/lib/page-editor/model-fields";
import { useWidgetFormat } from "@/lib/use-widget-format";
import { PublishImpactDialog } from "../publish-impact-dialog";
import { BringPanel } from "./bring-panel";
import { CalendarPanel } from "./calendar-panel";
import { JoinPanel } from "./join-panel";
import { MeasurePanel } from "./measure-panel";
import { ModelData } from "./model-data";
import { joinTitles, ModelMapView } from "./model-map";
import { brokenOf, ModelProblems } from "./model-problems";
import {
  ColumnStrip,
  JoinStrip,
  MeasureStrip,
  ModelStrip,
  PageStrip,
  SeenColumnStrip,
  SetStrip,
  TableStrip,
} from "./model-strip";
import { ColumnTest, JoinTest, MeasureTest, OfferTest, TableTest } from "./model-test";
import { ModelVersions } from "./model-versions";
import { ReadConfirm, useFailureText } from "./reading-state";
import { cutsForSets, SetPanel } from "./set-panel";
import { datasetOf, figureOr, titleOf } from "./shared";
import { TablePanel } from "./table-panel";
import { useCountedOffers } from "./use-counted-offers";
import { type MeasureTrial, type SavedModel, useModelDraft } from "./use-model-draft";
import { useModelFigures, useReadings } from "./use-model-figures";
import { useVerification } from "./use-verification";

/** What is open beside the map. */
type Tool =
  | { readonly kind: "measure"; readonly name: string | null; readonly initial: MeasureForm }
  | { readonly kind: "set"; readonly name: string | null }
  | { readonly kind: "table" | "join"; readonly name: string }
  | { readonly kind: "calendar" | "history" | "bring" };

export type ModelEnvironment = WidgetFormatEnvironment & {
  readonly timeZone: string;
  readonly currency: string;
};

const placed = (place: ModelPlace | null): MapChoice | null => {
  if (place?.kind === "measure") return { kind: "measure", name: place.name };
  if (place?.kind !== "table") return null;
  return place.column === null
    ? { kind: "table", name: place.table }
    : { kind: "column", table: place.table, column: place.column };
};

export function ModelEditor({
  slug,
  initial,
  datasets,
  modelDatasets,
  pages,
  place,
  environment,
  fallbackLocale,
  canEdit,
  canVerify,
  now,
}: {
  slug: string;
  /** For whoever does not change it, with what is published as if it were their draft. */
  initial: SavedModel;
  /** What a page can use of each table, and what a model can: with its whole columns. */
  datasets: readonly EditorDataset[];
  modelDatasets: readonly ModelDataset[];
  pages: readonly ModelPage[];
  /** What the address asked to see. */
  place: ModelPlace | null;
  environment: ModelEnvironment;
  fallbackLocale: string;
  canEdit: boolean;
  canVerify: boolean;
  /** When the screen was put together: what was read is told from here. */
  now: string;
}) {
  const t = useTranslations("models.map");
  const words = useTranslations("models.editor");
  const sets = useTranslations("models.sets");
  const asks = useTranslations("dataRequests");
  const calendar = useTranslations("models.calendar");
  const failureText = useFailureText();
  const format = useWidgetFormat(environment, fallbackLocale);
  const client = useMemo(() => createModelClient(slug), [slug]);
  const datasetClient = useMemo(() => createDatasetClient(slug), [slug]);
  const draft = useModelDraft(client, initial, words("leave"));
  const { model, seen, edit, info, tryOut } = draft;
  const desk = useReadings(client, info.id, canEdit ? null : initial.draft.document);
  const figures = useModelFigures(desk, seen, format.environment);
  const verification = useVerification(client, info.id, seen, info.published?.versionId ?? null);

  const byId = useMemo(() => new Map(datasets.map((one) => [one.id, one])), [datasets]);
  const order = useMemo(
    () => new Intl.Collator(fallbackLocale, { numeric: true }),
    [fallbackLocale],
  );
  const counted = useCountedOffers(slug, info.id, seen, canEdit);
  const map = useMemo(
    () => modelMap(seen, byId, pages, order, { offers: counted }),
    [seen, byId, pages, order, counted],
  );
  const editorModel = useMemo((): EditorModel => {
    const columns = new Map(
      Object.values(seen.tables).map(({ datasetId }) => [
        datasetId,
        byId.get(datasetId.toLowerCase())?.columns ?? [],
      ]),
    );
    const titleIn = ({ name, label, datasetId }: EditorModelTable) =>
      label ?? byId.get(datasetId)?.name ?? name;
    return {
      id: info.id,
      name: info.name,
      fields: modelFields(seen, columns, order),
      currencies: [],
      // In the same order as on the map.
      tables: modelTables(seen).sort((a, b) => order.compare(titleIn(a), titleIn(b))),
      joins: modelJoins(seen),
      sets: modelSets(seen),
    };
  }, [seen, byId, order, info.id, info.name]);

  const [picked, setPicked] = useState<MapChoice | null>(() => placed(place));
  const [cut, setCut] = useState<AskedCut | null>(null);
  const [listed, setListed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** Two columns being tried before joining their tables. */
  const [joining, setJoining] = useState<DataModelRelation | null>(null);
  const [vouching, setVouching] = useState(false);
  const [tool, setTool] = useState<Tool | null>(() => {
    if (!canEdit) return null;
    if (Object.keys(model.tables).length === 0) return { kind: "bring" };
    if (place?.kind === "calendar" || place?.kind === "history") return { kind: place.kind };
    return place?.kind === "new-measure"
      ? {
          kind: "measure",
          name: null,
          initial: startedMeasureForm(model, environment.currency, place.measure),
        }
      : null;
  });
  // There is always something chosen while there is something measured: what most pages ask for.
  const askedBy = (name: string) => map.pages.filter((one) => one.measures.includes(name)).length;
  const [first] = [...map.measures].sort((a, b) => askedBy(b.name) - askedBy(a.name));
  const choice: MapChoice | null =
    picked !== null && stillThere(map, picked)
      ? picked
      : // For whoever only looks, the line starts by saying what can be done here.
        first === undefined || !canEdit
        ? null
        : { kind: "measure", name: first.name };

  useUndoKeys(draft.undo, draft.redo);

  const editMeasure = (name: string) => {
    const measure = model.measures[name];
    if (measure === undefined) return;
    const form = measureForm(model, name, measure, environment.currency);
    setListed(false);
    setTool({ kind: "measure", name, initial: form });
  };
  const addMeasure = () => {
    setListed(false);
    setTool({
      kind: "measure",
      name: null,
      initial: emptyMeasureForm(model, environment.currency),
    });
  };
  const openSet = (name: string | null) => {
    setListed(false);
    setTool({ kind: "set", name });
  };
  const choose = (next: MapChoice) => {
    setPicked(next);
    setNote(null);
    if (tool?.kind === "set" && tool.name !== null) {
      if (next.kind === "set") openSet(next.name);
      else setTool(null);
    }
    // What is open beside goes with what is chosen; what is being written stays.
    if (tool?.kind === "table")
      setTool(next.kind === "table" ? { ...tool, name: next.name } : null);
    if (tool?.kind === "measure" && tool.name !== null && !draft.trying) {
      if (next.kind === "measure") editMeasure(next.name);
      else setTool(null);
    }
  };
  /** A new one is seen as soon as it can be calculated. */
  const tryNew = useCallback(
    (trial: MeasureTrial | null) => {
      tryOut(trial);
      if (trial !== null) setPicked({ kind: "measure", name: trial.name });
    },
    [tryOut],
  );
  /** What is seen is what is saved: a measure half written goes with it. */
  const closeWritten = () => {
    if (tool?.kind === "measure" && draft.trying) setTool(null);
  };
  const start: ModelStart = {
    timezone: environment.timeZone,
    weekStart: environment.weekStart,
    dateLabel: calendar("defaultLabel"),
  };
  const bring = (dataset: EditorDataset) => {
    const { model: next, table } = withTable(model, dataset, new Set(), start);
    edit(next);
    // Without measures, what comes next is choosing the first one.
    setPicked(Object.keys(next.measures).length === 0 ? null : { kind: "table", name: table });
  };
  const join = (relation: DataModelRelation) => {
    const joined = withRelation(model, relation);
    edit(joined.model);
    setPicked({ kind: "join", key: joined.key });
  };
  const verify = async (name: string, verified: boolean) => {
    // What was said before does not cover what this says.
    draft.dismiss();
    if (verified && seen.measures[name]?.description === undefined) {
      setNote(t("verifyDescription"));
      editMeasure(name);
      return;
    }
    setVouching(true);
    const failure = await verification.put(name, verified);
    setVouching(false);
    setNote(failure === null ? null : failureText(failure));
  };

  const offers = useMemo(
    () =>
      Object.keys(seen.measures).length > 0 || !canEdit
        ? null
        : offersOf(seen, map, (agg, name) => t(`summaries.${agg}`, { name })),
    [seen, map, t, canEdit],
  );
  const problems = figures.problems ?? draft.problems;
  const broken = useMemo(() => brokenOf(seen, problems), [seen, problems]);
  const verified = new Set(
    map.measures.flatMap(({ name }) => (verification.of(name)?.state === "verified" ? [name] : [])),
  );
  const tables = [...map.lookups, ...map.facts];
  const tableOf = (name: string): MapTable | undefined => tables.find((one) => one.name === name);
  const columnsOf = (table: string) => {
    const own = tableOf(table);
    return [...(own?.used ?? []), ...(own?.unused ?? [])];
  };
  const columnOf = (table: string, column: string) =>
    columnsOf(table).find((one) => one.name === column);
  const relationOf = (key: string) =>
    seen.relations[key] ?? map.joins.find((one) => one.key === key)?.offered ?? null;
  const fieldOf = (name: string): EditorModelField | undefined =>
    editorModel.fields.find((one) => one.role === "measure" && one.name === name);
  /** How a measure is calculated, as it would be said. */
  const formulaOf = (name: string): { text: string; written: boolean } => {
    const how = fieldOf(name)?.calculation;
    if (how === undefined) return { text: "", written: false };
    if (how.kind === "formula") return { text: printFormula(how.formula), written: true };
    const table = tableOf(how.table)?.title ?? how.table;
    if (how.column === null) {
      return { text: t("summaries.count_rows", { name: table }), written: false };
    }
    const label = columnOf(how.table, how.column)?.label ?? how.column;
    const summary = t(`summaries.${how.agg}`, { name: label });
    return { text: t("summaryIn", { summary, table }), written: false };
  };
  const figureOf = (name: string) => figureOr(figures.measures.get(name), figures.reading);
  const measureTitle = (name: string) => titleOf(name, seen.measures[name]);

  // ── What is said of what is chosen, and how it is tried ─────────────────────────────

  const tools = { desk, model: seen, format };
  const strip = () => {
    if (choice === null) {
      const hint = canEdit ? (tables.length === 0 ? null : t("touch")) : asks("canUse.model");
      return <ModelStrip name={info.name} hint={hint} />;
    }
    switch (choice.kind) {
      case "measure":
        return (
          <MeasureStrip
            title={measureTitle(choice.name)}
            formula={formulaOf(choice.name)}
            figure={figureOf(choice.name)}
            verification={verification.of(choice.name)}
            busy={vouching}
            onVerify={canVerify ? (next) => void verify(choice.name, next) : null}
            onEdit={
              !canEdit ||
              model.measures[choice.name] === undefined ||
              (tool?.kind === "measure" && tool.name === choice.name)
                ? null
                : () => editMeasure(choice.name)
            }
          />
        );
      case "set": {
        const set = seen.sets?.[choice.name];
        if (set === undefined) return null;
        const editing = tool?.kind === "set" && tool.name === choice.name;
        return (
          <SetStrip
            title={titleOf(choice.name, set)}
            hint={sets("reads", {
              dimension: titleOf(set.dimension, seen.dimensions[set.dimension]),
              measure: measureTitle(set.has),
            })}
            onEdit={canEdit && !editing ? () => openSet(choice.name) : null}
          />
        );
      }
      case "table": {
        const table = tableOf(choice.name);
        return table === undefined ? null : (
          <TableStrip
            slug={slug}
            table={table}
            model={seen}
            onSettings={canEdit ? () => setTool({ kind: "table", name: choice.name }) : null}
            onJoin={
              canEdit &&
              model.tables[choice.name] !== undefined &&
              tables.length - 1 > joinedTables(model, choice.name).size
                ? () => setTool({ kind: "join", name: choice.name })
                : null
            }
          />
        );
      }
      case "column": {
        const { table, column } = choice;
        const own = columnOf(table, column);
        if (own === undefined) return null;
        const at = { name: table, title: tableOf(table)?.title ?? table };
        if (!canEdit) return <SeenColumnStrip table={at} column={own} model={seen} />;
        return (
          <ColumnStrip
            table={at}
            column={own}
            model={model}
            joinable={joinableWith(model, map, { table, column: own })}
            beside={columnsOf(table)}
            onEdit={edit}
            onMeasure={(agg) => {
              const label = t(`summaries.${agg}`, { name: own.label });
              const added = withSummary(model, { table, column: own, agg, label });
              edit(added.model);
              setPicked({ kind: "measure", name: added.name });
            }}
            onJoin={(other, by) =>
              join(joinOf(map, { table, column }, { table: other, column: by }))
            }
          />
        );
      }
      case "join": {
        const shown = map.joins.find((one) => one.key === choice.key);
        const relation = relationOf(choice.key);
        if (shown === undefined || relation === null) return null;
        return (
          <JoinStrip
            map={map}
            join={shown}
            relation={relation}
            onChange={
              canEdit
                ? {
                    cardinality: (cardinality) =>
                      edit({
                        ...model,
                        relations: {
                          ...model.relations,
                          [choice.key]: { ...relation, cardinality },
                        },
                      }),
                    join: () => join(relation),
                    separate: () => edit(removeRelation(model, choice.key)),
                  }
                : null
            }
          />
        );
      }
      case "page": {
        const page = map.pages[choice.at];
        return page === undefined ? null : <PageStrip slug={slug} page={page} model={seen} />;
      }
    }
  };
  /** What is asked to change is what is chosen: a measure of the model, a table, or its column. */
  const wanted = (): Wanted => {
    const whole = {
      kind: "change",
      about: { kind: "model", id: info.id },
      name: info.name,
    } as const;
    if (choice?.kind === "measure") {
      const { name } = choice;
      return { ...whole, about: { ...whole.about, part: name }, part: measureTitle(name) };
    }
    if (choice?.kind !== "table" && choice?.kind !== "column") return whole;
    const table = tableOf(choice.kind === "table" ? choice.name : choice.table);
    if (!table?.dataset) return whole;
    const about = { kind: "dataset", id: table.dataset.id } as const;
    if (choice.kind === "table") return { kind: "change", about, name: table.title };
    const { column } = choice;
    const part = columnOf(table.name, column)?.label ?? column;
    return { kind: "change", about: { ...about, part: column }, name: table.title, part };
  };
  const measureTest = (name: string) => (
    <MeasureTest
      tools={tools}
      measure={name}
      title={measureTitle(name)}
      cuts={editorModel.fields.filter(
        (one) =>
          one.role === "dimension" &&
          one.hidden !== true &&
          Object.hasOwn(fieldOf(name)?.cuts ?? {}, one.name),
      )}
      figure={figureOf(name)}
      cut={cut}
      onCut={setCut}
    />
  );
  const test = () => {
    if (joining !== null) {
      return (
        <JoinTest
          tools={tools}
          name={null}
          relation={joining}
          from={tableOf(joining.from)}
          to={tableOf(joining.to)}
        />
      );
    }
    if (choice === null) {
      return offers === null || offers.offers.length === 0 ? null : (
        <OfferTest
          desk={desk}
          model={offers.model}
          offers={offers.offers}
          format={format}
          onTake={({ table, column, agg, label }) => {
            const added = withSummary(model, { table, column, agg, label });
            edit(added.model);
            setPicked({ kind: "measure", name: added.name });
          }}
        />
      );
    }
    switch (choice.kind) {
      case "measure":
        return measureTest(choice.name);
      case "set": {
        // Who is in it comes from this measure: it is what can be looked at without a period.
        const has = seen.sets?.[choice.name]?.has;
        return has === undefined || seen.measures[has] === undefined ? null : measureTest(has);
      }
      case "table": {
        const dataset = datasetOf(modelDatasets, seen, choice.name);
        const title = tableOf(choice.name)?.title ?? choice.name;
        return dataset === undefined ? (
          <p className="py-4 text-muted-foreground">{t("gone")}</p>
        ) : (
          <TableTest
            key={choice.name}
            client={datasetClient}
            title={title}
            datasetId={dataset.id}
            params={seen.tables[choice.name]?.params}
            columns={dataset.columns}
            environment={{
              locale: format.environment.locale,
              timeZone: environment.timeZone,
              currency: environment.currency,
            }}
            onColumn={(column) => choose({ kind: "column", table: choice.name, column })}
          />
        );
      }
      case "column": {
        const own = columnOf(choice.table, choice.column);
        return own === undefined || own.hidden || own.missing ? null : (
          <ColumnTest tools={tools} table={choice.table} column={own} />
        );
      }
      case "join": {
        const relation = relationOf(choice.key);
        return relation === null ? null : (
          <JoinTest
            tools={tools}
            name={seen.relations[choice.key] === undefined ? null : choice.key}
            relation={relation}
            from={tableOf(relation.from)}
            to={tableOf(relation.to)}
          />
        );
      }
      case "page": {
        const asked = map.pages[choice.at]?.measures.find(
          (name) => seen.measures[name] !== undefined,
        );
        return asked === undefined ? null : measureTest(asked);
      }
    }
  };
  const tested = test();

  const panel = () => {
    switch (tool?.kind) {
      case undefined:
        return null;
      case "measure":
        return (
          <SidePanel
            title={tool.name === null ? t("newMeasure") : t("editMeasure")}
            onClose={() => setTool(null)}
          >
            <MeasurePanel
              key={tool.name ?? ""}
              name={tool.name}
              initial={tool.initial}
              model={model}
              datasets={modelDatasets}
              currency={environment.currency}
              onTry={tool.name === null ? tryNew : tryOut}
              onClose={() => setTool(null)}
              onSave={(name, measure) => {
                edit(withMeasure(model, name, measure));
                setPicked({ kind: "measure", name });
                setNote(null);
                setTool(null);
              }}
              onRemove={(name) => {
                edit(removeMeasure(model, name));
                setTool(null);
              }}
            />
          </SidePanel>
        );
      case "set":
        return (
          <SidePanel
            title={tool.name === null ? t("newSet") : t("editSet")}
            onClose={() => setTool(null)}
          >
            <SetPanel
              key={tool.name ?? ""}
              name={tool.name}
              model={model}
              datasets={modelDatasets}
              onClose={() => setTool(null)}
              onSave={(name, set) => {
                edit(withSet(model, name, set));
                setPicked({ kind: "set", name });
                setTool(null);
              }}
              onRemove={(name) => {
                edit(removeSet(model, name));
                setTool(null);
              }}
            />
          </SidePanel>
        );
      case "table": {
        const table = model.tables[tool.name];
        return table === undefined ? null : (
          <SidePanel title={tableOf(tool.name)?.title ?? tool.name} onClose={() => setTool(null)}>
            <TablePanel
              key={tool.name}
              name={tool.name}
              table={table}
              model={model}
              datasets={modelDatasets}
              onChange={edit}
              onRemove={() => {
                edit(withoutTable(model, tool.name));
                setTool(null);
              }}
            />
          </SidePanel>
        );
      }
      case "join":
        return (
          <SidePanel title={t("joinTables")} onClose={() => setTool(null)}>
            <JoinPanel
              key={tool.name}
              model={model}
              map={map}
              table={tool.name}
              onTry={setJoining}
              onJoin={(relation) => {
                join(relation);
                setTool(null);
              }}
              onClose={() => setTool(null)}
            />
          </SidePanel>
        );
      case "calendar":
        return (
          <SidePanel title={t("calendar")} onClose={() => setTool(null)}>
            <CalendarPanel model={model} start={start} onChange={edit} />
          </SidePanel>
        );
      case "history":
        return (
          <SidePanel title={t("history")} onClose={() => setTool(null)}>
            <ModelVersions
              versions={draft.versions}
              hasChanges={draft.unpublished}
              busy={draft.busy !== null}
              onPublish={(version) => void draft.publishVersion(version)}
              onRestore={(version, force) => void draft.restore(version, force)}
            />
          </SidePanel>
        );
      case "bring":
        return (
          <SidePanel title={t("bring")} onClose={() => setTool(null)}>
            <BringPanel
              slug={slug}
              modelId={info.id}
              datasets={datasets}
              inModel={
                new Set(Object.values(model.tables).map((one) => one.datasetId.toLowerCase()))
              }
              onBring={bring}
            />
          </SidePanel>
        );
    }
  };
  const toggle = (kind: "calendar" | "history") => {
    setListed(false);
    setTool(tool?.kind === kind ? null : { kind });
  };
  const about = (): string => {
    if (choice === null) return info.name;
    if (choice.kind === "measure") return measureTitle(choice.name);
    if (choice.kind === "set") return titleOf(choice.name, seen.sets?.[choice.name]);
    if (choice.kind === "table") return tableOf(choice.name)?.title ?? choice.name;
    if (choice.kind === "column") {
      return columnOf(choice.table, choice.column)?.label ?? choice.column;
    }
    if (choice.kind === "page") return map.pages[choice.at]?.name || t("unseenPage");
    const shown = map.joins.find((one) => one.key === choice.key);
    return shown === undefined ? "" : t("joined", joinTitles(map, shown));
  };
  const { message } = draft;
  const messageText = (said: NonNullable<typeof message>) =>
    said.tone === "danger"
      ? failureText(said)
      : said.key === "draftSaved"
        ? words(said.key)
        : words(said.key, { number: said.number });
  // The state in the bar already says it: it is only heard.
  const done =
    message?.tone === "success" && (message.key === "draftSaved" || message.key === "publishedNow")
      ? messageText(message)
      : null;
  const empty = tables.length === 0;

  return (
    <>
      <PublishImpactDialog slug={slug} pending={draft.impact} onClose={draft.closeImpact} />
      <Workbench
        flush
        bar={
          <WorkbenchBar
            back={workspaceHref(slug, "/data")}
            backLabel={words("back")}
            title={<h1 className="min-w-0 truncate text-body-large font-strong">{info.name}</h1>}
            state={
              <>
                <span className="max-sm:sr-only">
                  {t("size", { tables: tables.length, measures: map.measures.length })}
                </span>
                {canEdit ? (
                  <>
                    <span aria-hidden className="max-sm:hidden">
                      ·
                    </span>
                    {draft.dirty ? (
                      <UnsavedMark>
                        <span className="max-sm:sr-only">{words("unsaved")}</span>
                      </UnsavedMark>
                    ) : (
                      <span className="max-sm:sr-only">
                        {info.published === null
                          ? words("unpublished")
                          : draft.unpublished
                            ? words("ahead")
                            : words("published", { number: info.published.number })}
                      </span>
                    )}
                  </>
                ) : null}
              </>
            }
            said={done}
            tools={
              canEdit ? (
                <span className="flex">
                  <UndoTools onUndo={draft.undo} onRedo={draft.redo} />
                  {(
                    [
                      ["calendar", CalendarDays],
                      ["history", History],
                    ] as const
                  ).map(([kind, Icon]) => (
                    <button
                      key={kind}
                      type="button"
                      aria-label={t(kind)}
                      title={t(kind)}
                      aria-pressed={tool?.kind === kind}
                      className={iconButtonClass("ghost")}
                      onClick={() => toggle(kind)}
                    >
                      <Icon aria-hidden className="size-4" />
                    </button>
                  ))}
                </span>
              ) : null
            }
            views={null}
          >
            {canEdit ? (
              <>
                <button
                  type="button"
                  className={buttonSecondary}
                  disabled={draft.busy !== null || !draft.dirty}
                  onClick={() => {
                    closeWritten();
                    void draft.save();
                  }}
                >
                  {words(draft.busy === "save" ? "saving" : "saveDraft")}
                </button>
                <button
                  type="button"
                  className={buttonPrimary}
                  disabled={
                    draft.busy !== null ||
                    // Its columns are enough for a page (ADR 0368): it needs no measure to be of use.
                    tables.length === 0 ||
                    (info.published !== null && !draft.unpublished)
                  }
                  onClick={() => {
                    closeWritten();
                    void draft.publish();
                  }}
                >
                  {words(draft.busy === "publish" ? "publishing" : "publish")}
                </button>
              </>
            ) : null}
          </WorkbenchBar>
        }
        list={
          <ModelData
            editorModel={editorModel}
            model={seen}
            datasets={byId}
            figures={figures}
            choice={choice}
            onChoose={choose}
            onAddMeasure={canEdit ? addMeasure : null}
            onAddSet={
              canEdit && cutsForSets(model).length > 0 && Object.keys(model.measures).length > 0
                ? () => openSet(null)
                : null
            }
            bring={
              canEdit ? (
                <button
                  type="button"
                  className={`w-full ${buttonSecondary}`}
                  onClick={() => {
                    setListed(false);
                    setTool({ kind: "bring" });
                  }}
                >
                  <Plus aria-hidden className="size-4" />
                  {t("bring")}
                </button>
              ) : (
                <AskData
                  slug={slug}
                  wanted={{ kind: "data" }}
                  trigger={
                    <button type="button" className={`w-full ${buttonSecondary}`}>
                      <Lock aria-hidden className="size-4" />
                      {asks("ask.data")}
                    </button>
                  }
                />
              )
            }
            onClose={() => setListed(false)}
          />
        }
        listed={listed}
        onList={() => {
          setTool(null);
          setListed(true);
        }}
        listName={t("list")}
        covered={tool !== null}
        strip={
          <Strip label={about()}>
            {strip()}
            {canEdit || choice?.kind === "page" ? null : (
              <AskData
                slug={slug}
                wanted={wanted()}
                trigger={
                  <button type="button" className={`shrink-0 ${buttonSecondary}`}>
                    {asks("ask.change")}
                  </button>
                }
              />
            )}
          </Strip>
        }
        side={panel()}
      >
        <div className="flex min-h-0 flex-col lg:h-full">
          <InFoot>
            {note === null || message !== null ? null : (
              <FootNotice
                toneLabel={words("note")}
                title={note}
                dismissLabel={words("dismiss")}
                onDismiss={() => setNote(null)}
              />
            )}
            {message === null || done !== null ? null : (
              <FootNotice
                tone={message.tone}
                toneLabel={words(message.tone === "success" ? "ok" : "error")}
                title={messageText(message)}
                dismissLabel={words("dismiss")}
                onDismiss={draft.dismiss}
                action={
                  message.tone === "danger" && message.reason === "stale_draft" ? (
                    <button
                      type="button"
                      className={buttonSecondary}
                      onClick={() => window.location.reload()}
                    >
                      {words("reload")}
                    </button>
                  ) : undefined
                }
              />
            )}
            <ModelProblems
              model={seen}
              problems={problems}
              tableName={(name) => tableOf(name)?.title ?? name}
              onChoose={choose}
            />
            <ReadConfirm desk={desk} waiting={figures.waiting} />
          </InFoot>
          {tested === null ? null : (
            <section
              aria-label={t("test")}
              className="order-last min-w-0 border-t bg-background px-4 pt-3 pb-3 max-lg:order-none max-lg:border-t-0 max-lg:border-b lg:h-74 lg:shrink-0 lg:overflow-y-auto lg:px-6"
            >
              {tested}
            </section>
          )}
          <div className="min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-auto">
            {empty ? (
              <div className="flex flex-col items-start gap-3 p-6">
                <h2 className="text-title font-strong">{t(canEdit ? "start" : "noTables")}</h2>
                {canEdit ? <p className="text-muted-foreground">{t("startBody")}</p> : null}
                {tool?.kind === "bring" || !canEdit ? null : (
                  <button
                    type="button"
                    className={buttonPrimary}
                    onClick={() => setTool({ kind: "bring" })}
                  >
                    <Plus aria-hidden className="size-4" />
                    {t("bring")}
                  </button>
                )}
              </div>
            ) : (
              <ModelMapView
                map={map}
                choice={choice}
                broken={broken}
                figures={figures}
                verified={verified}
                now={new Date(now)}
                onChoose={choose}
                onAddMeasure={canEdit ? addMeasure : null}
                onOffers={choice === null || offers === null ? null : () => setPicked(null)}
              />
            )}
          </div>
        </div>
      </Workbench>
    </>
  );
}
