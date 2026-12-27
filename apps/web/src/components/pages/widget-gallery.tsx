"use client";

/**
 * La galería de widgets instalados (tarea 21 de F2, ADR 0236): se elige un tipo, con qué datos y en
 * qué ranuras, y queda escrito en el documento. Ningún tipo se nombra: todo sale de su definición.
 */
import { type WrittenNumbers, writtenNumbers } from "@mixto/core/format";
import {
  ChartColumn,
  ChartPie,
  ChartScatter,
  Gauge,
  LayoutDashboard,
  LayoutPanelTop,
  type LucideIcon,
  Shapes,
  SlidersHorizontal,
  Table2,
  Type,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { buttonPrimary, buttonSecondary, inputClass } from "@/components/forms/classes";
import { engineLocale } from "@/lib/engine-locale";
import {
  type Aggregation,
  type AskedValue,
  aggregationsFor,
  type CompareChoice,
  columnsFor,
  type FieldPick,
  GALLERY_COMPARISONS,
  initialPicks,
  listSeparator,
  missingSlots,
  nextPick,
  parameterInput,
  pendingParameters,
  periodParameters,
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
import { ModelFields } from "./model-fields";

/** El dibujo y el tinte con que se reconoce cada categoría; las clases van enteras para Tailwind. */
const CATEGORY_LOOKS: Readonly<Record<string, { Icon: LucideIcon; tint: string }>> = {
  indicators: { Icon: Gauge, tint: "bg-muted text-chart-1" },
  series: { Icon: ChartColumn, tint: "bg-muted text-chart-2" },
  composition: { Icon: ChartPie, tint: "bg-muted text-chart-3" },
  relation: { Icon: ChartScatter, tint: "bg-muted text-chart-4" },
  tables: { Icon: Table2, tint: "bg-muted text-chart-5" },
  controls: { Icon: SlidersHorizontal, tint: "bg-muted text-chart-6" },
  content: { Icon: Type, tint: "bg-muted text-muted-foreground" },
  structure: { Icon: LayoutPanelTop, tint: "bg-muted text-muted-foreground" },
  free: { Icon: Shapes, tint: "bg-muted text-muted-foreground" },
};
const OTHER_LOOK = { Icon: LayoutDashboard, tint: "bg-muted text-muted-foreground" };

export function WidgetGallery({
  widgets,
  datasets,
  models,
  variables,
  formatLocale,
  disabled,
  busy,
  onAdd,
}: {
  widgets: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  /** Las variables del documento: dicen qué parámetros ya tienen valor. */
  variables: unknown;
  /** El formato regional del espacio: con él se leen los números escritos (ADR 0229). */
  formatLocale: { data: string; space: string };
  /** El texto no es JSON: no hay documento al que agregar. */
  disabled: boolean;
  /** Se está guardando o publicando: agregar guarda, así que espera. */
  busy: boolean;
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
  /** El último widget agregado: su aviso se muestra junto a su botón, donde queda la persona. */
  const [added, setAdded] = useState<{ type: string; name: string } | null>(null);
  // Al volver a la lista, el foco vuelve al widget desde el que se salió.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (chosen !== null || returnTo === null) return;
    buttons.current.get(returnTo)?.focus();
    setReturnTo(null);
  }, [chosen, returnTo]);
  const back = () => {
    setReturnTo(chosen?.type ?? null);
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
        numbers={numbers}
        local={local}
        busy={busy}
        onBack={back}
        onAdd={(choice) => {
          onAdd(chosen, choice);
          const title = choice.title.trim();
          setAdded({ type: chosen.type, name: title === "" ? choice.typeName : title });
          back();
        }}
      />
    );
  }
  const categories = [...new Set(widgets.map((w) => w.category))];
  // La categoría la declara el tipo de widget; hay una prueba de que cada una tiene su nombre.
  const categoryName = (category: string) => {
    const key = `categories.${category}` as Parameters<typeof t>[0];
    return t.has(key) ? t(key) : category;
  };
  return (
    <div>
      <p className="px-4 py-3 text-caption text-muted-foreground">{t("intro")}</p>
      {categories.map((category) => {
        const { Icon, tint } = CATEGORY_LOOKS[category] ?? OTHER_LOOK;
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
                      // Se ve aquí, sin subir; al lector de pantalla se lo dice el aviso de arriba.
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

function WidgetForm({
  type,
  datasets,
  models,
  variables,
  numbers,
  local,
  busy,
  onBack,
  onAdd,
}: {
  type: EditorWidgetType;
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  variables: unknown;
  numbers: WrittenNumbers;
  local: (text: LocalizedName) => string;
  busy: boolean;
  onBack: () => void;
  onAdd: (choice: WidgetChoice) => void;
}) {
  const t = useTranslations("pages.gallery");
  const [title, setTitle] = useState("");
  const [datasetId, setDatasetId] = useState("");
  const [fields, setFields] = useState<Readonly<Record<string, readonly FieldPick[]>>>({});
  const [asked, setAsked] = useState<ModelChoice | null>(null);
  const [written, setWritten] = useState<Readonly<Record<string, string>>>({});
  // `null`: lo que se propone para el dataset elegido; la persona puede cambiarlo o quitarlo.
  const [against, setAgainst] = useState<CompareChoice["against"] | "none">("previous_period");
  const [period, setPeriod] = useState<string | null>(null);
  const [followed, setFollowed] = useState<string | null>(null);
  /** Lo cambiado de las opciones del widget entero; lo de cada campo va en el campo. */
  const [options, setOptions] = useState<Readonly<Record<string, AskedValue>>>({});
  const titleField = useRef<HTMLInputElement | null>(null);
  useEffect(() => titleField.current?.focus(), []);
  // Un modelo sin métricas no tiene nada que preguntarle.
  const usable =
    type.data?.model === true
      ? models.filter((m) => m.fields.some((f) => f.role === "measure"))
      : [];
  const dataset = datasets.find((d) => d.id === datasetId) ?? null;
  const periods = type.data?.compare && dataset !== null ? periodParameters(dataset) : [];
  const rangeParam = period ?? periods[0]?.name;
  const dates = type.data?.trend && dataset !== null ? trendColumns(dataset) : [];
  const trend = followed ?? dates[0]?.name ?? "";
  const choice: WidgetChoice = {
    title,
    dataset,
    fields,
    typeName: local(type.name),
    model: asked ?? undefined,
    compare: rangeParam === undefined || against === "none" ? undefined : { against, rangeParam },
    trend: trend === "" ? undefined : trend,
    asked: options,
  };
  // Lo que el tipo pide preguntar de cada cosa que de verdad se va a poner: sin medidas no hay
  // qué comparar ni qué seguir en el tiempo.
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
  const needsData = type.data?.required === true;
  // Solo hacen falta si el widget va a leer datos.
  const usesData = Object.values(asked?.picks ?? fields).some((list) => list.length > 0);
  const pending = dataset === null || !usesData ? [] : pendingParameters(variables, dataset);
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
    // Los campos son del dataset: con otro, se proponen de nuevo.
    setFields(next ? initialPicks(type, next) : {});
  };

  const datasetOptions = datasets.map((d) => (
    <option key={d.id} value={`dataset:${d.id}`}>
      {d.name}
    </option>
  ));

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
      {type.data === null ? null : datasets.length === 0 && usable.length === 0 ? (
        <p className="text-muted-foreground">{t("noDatasets")}</p>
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
              {usable.length === 0 ? (
                datasetOptions
              ) : (
                <>
                  <optgroup label={t("modelsGroup")}>
                    {usable.map((m) => (
                      <option key={m.id} value={`model:${m.id}`}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                  {datasets.length > 0 ? (
                    <optgroup label={t("datasetsGroup")}>{datasetOptions}</optgroup>
                  ) : null}
                </>
              )}
            </select>
          </label>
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
      <button type="submit" className={buttonPrimary} disabled={!ready || busy}>
        {t("confirm")}
      </button>
    </form>
  );
}

/** El valor de partida de un parámetro que el dataset exige: queda en la variable de la página. */
function ParameterField({
  parameter,
  value,
  unreadable,
  numbers,
  onChange,
}: {
  parameter: EditorParameter;
  value: string;
  /** Hay algo escrito que no se puede leer como el tipo del parámetro. */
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
 * Las opciones que el tipo pide preguntar (`askOnAdd`): cada control sale de su esquema y de los
 * nombres que el tipo les da. Las de una lista se preguntan una vez por cada medida elegida.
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
    // La misma columna puede ir dos veces con otra cuenta: entonces se dice cuál.
    const repeated = picks.filter((p) => p.column === pick.column).length > 1;
    return repeated && pick.agg !== null ? `${name} (${t(`agg.${pick.agg}`)})` : name;
  };
  return asked.map((option) =>
    option.path.includes(".*.") ? (
      picks.map((pick, index) =>
        pick.agg === null ? null : (
          <AskedField
            // El lugar en la lista es la identidad del campo: la columna puede repetirse.
            // biome-ignore lint/suspicious/noArrayIndexKey: ver arriba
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
  const next = picks.length < slot.max ? nextPick(slot, dataset, picks) : null;
  const columnLabel = (name: string) => columns.find((c) => c.name === name)?.label ?? name;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-strong">{slot.min > 0 ? t("slotRequired", { label }) : label}</legend>
      {picks.map((pick, index) => {
        const column = columns.find((c) => c.name === pick.column);
        const set = (value: FieldPick) => onChange(picks.map((p, i) => (i === index ? value : p)));
        return (
          // El lugar en la lista es la identidad del campo: la columna puede repetirse.
          // biome-ignore lint/suspicious/noArrayIndexKey: ver arriba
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
      ) : null}
    </fieldset>
  );
}
