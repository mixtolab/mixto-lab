"use client";

import { type WrittenNumbers, writtenNumbers } from "@mixto/core/format";
/**
 * What can be changed of the chosen widget without writing its code (ADR 0329). It is drawn from
 * what the type declares and names none: which options go together comes from its panel, and each
 * control from its schema. Each change is a change of the document, like any other of the editor.
 */
import { iconButtonClass } from "@mixto/ui";
import { conditionHolds } from "@mixto/widgets/panel";
import { ACCENTS } from "@mixto/widgets-kit/choices";
import { paletteFill } from "@mixto/widgets-kit/legend";
import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { engineLocale } from "@/lib/engine-locale";
import {
  type BoundField,
  type Comparison,
  canMoveSeries,
  comparedPeriod,
  comparisonOf,
  fieldsOf,
  firstPlace,
  heightOf,
  isGrouped,
  levelIn,
  makeRoomIn,
  modelChoiceOf,
  moveSeries,
  nextField,
  nextModelPick,
  optionOf,
  placeValue,
  removeSeries,
  setComparison,
  setField,
  setHeight,
  setModelField,
  setOption,
  setPlaceValue,
  setTitle,
  widgetIn,
  worthOf,
} from "@/lib/page-editor/edit-widget";
import {
  type Aggregation,
  aggregationsFor,
  columnsFor,
  GALLERY_COMPARISONS,
  periodParameters,
} from "@/lib/page-editor/insert-widget";
import type {
  DocumentObject,
  EditorCondition,
  EditorDataset,
  EditorModel,
  EditorPanelField,
  EditorPanelOption,
  EditorSeries,
  EditorSlot,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import {
  levelsFor,
  type ModelChoice,
  modelFieldsFor,
  rawFits,
} from "@/lib/page-editor/model-widget";
import { categoryLook } from "./category-look";
import { type Local, PanelSelect, PanelSwitch, PanelText, PanelValue } from "./panel-fields";

type Dict = Readonly<Record<string, unknown>>;
const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Leaves the document changed. `about`: what is being written, so that undoing goes by whole words. */
type Change = (next: DocumentObject, about?: string) => void;

/** Which sections are open. It stays while going from one widget to another. */
interface Opened {
  readonly names: ReadonlySet<string>;
  toggle(name: string): void;
}

interface Editing {
  readonly document: DocumentObject;
  readonly id: string;
  readonly widget: Dict;
  readonly type: EditorWidgetType;
  readonly dataset: EditorDataset | null;
  readonly choice: ModelChoice | null;
  readonly numbers: WrittenNumbers;
  readonly local: Local;
  readonly change: Change;
}

export function WidgetPanel({
  document,
  id,
  type,
  datasets,
  models,
  formatLocale,
  sized,
  onChange,
  onClose,
  onCode,
}: {
  /** With the widget in today's version of its type. */
  document: DocumentObject;
  id: string;
  /** `null`: its type is not installed. */
  type: EditorWidgetType | null;
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  formatLocale: { data: string; space: string };
  /** It takes the rows of the grid it is given: a filter or a sentence measures what it says. */
  sized: boolean;
  onChange: Change;
  onClose: () => void;
  /** Goes to where the widget is written. */
  onCode: () => void;
}) {
  const t = useTranslations("pages.panel");
  const locale = useLocale();
  const local = (text: LocalizedName) => (locale.startsWith("es") ? text.es : text.en);
  const [names, setNames] = useState<ReadonlySet<string>>(new Set([DATA_SECTION]));
  const opened: Opened = {
    names,
    toggle: (name) =>
      setNames((before) => {
        const next = new Set(before);
        if (!next.delete(name)) next.add(name);
        return next;
      }),
  };
  const numbers = useMemo(
    () => writtenNumbers(engineLocale(formatLocale.data, formatLocale.space)),
    [formatLocale.data, formatLocale.space],
  );
  // Whoever opens it with the keyboard goes on from here.
  const heading = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: choosing another widget opens another panel
  useEffect(() => heading.current?.focus({ preventScroll: true }), [id]);

  const widget = widgetIn(document, id);
  if (widget === null) return null;
  const height = heightOf(widget);
  const { Icon, tint } = categoryLook(type?.category ?? "");
  const name = type === null ? String(widget.type) : local(type.name);
  const editing: Editing | null = type && {
    document,
    id,
    widget,
    type,
    dataset: datasetOf(document, widget, datasets),
    choice: modelChoiceOf(widget, modelOf(document, widget, models)),
    numbers,
    local,
    change: onChange,
  };
  return (
    <section
      aria-label={t("label", { name })}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-theme-large border bg-card text-card-foreground max-lg:fixed max-lg:inset-x-0 md:max-lg:left-16 max-lg:bottom-0 max-lg:h-[52dvh] max-lg:layer-overlay max-lg:rounded-b-none max-lg:shadow-floating"
    >
      <div className="flex min-h-12 items-center gap-2 px-4 py-2">
        <Icon aria-hidden className={`size-5 shrink-0 ${tint.replace("bg-muted ", "")}`} />
        <h2
          ref={heading}
          tabIndex={-1}
          className="min-w-0 flex-1 text-body font-strong outline-none"
        >
          {name}
        </h2>
        <button
          type="button"
          aria-label={t("close")}
          title={t("close")}
          className={iconButtonClass("ghost", "small")}
          onClick={onClose}
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain border-t text-body lg:max-h-[calc(100dvh-9rem)]">
        <Section>
          <PanelText
            label={t("title")}
            value={typeof widget.title === "string" ? widget.title : ""}
            maximum={200}
            onChange={(title) => onChange(setTitle(document, id, title), "title")}
          />
          {sized && type && height !== null ? (
            <PanelSelect
              label={t("height")}
              value={String(height)}
              options={heightsOf(type, height).map((rows) => ({
                value: String(rows),
                label: t("rows", { count: rows }),
              }))}
              onChange={(rows) => onChange(setHeight(document, id, Number(rows)))}
            />
          ) : null}
        </Section>
        {editing?.type.panel ? <PanelSections editing={editing} opened={opened} /> : null}
        {type?.panel?.code.length === 0 ? null : (
          <Section>
            <p className="text-muted-foreground">
              {type?.panel
                ? t("restInCode", { options: type.panel.code.map(local).join(", ") })
                : t("codeOnly")}
            </p>
            <button type="button" className={`self-start ${buttonSecondary}`} onClick={onCode}>
              {t("seeCode")}
            </button>
          </Section>
        )}
      </div>
    </section>
  );
}

/** The tallest that is offered: about two screens. */
const MAX_ROWS = 16;

/** From the smallest it can be drawn in, and the one it has even if it is out of there. */
function heightsOf({ minSizes }: EditorWidgetType, now: number): number[] {
  const least = Math.max(...Object.values(minSizes).map(({ h }) => h));
  const offered = Array.from({ length: MAX_ROWS - least + 1 }, (_, index) => least + index);
  return [...new Set([...offered, now])].sort((a, b) => a - b);
}

const sourceOf = <Source extends { readonly id: string }>(
  declared: unknown,
  alias: unknown,
  sources: readonly Source[],
): Source | null => {
  const found = isDict(declared) && typeof alias === "string" ? declared[alias] : undefined;
  const id = isDict(found) ? String(found.id).toLowerCase() : "";
  return sources.find((source) => source.id.toLowerCase() === id) ?? null;
};
const datasetOf = (document: DocumentObject, widget: Dict, all: readonly EditorDataset[]) =>
  isDict(widget.data) ? sourceOf(document.datasets, widget.data.dataset, all) : null;
const modelOf = (document: DocumentObject, widget: Dict, all: readonly EditorModel[]) =>
  isDict(widget.modelData) ? sourceOf(document.models, widget.modelData.model, all) : null;

const Section = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-3 p-4">{children}</div>
);

