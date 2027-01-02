"use client";

/**
 * The gallery of installed widgets (F2 task 21, ADR 0236): a type is chosen, with which data and in
 * which slots, and it is left written in the document. No type is named: everything comes from its
 * definition.
 */
import { type WrittenNumbers, writtenNumbers } from "@mixto/core/format";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { buttonPrimary, buttonSecondary, inputClass } from "@/components/forms/classes";
import { engineLocale } from "@/lib/engine-locale";
import {
  type Aggregation,
  type AskedValue,
  aggregationsFor,
  askedColumnTypes,
  type CompareChoice,
  columnsFor,
  type FieldPick,
  GALLERY_COMPARISONS,
  initialPicks,
  listSeparator,
  missingSlots,
  nextPick,
  offersChoices,
  parameterInput,
  pendingParameters,
  periodParameters,
  pickOf,
  trendColumns,
  type WidgetChoice,
} from "@/lib/page-editor/insert-widget";
import type {
  EditorAsked,
  EditorDataset,
  EditorModel,
  EditorParameter,
  EditorSlot,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import {
  hasMeasure,
  initialModelChoice,
  type ModelChoice,
  missingModelSlots,
  offersCurrency,
} from "@/lib/page-editor/model-widget";
import {
  PROPOSED_COMPARISON,
  type ProposedSource,
  proposedChoice,
} from "@/lib/page-editor/proposed-choice";
import { categoryLook } from "./category-look";
import { ChangeLink, NoData, NothingPublished } from "./data-links";
import { type DrawnOption, GalleryCompare } from "./gallery-compare";
import { ModelFields } from "./model-fields";

export function WidgetGallery({
  widgets,
  datasets,
  models,
  variables,
  supplied,
  formatLocale,
  disabled,
  busy,
  preview,
  onAdd,
}: {
  widgets: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  /** The document variables: they say which parameters already have a value. */
  variables: unknown;
  /** The parameters of a dataset that a filter of the page already fills. */
  supplied: (dataset: EditorDataset) => readonly string[];
  /** The regional format of the workspace: written numbers are read with it (ADR 0229). */
  formatLocale: { data: string; space: string };
  /** The text is not JSON: there is no document to add to. */
  disabled: boolean;
  /** It is being saved or published: adding saves, so it waits. */
  busy: boolean;
  /** How what is chosen looks with its data, before it is added; `label` names it among others. */
  preview: (type: EditorWidgetType, choice: WidgetChoice, label?: string) => ReactNode;
  onAdd: (type: EditorWidgetType, choice: WidgetChoice) => void;
}) {
  const t = useTranslations("pages.gallery");
  const locale = useLocale();
  const local = (text: LocalizedName) => (locale.startsWith("es") ? text.es : text.en);
  const numbers = useMemo(
    () => writtenNumbers(engineLocale(formatLocale.data, formatLocale.space)),
    [formatLocale.data, formatLocale.space],
  );
  const [chosen, setChosen] = useState<EditorWidgetType | null>(null);
  /** The last added widget: its notice is shown next to its button, where the person is. */
  const [added, setAdded] = useState<{ type: string; name: string } | null>(null);
  // On going back to the list, focus goes back to the widget one left from.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (chosen !== null || returnTo === null) return;
    buttons.current.get(returnTo)?.focus();
    setReturnTo(null);
  }, [chosen, returnTo]);
  // Seeing several drawn (ADR 0375): with which data. It stays while one of them is being set up.
  const [seeing, setSeeing] = useState<Seeing | null>(null);
  const [seenFrom, setSeenFrom] = useState<string | null>(null);
  const noFocus = useCallback(() => setSeenFrom(null), []);
  const seeButton = useRef<HTMLButtonElement | null>(null);
  const [leftSeeing, setLeftSeeing] = useState(false);
  useEffect(() => {
    if (!leftSeeing || seeing !== null) return;
    seeButton.current?.focus();
    setLeftSeeing(false);
  }, [leftSeeing, seeing]);
  const back = () => {
    if (seeing === null) setReturnTo(chosen?.type ?? null);
    else setSeenFrom(chosen?.type ?? null);
    setChosen(null);
  };

  if (disabled) {
    return <p className="p-4 text-body text-muted-foreground">{t("needsJson")}</p>;
  }
  if (chosen) {
    return (
      <WidgetForm
        key={chosen.type}
        type={chosen}
        datasets={datasets}
        models={models}
        variables={variables}
        supplied={supplied}
        numbers={numbers}
        local={local}
        busy={busy}
        preview={preview}
        from={seeing}
        onBack={back}
        onAdd={(choice) => {
          onAdd(chosen, choice);
          const title = choice.title.trim();
          setAdded({ type: chosen.type, name: title === "" ? choice.typeName : title });
          setSeeing(null);
          setReturnTo(chosen.type);
          setChosen(null);
        }}
      />
    );
  }
  if (seeing !== null) {
    return (
      <SeeingForm
        widgets={widgets}
        datasets={datasets}
        models={models}
        variables={variables}
        supplied={supplied}
        numbers={numbers}
        local={local}
        seeing={seeing}
        onSeeing={setSeeing}
        preview={preview}
        onChoose={setChosen}
        focusOn={seenFrom}
        onFocused={noFocus}
        onBack={() => {
          setSeeing(null);
          setLeftSeeing(true);
        }}
      />
    );
  }
  const categories = [...new Set(widgets.map((w) => w.category))];
  // The category is declared by the widget type; there is a test that each one has its name.
  const categoryName = (category: string) => {
    const key = `categories.${category}` as Parameters<typeof t>[0];
    return t.has(key) ? t(key) : category;
  };
  return (
    <div>
      <p className="px-4 py-3 text-caption text-muted-foreground">{t("intro")}</p>
      {datasets.length === 0 && models.length === 0 ? null : (
        <div className="px-4 pb-3">
          <button
            ref={seeButton}
            type="button"
            className={buttonSecondary}
            onClick={() => {
              setAdded(null);
              setSeeing({ source: "", written: {} });
            }}
          >
            {t("see")}
          </button>
        </div>
      )}
      {categories.map((category) => {
        const { Icon, tint } = categoryLook(category);
        return (
          <section key={category}>
            <h3 className="border-t bg-muted px-4 py-1.5 text-caption font-strong text-muted-foreground">
              {categoryName(category)}
            </h3>
            <ul>
              {widgets
                .filter((w) => w.category === category)
                .map((w) => (
                  <li key={w.type} className="border-t">
                    <button
                      ref={(element) => {
                        if (element) buttons.current.set(w.type, element);
                        else buttons.current.delete(w.type);
                      }}
                      type="button"
                      className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-body hover:bg-accent hover:text-accent-foreground focus-visible:-outline-offset-2"
                      aria-label={t("add", { name: local(w.name) })}
                      onClick={() => {
                        setAdded(null);
                        setChosen(w);
                      }}
                    >
                      <span
                        className={`inline-flex size-7 shrink-0 items-center justify-center rounded-theme ${tint}`}
                      >
                        <Icon aria-hidden className="size-4" />
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-emphasis">{local(w.name)}</span>
                        <span className="line-clamp-2 text-caption text-muted-foreground">
                          {local(w.description)}
                        </span>
                      </span>
                    </button>
                    {added?.type === w.type ? (
                      // It is seen here, without scrolling up; the screen reader is told by the
                      // notice above.
                      <p aria-hidden className="px-4 pb-2.5 text-caption text-success">
                        {t("added", { name: added.name })}
                      </p>
                    ) : null}
                  </li>
                ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The data several are being seen with: its value in the list, and what was written for it. */
interface Seeing {
  readonly source: string;
  readonly written: Readonly<Record<string, string>>;
}

/** The dataset or model a value of the source list names. */
function sourceOf(
  value: string,
  datasets: readonly EditorDataset[],
  models: readonly EditorModel[],
): ProposedSource | null {
  const dataset = datasets.find((d) => `dataset:${d.id}` === value);
  if (dataset) return { dataset };
  const model = models.find((m) => `model:${m.id}` === value);
  return model ? { model } : null;
}

/** A model without metrics has nothing to be asked. */
const askable = (models: readonly EditorModel[]) =>
  models.filter((m) => m.fields.some((f) => f.role === "measure"));

function SourceOptions({
  datasets,
  models,
}: {
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
}) {
  const t = useTranslations("pages.gallery");
  const options = datasets.map((d) => (
    <option key={d.id} value={`dataset:${d.id}`}>
      {d.name}
    </option>
  ));
  if (models.length === 0) return options;
  return (
    <>
      <optgroup label={t("modelsGroup")}>
        {models.map((m) => (
          <option key={m.id} value={`model:${m.id}`}>
            {m.name}
          </option>
        ))}
      </optgroup>
      {datasets.length > 0 ? <optgroup label={t("datasetsGroup")}>{options}</optgroup> : null}
    </>
  );
}

function SeeingForm({
  widgets,
  datasets,
  models,
  variables,
  supplied,
  numbers,
  local,
  seeing,
  onSeeing,
  preview,
  onChoose,
  focusOn,
  onFocused,
  onBack,
}: {
  widgets: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  variables: unknown;
  supplied: (dataset: EditorDataset) => readonly string[];
  numbers: WrittenNumbers;
  local: (text: LocalizedName) => string;
  seeing: Seeing;
  onSeeing: (seeing: Seeing) => void;
  preview: (type: EditorWidgetType, choice: WidgetChoice, label?: string) => ReactNode;
  onChoose: (type: EditorWidgetType) => void;
  focusOn: string | null;
  onFocused: () => void;
  onBack: () => void;
}) {
  const t = useTranslations("pages.gallery");
  const select = useRef<HTMLSelectElement | null>(null);
  // Coming back from one of them, the focus belongs to its button.
  const returning = useRef(focusOn !== null);
  useEffect(() => {
    if (!returning.current) select.current?.focus();
  }, []);
  const usable = askable(models);
  const source = sourceOf(seeing.source, datasets, usable);
  const dataset = source !== null && "dataset" in source ? source.dataset : null;
  const pending = dataset === null ? [] : pendingParameters(variables, dataset, supplied(dataset));
  const values = Object.fromEntries(
    pending.map((p) => [p.name, parameterInput(p, seeing.written[p.name] ?? "", numbers)]),
  );
  const complete = pending.every((p) => values[p.name] !== undefined);
  const options: DrawnOption[] =
    source === null
      ? []
      : widgets.flatMap((type) => {
          const name = local(type.name);
          const choice = proposedChoice(type, source, name);
          return choice === null ? [] : [{ type, name, choice: { ...choice, values } }];
        });
  return (
    <div className="flex flex-col gap-4 p-4 text-body">
      <button type="button" className={`self-start ${buttonSecondary}`} onClick={onBack}>
        {t("back")}
      </button>
      <h3 className="text-subtitle font-strong">{t("see")}</h3>
      <label className="flex flex-col gap-1">
        <span className="font-strong">{t(usable.length > 0 ? "source" : "dataset")}</span>
        <select
          ref={select}
          className={inputClass}
          value={seeing.source}
          onChange={(event) => onSeeing({ source: event.target.value, written: {} })}
        >
          <option value="">{t(usable.length > 0 ? "chooseSource" : "chooseDataset")}</option>
          <SourceOptions datasets={datasets} models={usable} />
        </select>
      </label>
      {pending.map((parameter) => (
        <ParameterField
          key={parameter.name}
          parameter={parameter}
          value={seeing.written[parameter.name] ?? ""}
          unreadable={
            (seeing.written[parameter.name] ?? "").trim() !== "" &&
            values[parameter.name] === undefined
          }
          numbers={numbers}
          onChange={(value) =>
            onSeeing({ ...seeing, written: { ...seeing.written, [parameter.name]: value } })
          }
        />
      ))}
      {source === null || !complete ? null : (
        <>
          <p role="status" className="text-caption text-muted-foreground">
            {t(options.length === 0 ? "seeNone" : "seeRest")}
          </p>
          <GalleryCompare
            // With other data everything is drawn again, from the ones in view.
            key={seeing.source}
            options={options}
            preview={preview}
            onChoose={onChoose}
            focusOn={focusOn}
            onFocused={onFocused}
          />
        </>
      )}
    </div>
  );
}

function WidgetForm({
  type,
  datasets,
  models,
  variables,
  supplied,
  numbers,
  local,
  busy,
  preview,
  from,
  onBack,
  onAdd,
}: {
  type: EditorWidgetType;
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  variables: unknown;
  supplied: (dataset: EditorDataset) => readonly string[];
  numbers: WrittenNumbers;
  local: (text: LocalizedName) => string;
  busy: boolean;
  preview: (type: EditorWidgetType, choice: WidgetChoice) => ReactNode;
  /** Chosen among those drawn: it starts with the data it was seen with. */
  from: Seeing | null;
  onBack: () => void;
  onAdd: (choice: WidgetChoice) => void;
}) {
  const t = useTranslations("pages.gallery");
  const links = useTranslations("pages.dataLinks");
  const [title, setTitle] = useState("");
  const [start] = useState(() => (from === null ? null : sourceOf(from.source, datasets, models)));
  const startDataset = start !== null && "dataset" in start ? start.dataset : null;
  const [datasetId, setDatasetId] = useState(startDataset?.id ?? "");
  const [fields, setFields] = useState<Readonly<Record<string, readonly FieldPick[]>>>(() =>
    startDataset === null ? {} : initialPicks(type, startDataset),
  );
  const [askedOf, setAsked] = useState<ModelChoice | null>(() =>
    start !== null && "model" in start ? initialModelChoice(type, start.model) : null,
  );
  const [written, setWritten] = useState<Readonly<Record<string, string>>>(from?.written ?? {});
  // `null`: what is proposed for the chosen dataset; the person can change it or remove it.
  const [against, setAgainst] = useState<CompareChoice["against"] | "none">(PROPOSED_COMPARISON);
  const [period, setPeriod] = useState<string | null>(null);
  const [followed, setFollowed] = useState<string | null>(null);
  /** What was changed of the options of the whole widget; that of each field goes in the field. */
  const [options, setOptions] = useState<Readonly<Record<string, AskedValue>>>({});
  /** The dataset and column a control without data of its own is going to filter. */
  const [filtered, setFiltered] = useState({ datasetId: "", column: "" });
  /** The model whose sets a control offers; empty, it offers the values of a column. */
  const [setsOf, setSetsOf] = useState("");
  const titleField = useRef<HTMLInputElement | null>(null);
  useEffect(() => titleField.current?.focus(), []);
  const usable = type.data?.model === true ? askable(models) : [];
  // The models are read again on coming back from preparing data: the chosen one is that of now.
  const asked =
    askedOf === null
      ? null
      : { ...askedOf, model: usable.find((m) => m.id === askedOf.model.id) ?? askedOf.model };
  /** The models that are not offered because they measure nothing yet. */
  const unmeasured = type.data?.model === true ? models.filter((m) => !usable.includes(m)) : [];
  const dataset = datasets.find((d) => d.id === datasetId) ?? null;
  const periods = type.data?.compare && dataset !== null ? periodParameters(dataset) : [];
  const rangeParam = period ?? periods[0]?.name;
  const dates = type.data?.trend && dataset !== null ? trendColumns(dataset) : [];
  const trend = followed ?? dates[0]?.name ?? "";
  const askedTypes = askedColumnTypes(type);
  const filterable = datasets.filter((d) => d.columns.some((c) => askedTypes.includes(c.type)));
  const filterDataset = filterable.find((d) => d.id === filtered.datasetId);
  /** Over a model, a period needs no column: it is of its date (ADR 0435). */
  const dated = models.some((m) => m.fields.some((f) => f.levelRequired));
  /** The models whose sets this control can offer, instead of the values of a column. */
  const withSets = offersChoices(type) ? models.filter((m) => (m.sets ?? []).length > 0) : [];
  const offering = withSets.find((m) => m.id === setsOf);
  const choice: WidgetChoice = {
    sets: offering,
    filters:
      filterDataset && filtered.column !== ""
        ? { dataset: filterDataset, column: filtered.column }
        : undefined,
    title,
    dataset,
    fields,
    typeName: local(type.name),
    model: asked ?? undefined,
    compare: rangeParam === undefined || against === "none" ? undefined : { against, rangeParam },
    trend: trend === "" ? undefined : trend,
    asked: options,
  };
  // What the type asks to ask of each thing that is really going to be put: without measures there
  // is nothing to compare or to follow over time.
  const mainSlot = type.data?.slots[0]?.name ?? "";
  const mainPicks = fields[mainSlot] ?? [];
  const measured = Object.values(fields).some((list) => list.some((p) => p.agg !== null));
  const askedFields = (list: readonly EditorAsked[], upTo: number) => (
    <AskedFields
      asked={list}
      values={options}
      picks={mainPicks.slice(0, upTo)}
      columns={dataset?.columns ?? []}
      local={local}
      onValue={(path, value) => setOptions((all) => ({ ...all, [path]: value }))}
      onPickValue={(index, path, value) =>
        setFields((all) => ({
          ...all,
          [mainSlot]: (all[mainSlot] ?? []).map((pick, i) =>
            i === index ? { ...pick, options: { ...pick.options, [path]: value } } : pick,
          ),
        }))
      }
    />
  );
  const missing = asked === null ? missingSlots(type, choice) : missingModelSlots(type, asked);
  const needsData = type.data?.required === true && offering === undefined;
  // Only needed if the widget is going to read data.
  const usesData = Object.values(asked?.picks ?? fields).some((list) => list.length > 0);
  const pending =
    dataset === null || !usesData ? [] : pendingParameters(variables, dataset, supplied(dataset));
  const values = Object.fromEntries(
    pending.map((p) => [p.name, parameterInput(p, written[p.name] ?? "", numbers)]),
  );
  const needsMetric = asked !== null && (usesData || needsData) && !hasMeasure(asked);
  const lacking = asked !== null && !needsData && !usesData ? [] : missing;
  const ready =
    lacking.length === 0 &&
    !needsMetric &&
    (!needsData || dataset !== null || asked !== null) &&
    pending.every((p) => values[p.name] !== undefined);

  const source = asked ? `model:${asked.model.id}` : datasetId ? `dataset:${datasetId}` : "";
  const chooseSource = (value: string) => {
    const model = usable.find((m) => `model:${m.id}` === value);
    const next = datasets.find((d) => `dataset:${d.id}` === value);
    setAsked(model ? initialModelChoice(type, model) : null);
    setDatasetId(next?.id ?? "");
    setWritten({});
    setPeriod(null);
    setFollowed(null);
    setOptions({});
    // The fields belong to the dataset: with another, they are proposed again.
    setFields(next ? initialPicks(type, next) : {});
  };

  return (
    <form
      className="flex flex-col gap-4 p-4 text-body"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onAdd({ ...choice, values });
      }}
    >
      <button type="button" className={`self-start ${buttonSecondary}`} onClick={onBack}>
        {t("back")}
      </button>
      <h3 className="text-subtitle font-strong">{local(type.name)}</h3>
      <label className="flex flex-col gap-1">
        <span className="font-strong">{t("title")}</span>
        <input
          ref={titleField}
          className={inputClass}
          value={title}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      {withSets.length === 0 ? null : (
        <label className="flex flex-col gap-1">
          <span className="font-strong">{t("offers")}</span>
          <select
            className={inputClass}
            value={offering?.id ?? ""}
            onChange={(event) => {
              setSetsOf(event.target.value);
              // What it offers is one thing or the other.
              if (event.target.value !== "") chooseSource("");
            }}
          >
            <option value="">{t("offersColumn")}</option>
            {withSets.map((m) => (
              <option key={m.id} value={m.id}>
                {t("offersSets", { name: m.name })}
              </option>
            ))}
          </select>
          {offering === undefined ? null : (
            <span className="text-caption text-muted-foreground">
              {(offering.sets ?? []).map((one) => one.label).join(", ")}
            </span>
          )}
        </label>
      )}
      {type.data === null || offering !== undefined ? null : datasets.length === 0 &&
        usable.length === 0 ? (
        <NothingPublished />
      ) : (
        <>
          <label className="flex flex-col gap-1">
            <span className="font-strong">{t(usable.length > 0 ? "source" : "dataset")}</span>
            <select
              className={inputClass}
              value={source}
              onChange={(event) => chooseSource(event.target.value)}
            >
              <option value="">
                {needsData
                  ? t(usable.length > 0 ? "chooseSource" : "chooseDataset")
                  : t("noDataset")}
              </option>
              <SourceOptions datasets={datasets} models={usable} />
            </select>
          </label>
          {unmeasured.map((m) => (
            <NoData
              key={m.id}
              links={
                <ChangeLink
                  to={{ kind: "model", id: m.id, place: { kind: "new-measure" } }}
                  wanted={{ kind: "change", about: { kind: "model", id: m.id }, name: m.name }}
                >
                  {links("addMetrics")}
                </ChangeLink>
              }
            >
              {links("noMetrics", { name: m.name })}
            </NoData>
          ))}
          {asked !== null ? (
            <ModelFields type={type} choice={asked} local={local} onChange={setAsked} />
          ) : dataset === null ? null : (
            type.data.slots.map((slot) => (
              <SlotFields
                key={slot.name}
                slot={slot}
                label={local(slot.label)}
                dataset={dataset}
                picks={fields[slot.name] ?? []}
                onChange={(picks) => setFields((all) => ({ ...all, [slot.name]: picks }))}
              />
            ))
          )}
          {periods.length > 0 ? (
            <label className="flex flex-col gap-1">
              <span className="font-strong">{t("compare")}</span>
              <select
                className={inputClass}
                value={against}
                onChange={(event) => setAgainst(event.target.value as CompareChoice["against"])}
              >
                {GALLERY_COMPARISONS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`comparison.${kind}`)}
                  </option>
                ))}
                <option value="none">{t("comparison.none")}</option>
              </select>
            </label>
          ) : null}
          {periods.length > 1 && against !== "none" ? (
            <label className="flex flex-col gap-1">
              <span className="font-strong">{t("comparePeriod")}</span>
              <select
                className={inputClass}
                value={rangeParam}
                onChange={(event) => setPeriod(event.target.value)}
              >
                {periods.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.label ?? p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {periods.length > 0 && against !== "none" && measured
            ? askedFields(type.data.asked.compare, mainPicks.length)
            : null}
          {dates.length > 0 ? (
            <label className="flex flex-col gap-1">
              <span className="font-strong">{t("trend")}</span>
              <select
                className={inputClass}
                value={trend}
                onChange={(event) => setFollowed(event.target.value)}
              >
                {dates.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.label ?? c.name}
                  </option>
                ))}
                <option value="">{t("noTrend")}</option>
              </select>
            </label>
          ) : null}
          {dates.length > 0 && trend !== "" && measured
            ? askedFields(type.data.asked.trend, type.data.trend?.max ?? 0)
            : null}
          {asked !== null && offersCurrency(asked) ? (
            <label className="flex flex-col gap-1">
              <span className="font-strong">{t("currency")}</span>
              <select
                className={inputClass}
                value={asked.currency}
                onChange={(event) => setAsked({ ...asked, currency: event.target.value })}
              >
                <option value="">{t("ownCurrency")}</option>
                {asked.model.currencies.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </>
      )}
      {filterable.length === 0 ? null : (
        <>
          <label className="flex flex-col gap-1">
            <span className="font-strong">{t("filterDataset")}</span>
            <select
              className={inputClass}
              value={filtered.datasetId}
              onChange={(event) => setFiltered({ datasetId: event.target.value, column: "" })}
            >
              <option value="">{t(dated ? "commonDate" : "noDataset")}</option>
              {filterable.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          {filterDataset === undefined ? null : (
            <label className="flex flex-col gap-1">
              <span className="font-strong">{t("filterColumn")}</span>
              <select
                className={inputClass}
                value={filtered.column}
                onChange={(event) =>
                  setFiltered({ datasetId: filterDataset.id, column: event.target.value })
                }
              >
                <option value="">{t("chooseValue")}</option>
                {filterDataset.columns
                  .filter((c) => askedTypes.includes(c.type))
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.label ?? c.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </>
      )}
      {pending.map((parameter) => (
        <ParameterField
          key={parameter.name}
          parameter={parameter}
          value={written[parameter.name] ?? ""}
          unreadable={
            (written[parameter.name] ?? "").trim() !== "" && values[parameter.name] === undefined
          }
          numbers={numbers}
          onChange={(value) => setWritten((all) => ({ ...all, [parameter.name]: value }))}
        />
      ))}
      {(dataset !== null || asked !== null) && lacking.length > 0 ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t("missing", { slots: lacking.map((s) => local(s.label)).join(", ") })}
        </p>
      ) : needsMetric ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t("needsMetric")}
        </p>
      ) : null}
      {ready && usesData ? preview(type, { ...choice, values }) : null}
      <button type="submit" className={buttonPrimary} disabled={!ready || busy}>
        {t("confirm")}
      </button>
    </form>
  );
}

/** The starting value of a parameter the dataset requires: it stays in the page variable. */
export function ParameterField({
  parameter,
  value,
  unreadable,
  numbers,
  onChange,
}: {
  parameter: EditorParameter;
  value: string;
  /** There is something written that cannot be read as the parameter type. */
  unreadable: boolean;
  numbers: WrittenNumbers;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("pages.gallery");
  const id = useId();
  const numeric =
    parameter.type === "number" || (parameter.type === "list" && parameter.itemType === "number");
  const label = t("parameter", { name: parameter.label ?? parameter.name });
  const options =
    parameter.type === "boolean"
      ? [
          { value: "true", label: t("yes") },
          { value: "false", label: t("no") },
        ]
      : parameter.type === "choice"
        ? parameter.choices.map((c) => ({ value: c.value, label: c.label ?? c.value }))
        : null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-strong">
        {label}
      </label>
      {options === null ? (
        <input
          id={id}
          className={inputClass}
          value={value}
          inputMode={parameter.type === "number" ? "decimal" : "text"}
          aria-invalid={unreadable}
          aria-describedby={unreadable ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <select
          id={id}
          className={inputClass}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{t("chooseValue")}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {parameter.type === "list" ? (
        <span className="text-caption text-muted-foreground">
          {t(listSeparator(parameter, numbers) === ";" ? "listHintSemicolon" : "listHint")}
        </span>
      ) : null}
      {unreadable && numeric ? (
        <span id={`${id}-error`} className="text-caption text-danger">
          {t("numberExample", { example: numbers.example })}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The options the type asks to ask (`askOnAdd`): each control comes from its schema and from the
 * names the type gives them. Those of a list are asked once per chosen measure.
 */
function AskedFields({
  asked,
  values,
  picks,
  columns,
  local,
  onValue,
  onPickValue,
}: {
  asked: readonly EditorAsked[];
  values: Readonly<Record<string, AskedValue>>;
  picks: readonly FieldPick[];
  columns: EditorDataset["columns"];
  local: (text: LocalizedName) => string;
  onValue: (path: string, value: AskedValue) => void;
  onPickValue: (index: number, path: string, value: AskedValue) => void;
}) {
  const t = useTranslations("pages.gallery");
  const nameOf = (pick: FieldPick) => {
    const name = columns.find((c) => c.name === pick.column)?.label ?? pick.column;
    // The same column may go twice with another count: then which one is said.
    const repeated = picks.filter((p) => p.column === pick.column).length > 1;
    return repeated && pick.agg !== null ? `${name} (${t(`agg.${pick.agg}`)})` : name;
  };
  return asked.map((option) =>
    option.path.includes(".*.") ? (
      picks.map((pick, index) =>
        pick.agg === null ? null : (
          <AskedField
            // The place in the list is the identity of the field: the column may repeat.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={`${option.path}:${index}`}
            option={option}
            label={`${local(option.label)}: ${nameOf(pick)}`}
            value={pick.options?.[option.path] ?? option.fallback}
            local={local}
            onChange={(value) => onPickValue(index, option.path, value)}
          />
        ),
      )
    ) : (
      <AskedField
        key={option.path}
        option={option}
        label={local(option.label)}
        value={values[option.path] ?? option.fallback}
        local={local}
        onChange={(value) => onValue(option.path, value)}
      />
    ),
  );
}

function AskedField({
  option,
  label,
  value,
  local,
  onChange,
}: {
  option: EditorAsked;
  label: string;
  value: AskedValue;
  local: (text: LocalizedName) => string;
  onChange: (value: AskedValue) => void;
}) {
  if (option.kind === "boolean") {
    return (
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-5 shrink-0"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
    );
  }
  return (
    <label className="flex flex-col gap-1">
      <span className="font-strong">{label}</span>
      <select
        className={inputClass}
        value={String(value)}
        onChange={(event) => onChange(event.target.value)}
      >
        {option.values.map((each) => {
          const name = option.valueLabels[each];
          return (
            <option key={each} value={each}>
              {name ? local(name) : each}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function SlotFields({
  slot,
  label,
  dataset,
  picks,
  onChange,
}: {
  slot: EditorSlot;
  label: string;
  dataset: EditorDataset;
  picks: readonly FieldPick[];
  onChange: (picks: readonly FieldPick[]) => void;
}) {
  const t = useTranslations("pages.gallery");
  const columns = columnsFor(slot, dataset);
  const room = picks.length < slot.max;
  const next = room ? nextPick(slot, dataset, picks) : null;
  const columnLabel = (name: string) => columns.find((c) => c.name === name)?.label ?? name;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-strong">{slot.min > 0 ? t("slotRequired", { label }) : label}</legend>
      {picks.map((pick, index) => {
        const column = columns.find((c) => c.name === pick.column);
        const set = (value: FieldPick) => onChange(picks.map((p, i) => (i === index ? value : p)));
        return (
          // The place in the list is the identity of the field: the column may repeat.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <div key={index} className="flex flex-col gap-2 rounded-theme border p-2">
            <select
              className={inputClass}
              aria-label={`${label}: ${t("column")}`}
              value={pick.column}
              onChange={(event) => {
                const picked = columns.find((c) => c.name === event.target.value);
                if (!picked) return;
                const options = aggregationsFor(slot, picked.type);
                set({
                  column: picked.name,
                  agg: options.includes(pick.agg) ? pick.agg : (options[0] ?? null),
                });
              }}
            >
              {columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.label ?? c.name}
                </option>
              ))}
            </select>
            <select
              className={inputClass}
              aria-label={`${label}: ${t("how")}`}
              value={pick.agg ?? ""}
              onChange={(event) =>
                set({
                  ...pick,
                  agg: event.target.value === "" ? null : (event.target.value as Aggregation),
                })
              }
            >
              {(column ? aggregationsFor(slot, column.type) : []).map((agg) => (
                <option key={agg ?? ""} value={agg ?? ""}>
                  {agg === null ? t("group") : t(`agg.${agg}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="min-h-control self-start text-caption font-emphasis text-muted-foreground underline-offset-4 hover:text-foreground hover:underline md:min-h-6"
              onClick={() => onChange(picks.filter((_, i) => i !== index))}
            >
              {t("removeField", { column: columnLabel(pick.column) })}
            </button>
          </div>
        );
      })}
      {next ? (
        <button
          type="button"
          className={`self-start ${buttonSecondary}`}
          onClick={() => onChange([...picks, next])}
        >
          {t("addField")}
        </button>
      ) : room && columns.length > 0 ? (
        // The dataset does not say which column serves: the person chooses it.
        <select
          className={inputClass}
          aria-label={`${label}: ${t("addField")}`}
          value=""
          onChange={(event) => {
            const picked = columns.find((c) => c.name === event.target.value);
            if (picked) onChange([...picks, pickOf(slot, picked)]);
          }}
        >
          <option value="">{t("chooseColumn")}</option>
          {columns.map((c) => (
            <option key={c.name} value={c.name}>
              {c.label ?? c.name}
            </option>
          ))}
        </select>
      ) : null}
    </fieldset>
  );
}
