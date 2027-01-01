"use client";

import { type WrittenNumbers, writtenNumbers } from "@mixto/core/format";
/**
 * How the chosen widget looks, without writing its code (ADR 0329); its data are chosen over the
 * page (ADR 0388). It is drawn from what the type declares and names none: which options go together
 * comes from its panel, and each control from its schema. Each change is a change of the document,
 * like any other of the editor.
 */
import { conditionHolds } from "@mixto/widgets/panel";
import { ACCENTS } from "@mixto/widgets-kit/choices";
import { paletteFill } from "@mixto/widgets-kit/legend";
import { ArrowDown, ArrowUp, ChevronDown, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useMemo, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { SidePanel } from "@/components/workbench/side-panel";
import { engineLocale } from "@/lib/engine-locale";
import {
  type Comparison,
  canMoveSeries,
  comparedPeriod,
  comparisonOf,
  fieldsOf,
  firstPlace,
  heightOf,
  levelIn,
  modelChoiceOf,
  moveSeries,
  optionOf,
  placeValue,
  setComparison,
  setHeight,
  setOption,
  setPlaceValue,
  setTitle,
  widgetIn,
  worthOf,
} from "@/lib/page-editor/edit-widget";
import { GALLERY_COMPARISONS, periodParameters } from "@/lib/page-editor/insert-widget";
import type {
  DocumentObject,
  EditorCondition,
  EditorDataset,
  EditorModel,
  EditorPanelField,
  EditorPanelOption,
  EditorSeries,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import type { ModelChoice } from "@/lib/page-editor/model-widget";
import { sourceOf } from "@/lib/page-editor/place-field";
import { useAppFormat } from "@/lib/use-format";
import { sourcesIn, useFieldNames } from "./field-names";
import { type Local, PanelSelect, PanelSwitch, PanelText, PanelValue } from "./panel-fields";
import { typeIcon } from "./type-look";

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
  readonly model: EditorModel | null;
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
  const [names, setNames] = useState<ReadonlySet<string>>(
    new Set([SERIES_SECTION, COMPARE_SECTION]),
  );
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
  const widget = widgetIn(document, id);
  if (widget === null) return null;
  const height = heightOf(widget);
  const Icon = type === null ? null : typeIcon(type);
  const name = type === null ? String(widget.type) : local(type.name);
  const { dataset, model } = sourcesIn(sourceOf(document, widget, { datasets, models }));
  const editing: Editing | null = type && {
    document,
    id,
    widget,
    type,
    dataset,
    model,
    choice: modelChoiceOf(widget, model),
    numbers,
    local,
    change: onChange,
  };
  return (
    <SidePanel
      label={t("label", { name })}
      title={name}
      icon={Icon === null ? null : <Icon aria-hidden className="size-4 shrink-0" />}
      onClose={onClose}
    >
      <div className="divide-y">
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
    </SidePanel>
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
  const { type, widget, dataset, local } = editing;
  const t = useTranslations("pages.panel");
  const locale = useLocale();
  const format = useAppFormat();
  const { panel } = type;
  if (!panel) return null;
  // Together, whatever the lists are: each one is what the chart draws of its own kind (ADR 0361).
  const lists = panel.series.filter(({ slot }) => fieldsOf(widget, slot).length > 0);
  return (
    <>
      {lists.length === 0 ? null : (
        <Folding
          name={SERIES_SECTION}
          title={format.list(
            lists.map(({ name }, at) =>
              at === 0 ? local(name) : local(name).toLocaleLowerCase(locale),
            ),
          )}
          opened={opened}
        >
          {lists.map((series) => (
            <SeriesList
              key={series.slot}
              editing={editing}
              series={series}
              title={lists.length > 1 ? local(series.name) : null}
            />
          ))}
        </Folding>
      )}
      {type.data?.compare !== true || dataset === null ? null : (
        <Folding name={COMPARE_SECTION} title={t("comparison")} opened={opened}>
          <ComparisonFields editing={editing} />
        </Folding>
      )}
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

const SERIES_SECTION = "series";
const COMPARE_SECTION = "compare";

/** What is chosen of each one of what the chart draws: its name, its color, its order. */
function SeriesList({
  editing,
  series,
  title,
}: {
  editing: Editing;
  series: EditorSeries;
  /** Which list it is, if there is more than one. */
  title: string | null;
}) {
  const { document, id, type, widget, numbers, local, change } = editing;
  const t = useTranslations("pages.panel");
  const [open, setOpen] = useState<number | null>(null);
  const body = useId();
  const names = useFieldNames(editing);
  const slot = type.data?.slots.find((one) => one.name === series.slot);
  if (slot === undefined) return null;
  const fields = fieldsOf(widget, slot.name);
  const said = names(fields);
  const movable = canMoveSeries(widget, series);
  const first = firstPlace(widget, series);
  const rows = (
    <ul className="divide-y rounded-theme border">
      {fields.map((_field, index) => {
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
          conditionHolds(condition, (asked) => {
            const beside = values.find((one) => one.option.option === asked);
            return beside ? beside.value : worthOf(widget, type.panel, asked);
          });
        const applies = ({ when }: EditorPanelOption) => when.every(holds);
        const isGray = ({ gray }: EditorPanelOption) =>
          gray === "always" || (gray !== null && holds(gray));
        // The name a person gave is a text; what they left empty is that of its column.
        const own = values.find(
          ({ option, value }) =>
            option.control.kind === "values" && option.control.item.kind === "text" && value !== "",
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
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  if (title === null) return rows;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-muted-foreground">{title}</span>
      {rows}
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
  // biome-ignore lint/complexity/useIndexOf: what is written may be anything, and `indexOf` asks for an accent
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
  if (dataset === null) return null;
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