/** Its name is always seen, so that at a glance it is known what can be changed. */
function Folding({
  name,
  title,
  opened,
  children,
}: {
  /** What it is remembered by, in any language. */
  name: string;
  title: string;
  opened: Opened;
  children: ReactNode;
}) {
  const id = useId();
  const open = opened.names.has(name);
  return (
    <section aria-labelledby={id}>
      <h3 className="text-body font-strong">
        <button
          type="button"
          id={id}
          aria-expanded={open}
          aria-controls={open ? `${id}-body` : undefined}
          className="flex min-h-control w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-accent hover:text-accent-foreground focus-visible:-outline-offset-2"
          onClick={() => opened.toggle(name)}
        >
          {title}
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 text-muted-foreground motion-colors ${open ? "rotate-180" : ""}`}
          />
        </button>
      </h3>
      {open ? (
        <div id={`${id}-body`} className="flex flex-col gap-3 px-4 pt-1 pb-4">
          {children}
        </div>
      ) : null}
    </section>
  );
}

const isShown = (editing: Editing, { when }: EditorPanelOption) =>
  when.every((condition) =>
    conditionHolds(condition, (one) => worthOf(editing.widget, editing.type.panel, one)),
  );

function PanelSections({ editing, opened }: { editing: Editing; opened: Opened }) {
  const { type, local } = editing;
  const { panel } = type;
  if (!panel) return null;
  return (
    <>
      {type.data === null ? null : <DataSection editing={editing} opened={opened} />}
      {panel.sections.map(({ label, options }) => {
        const shown = options.filter((option) => isShown(editing, option));
        // A section where nothing would do anything is not offered.
        if (shown.length === 0) return null;
        return (
          <Folding key={label.en} name={label.en} title={local(label)} opened={opened}>
            {shown.map((option) => (
              <OptionField key={option.option} editing={editing} option={option} />
            ))}
          </Folding>
        );
      })}
    </>
  );
}

// ── The data ───────────────────────────────────────────────────────────────────────────

const DATA_SECTION = "data";

function DataSection({ editing, opened }: { editing: Editing; opened: Opened }) {
  const { type, widget, dataset, choice, local } = editing;
  const t = useTranslations("pages.panel");
  const lists = type.panel?.series ?? [];
  const inLists = new Set(lists.flatMap(({ slot, paired }) => [slot, ...paired]));
  const readable = dataset !== null || choice !== null;
  const bound = isDict(widget.data) || isDict(widget.modelData);
  const others = (type.data?.slots ?? []).filter((slot) => !inLists.has(slot.name));
  return (
    <Folding name={DATA_SECTION} title={t("data")} opened={opened}>
      {bound && !readable ? <p className="text-muted-foreground">{t("notReadable")}</p> : null}
      {others.map((slot) =>
        fieldsOf(widget, slot.name).map((field, index) => (
          <FieldChoice
            // The place in the slot is the identity of the field.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={`${slot.name}:${index}`}
            editing={editing}
            slot={slot}
            index={index}
            field={field}
            label={local(slot.label)}
          />
        )),
      )}
      {lists.map((series) => (
        <SeriesList key={series.slot} editing={editing} series={series} />
      ))}
      <ComparisonFields editing={editing} />
    </Folding>
  );
}

/** Which column goes in a place and how it is calculated, or which metric of the model. */
function FieldChoice({
  editing,
  slot,
  index,
  field,
  label,
}: {
  editing: Editing;
  slot: EditorSlot;
  index: number;
  field: BoundField;
  /** What the column is called here; that of a line is just «Column». */
  label: string;
}) {
  const { document, id, type, widget, dataset, choice, change, local: _local } = editing;
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  if (field.kind === "fixed") {
    return (
      <p className="text-caption text-muted-foreground">
        {t("fromCode", { label, name: field.name })}
      </p>
    );
  }
  if (field.kind === "model") {
    if (choice === null) return null;
    const chosen = choice.model.fields.find((one) => one.name === field.name);
    const levels = chosen === undefined ? [] : levelsFor(slot, chosen);
    const set = (name: string, level?: string) =>
      change(setModelField(document, id, type, choice, slot.name, index, name, level));
    return (
      <div className={levels.length > 0 ? "grid grid-cols-2 items-end gap-2" : "grid"}>
        <PanelSelect
          label={label}
          value={field.name}
          options={modelFieldsFor(slot, choice.model).map((one) => ({
            value: one.name,
            label: one.label,
          }))}
          onChange={(name) => set(name)}
        />
        {chosen === undefined || levels.length === 0 ? null : (
          <PanelSelect
            label={t("level")}
            value={levelIn(slot, choice, field.name)}
            options={[
              ...(rawFits(slot, chosen) ? [{ value: "", label: gallery("levels.raw") }] : []),
              ...levels.map((level) => ({
                value: level.name,
                label: level.label ?? gallery(`levels.${level.name}` as "levels.day"),
              })),
            ]}
            onChange={(level) => set(field.name, level)}
          />
        )}
      </div>
    );
  }
  if (dataset === null) return null;
  const columns = columnsFor(slot, dataset);
  const grouped = isGrouped(widget);
  const options = (name: string) => {
    const column = columns.find((one) => one.name === name);
    return column === undefined ? [] : aggregationsFor(slot, column.type);
  };
  const calculations = grouped ? options(field.column) : [];
  const set = (column: string, agg: Aggregation | null) =>
    change(setField(document, id, slot.name, index, { column, agg }));
  // A column that left the dataset is still said, so that it is seen what has to be changed.
  const known = columns.some((column) => column.name === field.column);
  return (
    <div className={calculations.length > 1 ? "grid grid-cols-2 items-end gap-2" : "grid"}>
      <PanelSelect
        label={label}
        value={field.column}
        options={[
          ...(known ? [] : [{ value: field.column, label: field.column }]),
          ...columns.map((column) => ({ value: column.name, label: column.label ?? column.name })),
        ]}
        onChange={(column) => {
          const fits = options(column);
          set(column, !grouped || fits.includes(field.agg) ? field.agg : (fits[0] ?? null));
        }}
      />
      {calculations.length > 1 ? (
        <PanelSelect
          label={t("calculation")}
          value={field.agg ?? ""}
          options={calculations.map((agg) => ({
            value: agg ?? "",
            label: agg === null ? gallery("group") : gallery(`agg.${agg}`),
          }))}
          onChange={(agg) => set(field.column, agg === "" ? null : (agg as Aggregation))}
        />
      ) : null}
    </div>
  );
}

/** What each field of a slot is called, and which calculation it is. */
function useFieldNames({ dataset, choice }: Pick<Editing, "dataset" | "choice">) {
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  const columnName = (column: string) =>
    dataset?.columns.find((one) => one.name === column)?.label ?? column;
  return (fields: readonly BoundField[]) =>
    fields.map((field) => {
      if (field.kind === "fixed") return { name: field.name, detail: t("formula") };
      if (field.kind === "model") {
        const known = choice?.model.fields.find((one) => one.name === field.name);
        return { name: known?.label ?? field.name, detail: null };
      }
      const column = columnName(field.column);
      if (field.agg === null) return { name: column, detail: null };
      const calculation = gallery(`agg.${field.agg}`);
      // Two of the same column are told apart by their calculation, as in the chart.
      const repeated =
        fields.filter((one) => one.kind === "column" && one.column === field.column).length > 1;
      return {
        name: repeated ? `${column} (${calculation.toLocaleLowerCase()})` : column,
        detail: t("calculationOf", { calculation, column }),
      };
    });
}

function SeriesList({ editing, series }: { editing: Editing; series: EditorSeries }) {
  const { document, id, type, widget, dataset, choice, numbers, local, change } = editing;
  const t = useTranslations("pages.panel");
  const [open, setOpen] = useState<number | null>(null);
  const body = useId();
  const names = useFieldNames(editing);
  const slot = type.data?.slots.find((one) => one.name === series.slot);
  if (slot === undefined) return null;
  const fields = fieldsOf(widget, slot.name);
  const said = names(fields);
  const next = dataset === null ? null : nextField(slot, dataset, fields, isGrouped(widget));
  const nextMetric =
    choice === null || fields.length >= slot.max ? null : nextModelPick(slot, choice);
  const first = firstPlace(widget, series);
  const add = () => {
    const roomy = makeRoomIn(document, id, series);
    if (next) change(setField(roomy, id, slot.name, fields.length, next));
    else if (choice && nextMetric) {
      change(setModelField(roomy, id, type, choice, slot.name, fields.length, nextMetric));
    } else return;
    setOpen(fields.length);
  };
  const canRemove = fields.length > slot.min;
  const movable = canMoveSeries(widget, series);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-muted-foreground">{local(series.name)}</span>
      <ul className="divide-y rounded-theme border">
        {fields.map((field, index) => {
          const { name, detail } = said[index] ?? { name: "", detail: null };
          const isOpen = open === index;
          const values = series.options.map((option) => ({
            option,
            value:
              option.control.kind === "values"
                ? placeValue(widget, option.option, index, option.control.item)
                : null,
          }));
          const holds = (condition: EditorCondition) =>
            conditionHolds(condition, (name) => {
              const beside = values.find((one) => one.option.option === name);
              return beside ? beside.value : worthOf(widget, type.panel, name);
            });
          const applies = ({ when }: EditorPanelOption) => when.every(holds);
          const isGray = ({ gray }: EditorPanelOption) =>
            gray === "always" || (gray !== null && holds(gray));
          // The name a person gave is a text; what they left empty is that of its column.
          const own = values.find(
            ({ option, value }) =>
              option.control.kind === "values" &&
              option.control.item.kind === "text" &&
              value !== "",
          )?.value;
          return (
            // The place in the slot is the identity of the field: the column may repeat.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <li key={index}>
              <FoldButton
                isOpen={isOpen}
                controls={`${body}-${index}`}
                title={typeof own === "string" ? own : name}
                detail={detail}
                mark={
                  <SeriesMark
                    place={first + index}
                    values={values}
                    applies={applies}
                    isGray={isGray}
                  />
                }
                onClick={() => setOpen(isOpen ? null : index)}
              />
              {isOpen ? (
                <div id={`${body}-${index}`} className="flex flex-col gap-3 px-3 pt-1 pb-3">
                  <FieldChoice
                    editing={editing}
                    slot={slot}
                    index={index}
                    field={field}
                    label={t(field.kind === "model" ? "metric" : "column")}
                  />
                  {values.map(({ option, value }) => {
                    const { control } = option;
                    if (control.kind !== "values" || !applies(option)) return null;
                    return (
                      <PanelValue
                        key={option.option}
                        label={local(option.label)}
                        control={control.item}
                        value={value}
                        valueLabels={option.valueLabels}
                        place={isGray(option) ? null : first + index}
                        placeholder={name}
                        numbers={numbers}
                        local={local}
                        onChange={(chosen) =>
                          change(
                            setPlaceValue(document, id, option.option, index, chosen, control.item),
                            control.item.kind === "text" ? `${option.option}:${index}` : undefined,
                          )
                        }
                      />
                    );
                  })}
                  {movable ? (
                    <MoveButtons
                      canMove={(step) => index + step >= 0 && index + step < fields.length}
                      onMove={(step) => {
                        setOpen(index + step);
                        change(moveSeries(document, id, series, index, index + step));
                      }}
                    />
                  ) : null}
                  {canRemove ? (
                    <button
                      type="button"
                      className="min-h-control self-start font-emphasis text-danger underline-offset-4 hover:underline md:min-h-6"
                      onClick={() => {
                        setOpen(null);
                        change(removeSeries(document, id, series, index));
                      }}
                    >
                      {local(series.remove)}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {next === null && nextMetric === null ? null : (
        <AddButton label={local(series.add)} onClick={add} />
      )}
    </div>
  );
}

/** One of a list that is opened one at a time: what it is, and that there is more inside. */
function FoldButton({
  isOpen,
  controls,
  title,
  detail,
  mark = null,
  onClick,
}: {
  isOpen: boolean;
  /** The id of what it opens. */
  controls: string;
  title: string;
  detail: string | null;
  mark?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={isOpen}
      aria-controls={isOpen ? controls : undefined}
      className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent hover:text-accent-foreground focus-visible:-outline-offset-2"
      onClick={onClick}
    >
      {mark}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-emphasis">{title}</span>
        {detail === null ? null : (
          <span className="truncate text-caption text-muted-foreground">{detail}</span>
        )}
      </span>
      <ChevronDown
        aria-hidden
        className={`size-4 shrink-0 motion-colors ${isOpen ? "rotate-180" : ""}`}
      />
    </button>
  );
}

type Step = -1 | 1;

/** One of a list, one place up or down. */
function MoveButtons({
  canMove,
  onMove,
}: {
  canMove: (step: Step) => boolean;
  onMove: (step: Step) => void;
}) {
  const t = useTranslations("pages.panel");
  return (
    <div className="flex gap-4">
      {([-1, 1] as const).map((step) => (
        <button
          key={step}
          type="button"
          disabled={!canMove(step)}
          className="inline-flex min-h-control items-center gap-1.5 font-emphasis text-primary underline-offset-4 hover:underline disabled:pointer-events-none disabled:opacity-50 md:min-h-6"
          onClick={() => onMove(step)}
        >
          {step < 0 ? (
            <ArrowUp aria-hidden className="size-4" />
          ) : (
            <ArrowDown aria-hidden className="size-4" />
          )}
          {t(step < 0 ? "moveUp" : "moveDown")}
        </button>
      ))}
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="inline-flex min-h-control items-center gap-1.5 self-start font-emphasis text-primary underline-offset-4 hover:underline md:min-h-8"
      onClick={onClick}
    >
      <Plus aria-hidden className="size-4" />
      {label}
    </button>
  );
}

/** The stroke of each one in the list, in the color it has in the chart. */
function SeriesMark({
  place,
  values,
  applies,
  isGray,
}: {
  place: number;
  values: readonly { readonly option: EditorPanelOption; readonly value: unknown }[];
  applies: (option: EditorPanelOption) => boolean;
  isGray: (option: EditorPanelOption) => boolean;
}) {
  const color = values.find(
    ({ option }) =>
      option.control.kind === "values" &&
      option.control.item.kind === "choice" &&
      ACCENTS.every((accent) =>
        option.control.kind === "values" && option.control.item.kind === "choice"
          ? option.control.item.values.includes(accent)
          : false,
      ),
  );
  if (color === undefined) return null;
  const chosen = ACCENTS.findIndex((accent) => accent === color.value);
  const gray = !applies(color.option) || (chosen === -1 && isGray(color.option));
  const fill = gray ? "bg-muted-foreground" : paletteFill(chosen === -1 ? place : chosen);
  return <span aria-hidden className={`h-0.75 w-4 shrink-0 rounded-pill ${fill}`} />;
}

function ComparisonFields({ editing }: { editing: Editing }) {
  const { document, id, type, widget, dataset, change } = editing;
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  const comparison = comparisonOf(widget);
  const period = comparedPeriod(type, widget, dataset);
  if (type.data?.compare !== true || dataset === null) return null;
  if (period === null) {
    return <p className="text-caption text-muted-foreground">{t("noPeriod")}</p>;
  }
  const set = (against: Comparison | null, range = period) =>
    change(setComparison(document, id, dataset, against, range));
  const periods = periodParameters(dataset);
  return (
    <>
      <PanelSwitch
        label={t("compare")}
        checked={comparison !== null}
        onChange={(on) => set(on ? "previous_period" : null)}
      />
      {comparison === null ? null : (
        <>
          <PanelSelect
            label={t("against")}
            value={comparison}
            options={[
              ...(comparison === "other" ? [{ value: "other", label: t("otherComparison") }] : []),
              ...GALLERY_COMPARISONS.map((kind) => ({
                value: kind,
                label: gallery(`comparison.${kind}`),
              })),
            ]}
            onChange={(kind) => {
              if (kind !== "other") set(kind as Comparison);
            }}
          />
          {periods.length > 1 && comparison !== "other" ? (
            <PanelSelect
              label={gallery("comparePeriod")}
              value={period}
              options={periods.map((one) => ({ value: one.name, label: one.label ?? one.name }))}
              onChange={(range) => set(comparison, range)}
            />
          ) : null}
          {type.panel?.compare.map((option) => (
            <OptionField key={option.option} editing={editing} option={option} />
          ))}
        </>
      )}
    </>
  );
}

// ── The options ────────────────────────────────────────────────────────────────────────

function OptionField({ editing, option }: { editing: Editing; option: EditorPanelOption }) {
  const { document, id, widget, numbers, local, change } = editing;
  const t = useTranslations("pages.panel");
  const { control } = option;
  if (control.kind === "values") return null;
  if (control.kind === "items") return <ItemsField editing={editing} option={option} />;
  if (!isShown(editing, option)) return null;
  return (
    <PanelValue
      label={local(option.label)}
      control={control}
      value={optionOf(widget, option.option) ?? control.fallback}
      valueLabels={option.valueLabels}
      place={option.gray === null ? 0 : null}
      // Empty is an answer too, and it says which one.
      placeholder={
        control.kind === "text" && control.fallback === ""
          ? option.empty
            ? local(option.empty)
            : t("automatic")
          : undefined
      }
      multiline={option.multiline}
      numbers={numbers}
      local={local}
      onChange={(value) =>
        change(
          setOption(document, id, option.option, value, control.fallback),
          control.kind === "text" || control.kind === "number" ? option.option : undefined,
        )
      }
    />
  );
}

/** What is left without a value of its own has to be filled in for the item to be drawn. */
const lacking = (fields: readonly EditorPanelField[], item: Dict) =>
  fields.filter(
    ({ key, control }) => control.required && (item[key] === undefined || item[key] === ""),
  );

/** What one of a list is called in it: the name it was given or, without one, what it is. */
function titleOf(fields: readonly EditorPanelField[], item: Dict, local: Local) {
  const worth = (field: EditorPanelField | undefined) =>
    field === undefined ? "" : String(item[field.key] ?? field.control.fallback ?? "").trim();
  const kind = fields.find(({ control }) => control.kind === "choice");
  const label = kind?.valueLabels[worth(kind)];
  const what = label ? local(label) : worth(kind);
  const own = worth(fields.find(({ control, slot }) => control.kind === "text" && slot === null));
  return own === "" ? { title: what, detail: null } : { title: own, detail: what };
}

/** What is being written of an item, and the item of the document it comes from (`null`: a new one). */
interface ItemDraft {
  readonly base: string | null;
  readonly item: Dict;
}

/**
 * A list where each one has several values. What is still incomplete stays here, without going to
 * the document: half a band cannot be drawn, and it would leave the whole page without drawing.
 */
function ItemsField({ editing, option }: { editing: Editing; option: EditorPanelOption }) {
  const { document, id, widget, local, change } = editing;
  const t = useTranslations("pages.panel");
  /** By the place in the list; that of a new one goes after the last. */
  const [drafts, setDrafts] = useState<Readonly<Record<number, ItemDraft>>>({});
  const [open, setOpen] = useState<number | null>(null);
  const body = useId();
  if (option.control.kind !== "items") return null;
  const { maximum, fallback } = option.control;
  const { fields } = option;
  const given = optionOf(widget, option.option) ?? fallback;
  const items = Array.isArray(given) ? given.filter(isDict) : [];
  const store = (next: readonly Dict[], about?: string) =>
    change(setOption(document, id, option.option, next, fallback), about);
  // What was being written of an item that changed from outside (undoing) is worth nothing.
  const baseOf = (index: number) => (index < items.length ? JSON.stringify(items[index]) : null);
  const draftOf = (index: number) => {
    const draft = drafts[index];
    return draft !== undefined && draft.base === baseOf(index) ? draft.item : null;
  };
  const added = draftOf(items.length);
  const rows = [
    ...items.map((item, index) => draftOf(index) ?? item),
    ...(added === null ? [] : [added]),
  ];
  const write = (index: number, next: Dict, key: string) => {
    const { [index]: _done, ...others } = drafts;
    if (lacking(fields, next).length > 0) {
      setDrafts({ ...others, [index]: { base: baseOf(index), item: next } });
      return;
    }
    setDrafts(others);
    store(
      index < items.length ? items.with(index, next) : [...items, next],
      `${option.option}:${index}:${key}`,
    );
  };
  const remove = (index: number) => {
    // The ones after it go up one place, with what was being written of them.
    setDrafts(
      Object.fromEntries(
        Object.entries(drafts).flatMap(([place, draft]) => {
          const at = Number(place);
          return at === index ? [] : [[at > index ? at - 1 : at, draft]];
        }),
      ),
    );
    setOpen(null);
    if (index < items.length) store(items.toSpliced(index, 1));
  };
  /** What is still being written has no place among the others to change with. */
  const settled = (index: number) => index >= 0 && index < items.length && draftOf(index) === null;
  const move = (index: number, to: number) => {
    const [one, other] = [items[index], items[to]];
    if (one && other) store(items.with(index, other).with(to, one));
    setOpen(to);
  };
  const full = maximum !== null && rows.length >= maximum;
  const fieldsAt = (item: Dict, index: number) => {
    const missing = lacking(fields, item);
    return (
      <ItemFields
        // The place in the list is the identity of the item: two may say the same.
        key={index}
        editing={editing}
        option={option}
        item={item}
        note={
          missing.length === 0
            ? null
            : t("incomplete", { fields: missing.map((one) => local(one.label)).join(", ") })
        }
        onChange={(next, key) => write(index, next, key)}
        canMove={(step) => settled(index) && settled(index + step)}
        onMove={option.ordered ? (step) => move(index, index + step) : null}
        onRemove={() => remove(index)}
      />
    );
  };
  return (
    <div className="flex flex-col gap-2">
      {!option.ordered ? (
        rows.map(fieldsAt)
      ) : rows.length === 0 ? null : (
        // Its order is what it says: they are seen one under the other, and opened one at a time.
        <ul className="divide-y rounded-theme border">
          {rows.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: as above
            <li key={index}>
              <FoldButton
                isOpen={open === index}
                controls={`${body}-${index}`}
                {...titleOf(fields, item, local)}
                onClick={() => setOpen(open === index ? null : index)}
              />
              {open === index ? <div id={`${body}-${index}`}>{fieldsAt(item, index)}</div> : null}
            </li>
          ))}
        </ul>
      )}
      {full || added !== null || option.add === null ? null : (
        <AddButton
          label={local(option.add)}
          onClick={() => {
            setOpen(items.length);
            if (lacking(fields, {}).length === 0) store([...items, {}]);
            else setDrafts({ ...drafts, [items.length]: { base: null, item: {} } });
          }}
        />
      )}
    </div>
  );
}

function ItemFields({
  editing,
  option,
  item,
  note,
  onChange,
  canMove,
  onMove,
  onRemove,
}: {
  editing: Editing;
  option: EditorPanelOption;
  item: Dict;
  note: string | null;
  onChange: (item: Dict, key: string) => void;
  canMove: (step: Step) => boolean;
  /** `null`: the order of the list is not seen. */
  onMove: ((step: Step) => void) | null;
  onRemove: () => void;
}) {
  const { type, widget, dataset, choice, numbers, local } = editing;
  const t = useTranslations("pages.panel");
  const names = useFieldNames(editing);
  const worth = (field: EditorPanelField) => item[field.key] ?? field.control.fallback;
  const lists = type.panel?.series ?? [];
  const holds = (condition: EditorCondition) =>
    conditionHolds(condition, (name) => {
      const other = option.fields.find((one) => name.endsWith(`.${one.key}`));
      return other && worth(other);
    });
  const shown = option.fields.filter(({ when }) => when.every(holds));
  // The text that names it and a yes or no take the whole width; the rest goes in pairs, and the one
  // that is left without a pair takes it too.
  const isWide = ({ control, slot }: EditorPanelField) =>
    (control.kind === "text" && slot === null) || control.kind === "boolean";
  const paired = shown.filter((field) => !isWide(field));
  const loose = paired.length % 2 === 1 ? paired.at(-1) : undefined;
  return (
    <fieldset
      className={`flex min-w-0 flex-col gap-3 ${option.ordered ? "px-3 pt-1 pb-3" : "rounded-theme border p-2"}`}
    >
      <legend className="sr-only">{local(option.label)}</legend>
      <div className="grid grid-cols-2 gap-x-2 gap-y-3">
        {shown.map((field) => {
          const set = (value: unknown) => onChange({ ...item, [field.key]: value }, field.key);
          const label = local(field.label);
          const alone = isWide(field) || field === loose;
          return (
            <div key={field.key} className={alone ? "col-span-2" : "min-w-0"}>
              {field.place && lists.length > 0 ? (
                <PanelSelect
                  label={label}
                  value={String(worth(field) ?? 0)}
                  options={lists
                    .flatMap(({ slot }) => names(fieldsOf(widget, slot)))
                    .map(({ name }, index) => ({ value: String(index), label: name }))}
                  onChange={(value) => set(Number(value))}
                />
              ) : field.slot !== null ? (
                <PanelText
                  label={label}
                  type={axisIsDate(widget, field.slot, dataset, choice, type) ? "date" : "text"}
                  value={String(worth(field) ?? "")}
                  onChange={set}
                />
              ) : (
                <PanelValue
                  label={label}
                  control={field.control}
                  value={field.control.required ? item[field.key] : worth(field)}
                  valueLabels={field.valueLabels}
                  placeholder={field.empty ? local(field.empty) : undefined}
                  numbers={numbers}
                  local={local}
                  onChange={set}
                />
              )}
            </div>
          );
        })}
      </div>
      {note === null ? null : (
        <p role="status" className="text-caption text-muted-foreground">
          {note}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 text-caption">
        {onMove === null ? null : <MoveButtons canMove={canMove} onMove={onMove} />}
        <button
          type="button"
          className="min-h-control font-emphasis text-danger underline-offset-4 hover:underline md:min-h-6"
          onClick={onRemove}
        >
          {t("remove")}
        </button>
      </div>
    </fieldset>
  );
}

/** Whether the points of a slot are dates: then they are chosen on a calendar. */
function axisIsDate(
  widget: Dict,
  slotName: string,
  dataset: EditorDataset | null,
  choice: ModelChoice | null,
  type: EditorWidgetType,
): boolean {
  const [field] = fieldsOf(widget, slotName);
  if (field?.kind === "column") {
    return dataset?.columns.find((one) => one.name === field.column)?.type === "date";
  }
  const slot = type.data?.slots.find((one) => one.name === slotName);
  if (field?.kind !== "model" || choice === null || slot === undefined) return false;
  const chosen = choice.model.fields.find((one) => one.name === field.name);
  const level = chosen?.levels.find((one) => one.name === levelIn(slot, choice, field.name));
  return (level ?? chosen)?.type === "date";
}
