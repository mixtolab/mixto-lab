"use client";

import { type WrittenNumbers, writtenNumbers } from "@mixto/core/format";
/**
 * How the chosen widget looks, without writing its code (ADR 0329); its data are chosen over the
 * page (ADR 0388). It is drawn from what the type declares and names none: which options go together
 * comes from its panel, and each control from its schema. Each change is a change of the document,
 * like any other of the editor.
 */
import type { WidgetFormat } from "@mixto/widgets";
import { conditionHolds, isFilled, type PanelValueControl } from "@mixto/widgets/panel";
import { ACCENTS } from "@mixto/widgets-kit/choices";
import { paletteFill } from "@mixto/widgets-kit/legend";
import { ArrowDown, ArrowUp, ChevronDown, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useMemo, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { SidePanel } from "@/components/workbench/side-panel";
import { engineLocale } from "@/lib/engine-locale";
import {
  type Against,
  againstOf,
  comparedPeriod,
  LOOK_BACK_UNITS,
  type LookBack,
  lookBackOf,
  MAX_SHIFT,
  missingInModel,
  STARTING_SHIFT,
  setComparison,
  setLookBack,
  setSamePoint,
  setSetsAgainst,
  setSetsDuring,
  setSetsSamePoint,
  setsAgainstOf,
  setsDuringOf,
  setsStopAtSamePoint,
  settleSets,
  setWithin,
  stopsAtSamePoint,
  turnComparisonOn,
  type Within as WithinSet,
  withinOf,
} from "@/lib/page-editor/compare-widget";
import {
  type BoundField,
  canBring,
  canMoveSeries,
  fieldsOf,
  firstPlace,
  heightOf,
  isCompared,
  levelIn,
  modelChoiceOf,
  moveSeries,
  optionOf,
  placeItem,
  placeValue,
  setHeight,
  setOption,
  setPlaceItem,
  setPlaceValue,
  setTitle,
  widgetIn,
  worthOf,
} from "@/lib/page-editor/edit-widget";
import { type FilterControl, filterControls } from "@/lib/page-editor/filters";
import { periodParameters } from "@/lib/page-editor/insert-widget";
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
import type { ModelChoice } from "@/lib/page-editor/model-widget";
import { sourceOf } from "@/lib/page-editor/place-field";
import { daysFollowed, looksAtSets, periodAgainst } from "@/lib/page-editor/sets-period";
import {
  type Area,
  areaOf,
  areasFor,
  identified,
  moveTo,
  setAreas,
} from "@/lib/page-editor/structure";
import { drawTouched, touchTargets } from "@/lib/page-editor/touched-figure";
import {
  filterByTouched,
  movedFilters,
  moveFilter,
  touchedFields,
  touchedTargets,
  touchName,
} from "@/lib/page-editor/touched-row";
import { useAppFormat } from "@/lib/use-format";
import type { ViewVariable } from "@/lib/viewer/model";
import { shortName } from "./data-desk";
import { sourcesIn, useFieldNames } from "./field-names";
import { ControlFilters, ControlStart, Target, useControlName } from "./filters-panel";
import {
  areTogether,
  choiceOptions,
  isPalette,
  type Local,
  PanelNumber,
  PanelPicks,
  PanelSelect,
  PanelSwitch,
  PanelText,
  PanelValue,
} from "./panel-fields";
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
  readonly types: readonly EditorWidgetType[];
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
  types,
  datasets,
  models,
  formatLocale,
  format,
  variables,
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
  /** Those of the other widgets of the page. */
  types: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  formatLocale: { data: string; space: string };
  format: WidgetFormat;
  /** What is chosen on the page that is being seen. */
  variables: readonly ViewVariable[];
  /** It takes the rows of the grid it is given: a filter or a sentence measures what it says. */
  sized: boolean;
  onChange: Change;
  onClose: () => void;
  /** Goes to where the widget is written. */
  onCode: () => void;
}) {
  const t = useTranslations("pages.panel");
  const filters = useTranslations("pages.filters");
  const locale = useLocale();
  const local = (text: LocalizedName) => (locale.startsWith("es") ? text.es : text.en);
  const [names, setNames] = useState<ReadonlySet<string>>(
    new Set([SERIES_SECTION, COMPARE_SECTION, FILTERS_SECTION, START_SECTION]),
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
  const control = filterControls(document).find((one) => one.id === id);
  const { dataset, model } = sourcesIn(sourceOf(document, widget, { datasets, models }));
  const editing: Editing | null = type && {
    document,
    id,
    widget,
    type,
    types,
    dataset,
    model,
    choice: modelChoiceOf(document, widget, model),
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
          {editing === null ? null : <PlaceField editing={editing} />}
        </Section>
        {control === undefined ? null : (
          <>
            <Folding name={START_SECTION} title={filters("start.title")} opened={opened}>
              <ControlStart
                document={document}
                control={control}
                chosen={variables.find((one) => one.name === control.variable)}
                format={format}
                onApply={onChange}
              />
            </Folding>
            <Folding name={FILTERS_SECTION} title={filters("title")} opened={opened}>
              <ControlFilters
                document={document}
                control={control}
                widgets={types}
                datasets={datasets}
                models={models}
                onApply={onChange}
              />
            </Folding>
          </>
        )}
        {editing?.type.panel ? <PanelSections editing={editing} opened={opened} /> : null}
        {editing === null ? null : (
          <TouchSection
            editing={editing}
            types={types}
            datasets={datasets}
            models={models}
            opened={opened}
          />
        )}
        {editing === null ? null : (
          <TouchedRowSection
            editing={editing}
            types={types}
            datasets={datasets}
            models={models}
            opened={opened}
          />
        )}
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

/** On the page or in which area of a container: a tab. Only when there is where to choose from. */
function PlaceField({
  editing: { document, id, widget, types, local, change },
}: {
  editing: Editing;
}) {
  const t = useTranslations("pages.panel");
  const areas = areasFor(document, id, types);
  const now = areaOf(widget);
  if (areas.length === 0) return null;
  const key = ({ widget: container, area }: Area) => `${container} ${area}`;
  const several = new Set(areas.map((one) => one.widget)).size > 1;
  return (
    <PanelSelect
      label={t("place")}
      value={now === null ? "" : key(now)}
      options={[
        { value: "", label: t("placePage") },
        ...areas.map((one) => {
          const container = one.title ?? local(one.type);
          const label =
            one.label === null
              ? container
              : t("placeArea", {
                  container: several ? container : local(one.type),
                  area: one.label,
                });
          return { value: key(one), label };
        }),
      ]}
      onChange={(value) => {
        const next = areas.find((one) => key(one) === value) ?? null;
        change(moveTo(document, id, next, types));
      }}
    />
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
  <div className="flex flex-col gap-3 p-4 md:gap-2 md:py-3">{children}</div>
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
          className="flex min-h-control w-full items-center justify-between gap-2 px-4 py-2 text-left md:py-1 hover:bg-accent hover:text-accent-foreground focus-visible:-outline-offset-2"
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
        <div id={`${id}-body`} className="flex flex-col gap-3 px-4 pt-1 pb-4 md:gap-2 md:pb-3">
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** Which widgets draw the figure that is touched in a row of them (ADR 0423). */
function TouchSection({
  editing: { document, id, change },
  types,
  datasets,
  models,
  opened,
}: {
  editing: Editing;
  types: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  opened: Opened;
}) {
  const t = useTranslations("pages.panel.touch");
  const name = useControlName(types);
  const hints = useId();
  const catalog = { types, datasets, models };
  const targets = touchTargets(document, id, catalog);
  if (targets === null) return null;
  return (
    <Folding name="touch" title={t("title")} opened={opened}>
      {targets.length === 0 ? (
        <p className="text-muted-foreground">{t("none")}</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-muted-foreground">{t("which")}</legend>
          {targets.map((target) => (
            <div key={target.id} className="flex flex-col gap-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={target.on}
                  disabled={target.why !== null}
                  aria-describedby={target.why === null ? undefined : `${hints}-${target.id}`}
                  onChange={(event) =>
                    change(
                      drawTouched(
                        document,
                        id,
                        target.id,
                        event.target.checked,
                        t("variable"),
                        catalog,
                      ),
                    )
                  }
                />
                <span className="min-w-0 break-words">{name(target)}</span>
              </label>
              {target.why === null ? null : (
                <span
                  id={`${hints}-${target.id}`}
                  className="pl-7 text-caption text-muted-foreground"
                >
                  {t(target.why, { figure: target.figure ?? "" })}
                </span>
              )}
            </div>
          ))}
        </fieldset>
      )}
    </Folding>
  );
}

/** Which widgets are filtered by what is touched in this one (ADR 0451). */
function TouchedRowSection({
  editing: { document, id, change },
  types,
  datasets,
  models,
  opened,
}: {
  editing: Editing;
  types: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  opened: Opened;
}) {
  const t = useTranslations("pages.panel.touchRow");
  const filters = useTranslations("pages.filters");
  const name = useControlName(types);
  const locale = useLocale();
  const catalog = { types, datasets, models };
  const fields = touchedFields(document, id, catalog);
  const title = touchName(document, id, catalog);
  const [asked, setAsked] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const field =
    fields.find((one) => one.field === asked) ??
    fields.find((one) => one.variable !== null) ??
    fields[0];
  if (title === null || field === undefined) return null;
  const moved = movedFilters(document, id, field.field, catalog);
  const moving = moved.find((one) => one.on);
  const targets = touchedTargets(document, id, field.field, catalog);
  const apply = (next: DocumentObject | null) => {
    setRejected(next === null);
    if (next !== null) change(next);
  };
  return (
    <Folding name="touch" title={locale.startsWith("es") ? title.es : title.en} opened={opened}>
      {rejected ? (
        <p role="alert" className="text-caption text-danger">
          {filters("rejected")}
        </p>
      ) : null}
      {fields.length < 2 ? null : (
        <PanelSelect
          label={t("by")}
          value={field.field}
          options={fields.map((one) => ({ value: one.field, label: one.label }))}
          onChange={setAsked}
        />
      )}
      {moved.map((one) => (
        <PanelSwitch
          key={one.id}
          label={t("moves", { filter: name(one) })}
          checked={one.on}
          onChange={(on) => apply(moveFilter(document, id, field.field, one.id, on, catalog))}
        />
      ))}
      {moving ? (
        <p className="text-muted-foreground">{t("moving", { filter: name(moving) })}</p>
      ) : targets.length === 0 ? (
        <p className="text-muted-foreground">{t("none")}</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-muted-foreground">
            {t("which", { field: field.label })}
          </legend>
          {targets.map((target) => (
            <Target
              key={target.id}
              target={target}
              name={name(target)}
              comparison={false}
              onChange={(checked, column) => {
                const { id: to } = target;
                apply(filterByTouched(document, id, field.field, to, checked, catalog, column));
              }}
            />
          ))}
        </fieldset>
      )}
    </Folding>
  );
}

/** What an option is worth, by its path: what the conditions of the others look at. */
type Worth = (path: string) => unknown;

/**
 * Whether an option does anything with what the others say and with what it is of: `isNumber`, the
 * column it is of holds numbers or not; absent, it is of none.
 */
const doesSomething = (
  { when, filled, ofNumbers }: EditorPanelField | EditorPanelOption,
  { widget }: Editing,
  worth: Worth,
  isNumber?: boolean,
): boolean => {
  const of = isNumber === undefined ? undefined : isNumber ? "numbers" : "names";
  const fieldsIn = (slot: string) => fieldsOf(widget, slot).length;
  const about = { compared: isCompared(widget), of, fieldsIn } as const;
  return (
    (!filled || isFilled(filled, fieldsIn)) &&
    (ofNumbers !== true || isNumber !== false) &&
    when.every((condition) => conditionHolds(condition, worth, about))
  );
};

/** Whether a value of an option draws something here: the shape it needs is there or can be asked. */
const isDrawn = (
  { needs = {} }: EditorPanelField | EditorPanelOption,
  value: string,
  { widget, type }: Editing,
): boolean => {
  const needed = Object.hasOwn(needs, value) ? needs[value] : undefined;
  return needed === undefined || canBring(widget, type.panel, needed);
};

/** What each loose option is worth: one that cannot be turned on here is off, whatever it says. */
const worthOfAll =
  (editing: Editing): Worth =>
  (path) => {
    const { widget, type } = editing;
    const worth = worthOf(widget, type.panel, path);
    if (worth !== true) return worth;
    const options = type.panel?.sections.flatMap((one) => one.options) ?? [];
    const option = options.find((one) => one.option === path);
    return option === undefined || isDrawn(option, "true", editing);
  };

const isShown = (editing: Editing, option: EditorPanelOption) =>
  (option.control.kind !== "boolean" || isDrawn(option, "true", editing)) &&
  doesSomething(option, editing, worthOfAll(editing));

function PanelSections({ editing, opened }: { editing: Editing; opened: Opened }) {
  const { type, widget, dataset, model, local } = editing;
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
      {!(type.data?.compare === true && (dataset !== null || model !== null)) &&
      !(type.data?.before !== undefined && model !== null) &&
      (model?.sets ?? []).length === 0 ? null : (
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
const FILTERS_SECTION = "filters";
const START_SECTION = "start";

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
  const [open, setOpen] = useState<number | null>(null);
  const body = useId();
  const names = useFieldNames(editing);
  const slot = type.data?.slots.find((one) => one.name === series.slot);
  if (slot === undefined) return null;
  const fields = fieldsOf(widget, slot.name);
  const said = names(fields);
  const movable = canMoveSeries(widget, series);
  const first = firstPlace(widget, series);
  const loose = series.options.filter(({ control }) => control.kind === "values");
  const lists = series.options.filter(({ control }) => control.kind === "items");
  const rows = (
    <ul className="divide-y rounded-theme border">
      {fields.map((field, index) => {
        const { name, detail } = said[index] ?? { name: "", detail: null };
        const isOpen = open === index;
        const values = loose.map((option) => ({
          option,
          value:
            option.control.kind === "values"
              ? placeValue(widget, option.option, index, option.control.item)
              : null,
        }));
        const worth: Worth = (path) => {
          const beside = values.find((one) => one.option.option === path);
          return beside ? beside.value : worthOfAll(editing)(path);
        };
        const holds = (condition: EditorCondition) =>
          conditionHolds(condition, worth, {
            compared: isCompared(widget),
            fieldsIn: (slot) => fieldsOf(widget, slot).length,
          });
        const applies = ({ when, filled }: EditorPanelOption) =>
          when.every(holds) &&
          (!filled || isFilled(filled, (slot) => fieldsOf(widget, slot).length));
        const isGray = ({ gray }: EditorPanelOption) =>
          gray === "always" || (gray !== null && holds(gray));
        // The name a person gave is a text; what they left empty is that of its column.
        const own = [
          ...values.flatMap(({ option, value }) =>
            option.control.kind === "values" && option.control.item.kind === "text" ? [value] : [],
          ),
          ...lists.map((option) => {
            const text = option.fields.find(({ control }) => control.kind === "text");
            return text && placeItem(widget, option.option, index)[text.key];
          }),
        ].find((value) => typeof value === "string" && value !== "");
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
              <div id={`${body}-${index}`} className="flex flex-col gap-3 px-3 pt-1 pb-3 md:gap-2">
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
                {lists.map((option) => (
                  <PlacedFields
                    key={option.option}
                    editing={editing}
                    option={option}
                    index={index}
                    placeholder={name}
                    isNumber={isNumberField(field, slot, editing)}
                    around={worth}
                  />
                ))}
                {movable ? (
                  // Apart from what is inside of it: a rule has its own.
                  <div className={lists.length === 0 ? "" : "border-t pt-3"}>
                    <MoveButtons
                      canMove={(step) => index + step >= 0 && index + step < fields.length}
                      onMove={(step) => {
                        setOpen(index + step);
                        change(moveSeries(document, id, series, index, index + step));
                      }}
                    />
                  </div>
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
      className="flex min-h-touch w-full items-center gap-2 px-3 py-1.5 text-left md:min-h-control hover:bg-accent hover:text-accent-foreground focus-visible:-outline-offset-2"
      onClick={onClick}
    >
      {mark}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-emphasis">{title}</span>
        {detail === null ? null : (
          <span className="max-w-1/2 shrink-0 truncate text-caption text-muted-foreground">
            {detail}
          </span>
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

/** What a comparison is called in a list: one of the usual ones, or the control that says it. */
const FIXED = ["previous_period", "previous_year"] as const;
const SHIFT_UNIT_NAMES = ["day", "week", "month", "year"] as const;
const SHIFT_AMOUNT = {
  kind: "number",
  required: true,
  integer: true,
  nullable: false,
  minimum: 1,
  maximum: MAX_SHIFT,
  fallback: null,
} as const;

/** The controls of the page that say something of that kind, with the name whoever reads sees. */
function sayingControls(document: DocumentObject, kind: "comparison" | "set" | "days") {
  const variables = isDict(document.variables) ? document.variables : {};
  const says = ({ kind: own, variable }: FilterControl) => {
    const declared = variables[variable];
    return kind === "days" ? isDict(declared) && declared.type === "date_range" : own === kind;
  };
  return filterControls(document)
    .filter(says)
    .map(({ variable, title }) => {
      const declared = variables[variable];
      const label = isDict(declared) && typeof declared.label === "string" ? declared.label : null;
      return { name: variable, label: title ?? label ?? variable };
    });
}

/** Of one source or the other: what it is compared with, and which set of its model it looks at. */
function ComparisonFields({ editing }: { editing: Editing }) {
  const { type, widget, dataset, model } = editing;
  const t = useTranslations("pages.panel");
  const period = comparedPeriod(type, widget, dataset);
  const missing = model === null ? null : missingInModel(widget, model);
  const compares = type.data?.compare === true;
  return (
    <>
      {!compares ? null : dataset !== null && period === null ? (
        <p className="text-caption text-muted-foreground">{t("noPeriod")}</p>
      ) : missing === "date" ? (
        <p className="text-caption text-muted-foreground">{t("noDate")}</p>
      ) : (
        <Comparing editing={editing} period={period} waits={missing === "filter"} />
      )}
      {type.data?.before === undefined || model === null || missing === "date" ? null : (
        <LookingBack editing={editing} starting={type.data.before} />
      )}
      {(model?.sets ?? []).length === 0 ? null : (
        <>
          <Within editing={editing} />
          <WhoIsIn editing={editing} />
        </>
      )}
    </>
  );
}

/** How far back it also looks, before the period chosen (ADR 0457). */
function LookingBack({ editing, starting }: { editing: Editing; starting: number }) {
  const { document, id, widget, numbers, change } = editing;
  const t = useTranslations("pages.panel");
  const before = lookBackOf(widget);
  const set = (next: LookBack | null) => change(setLookBack(document, id, next));
  return (
    <>
      <PanelSwitch
        label={t("lookBack")}
        checked={before !== null}
        onChange={(on) => set(on ? { amount: starting } : null)}
      />
      {before === null ? null : (
        <div className="grid grid-cols-2 gap-2">
          <PanelNumber
            label={t("howFarBack")}
            value={before.amount}
            control={SHIFT_AMOUNT}
            numbers={numbers}
            onChange={(amount) => {
              if (amount !== null) set({ ...before, amount });
            }}
          />
          <PanelSelect
            label={t("shiftUnit")}
            value={before.unit ?? ""}
            options={[
              { value: "", label: t("asItIsCut") },
              ...LOOK_BACK_UNITS.map((unit) => ({
                value: unit,
                label: t(`shiftUnits.${unit}`, { amount: before.amount }),
              })),
            ]}
            onChange={(value) => {
              const unit = LOOK_BACK_UNITS.find((one) => one === value);
              set({ amount: before.amount, ...(unit === undefined ? {} : { unit }) });
            }}
          />
        </div>
      )}
    </>
  );
}

/** The other period something is looked at in, as it is chosen: a usual one, a shift, or what a control says. */
function AgainstFields({
  editing,
  label,
  against,
  none,
  onChange,
  children,
}: {
  editing: Editing;
  label: string;
  against: Against | "other" | null;
  /** What choosing none means; without it, one is always chosen. */
  none?: string;
  onChange: (against: Against | null) => void;
  /** What goes after the period and only with it. */
  children?: ReactNode;
}) {
  const { document, numbers } = editing;
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  const controls = sayingControls(document, "comparison");
  const shift =
    against !== null && against !== "other" && against.kind === "shift" ? against : null;
  const chosen =
    against === null
      ? ""
      : against === "other"
        ? "other"
        : against.kind === "variable"
          ? `variable:${against.name}`
          : against.kind;
  const choose = (value: string) => {
    const fixed = FIXED.find((one) => one === value);
    const control = controls.find(({ name }) => `variable:${name}` === value);
    if (value === "") onChange(null);
    else if (fixed !== undefined) onChange({ kind: fixed });
    else if (value === "shift") onChange(STARTING_SHIFT);
    else if (control !== undefined) onChange({ kind: "variable", name: control.name });
  };
  const options = [
    ...(none === undefined ? [] : [{ value: "", label: none }]),
    ...FIXED.map((kind) => ({ value: kind, label: gallery(`comparison.${kind}`) })),
    { value: "shift", label: t("shift") },
    ...controls.map(({ name, label: control }) => ({
      value: `variable:${name}`,
      label: t("whatControlSays", { name: control }),
    })),
  ];
  return (
    <>
      <PanelSelect
        label={label}
        value={chosen}
        options={[
          ...(options.some((one) => one.value === chosen)
            ? []
            : [{ value: chosen, label: t("otherComparison") }]),
          ...options,
        ]}
        onChange={choose}
      />
      {shift === null ? null : (
        <div className="grid grid-cols-2 gap-2">
          <PanelNumber
            label={t("howLong")}
            value={shift.amount}
            control={SHIFT_AMOUNT}
            numbers={numbers}
            onChange={(amount) => {
              if (amount !== null) onChange({ ...shift, amount });
            }}
          />
          <PanelSelect
            label={t("shiftUnit")}
            value={shift.unit}
            options={SHIFT_UNIT_NAMES.map((unit) => ({
              value: unit,
              label: t(`shiftUnits.${unit}`, { amount: shift.amount }),
            }))}
            onChange={(unit) => onChange({ ...shift, unit: unit as typeof shift.unit })}
          />
        </div>
      )}
      {against === null ? null : children}
    </>
  );
}

function Comparing({
  editing,
  period,
  waits,
}: {
  editing: Editing;
  /** Which parameter of its dataset moves; `null`, of a model: its date. */
  period: string | null;
  /** Nothing of the page says which period is looked at yet. */
  waits: boolean;
}) {
  const { document, id, type, widget, dataset, model, change } = editing;
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  const against = againstOf(widget);
  // Who is in its sets stays as the rest of the page shows it, also when it is no longer compared.
  const compare = (next: typeof document) => change(settleSets(next, id, model));
  const set = (next: Against | null, range = period ?? undefined) =>
    compare(setComparison(document, id, dataset, next, range));
  const periods = dataset === null ? [] : periodParameters(dataset);
  return (
    <>
      <PanelSwitch
        label={t("compare")}
        checked={against !== null}
        onChange={(on) =>
          on ? compare(turnComparisonOn(document, id, dataset, period ?? undefined)) : set(null)
        }
      />
      {against === null ? null : (
        <>
          {waits ? <p className="text-caption text-muted-foreground">{t("noFilter")}</p> : null}
          <AgainstFields
            editing={editing}
            label={t("against")}
            against={against}
            onChange={(next) => set(next)}
          />
          {periods.length > 1 && against !== "other" && period !== null ? (
            <PanelSelect
              label={gallery("comparePeriod")}
              value={period}
              options={periods.map((one) => ({ value: one.name, label: one.label ?? one.name }))}
              onChange={(range) => set(against, range)}
            />
          ) : null}
          <PanelSwitch
            label={t("samePoint")}
            checked={stopsAtSamePoint(widget)}
            onChange={(on) => compare(setSamePoint(document, id, on))}
          />
          {type.panel?.compare.map((option) => (
            <OptionField key={option.option} editing={editing} option={option} />
          ))}
        </>
      )}
    </>
  );
}

/**
 * In which periods its sets are looked at (ADR 0467): in its days and in the ones it is compared with or,
 * to speak of the same ones as the rest of the page, in others.
 */
function WhoIsIn({ editing }: { editing: Editing }) {
  const { document, id, widget, model, change } = editing;
  const t = useTranslations("pages.panel");
  if (model === null || !looksAtSets(widget?.modelData, model)) return null;
  if (missingInModel(widget, model) === "date") return null;
  const followed = daysFollowed(widget?.modelData, model);
  const during = setsDuringOf(widget);
  // Its own days are already those of that control: there is nothing to choose between them.
  const days = sayingControls(document, "days").filter(({ name }) => name !== followed);
  return (
    <>
      {days.length === 0 && during === null ? null : (
        <PanelSelect
          label={t("setsDuring")}
          value={during ?? ""}
          options={[
            ...(during === null || days.some(({ name }) => name === during)
              ? []
              : [{ value: during, label: t("otherComparison") }]),
            {
              value: "",
              label: t(
                missingInModel(widget, model) === "filter" ? "setsDuringAll" : "setsDuringOwn",
              ),
            },
            ...days.map(({ name, label }) => ({
              value: name,
              label: t("whatControlSays", { name: label }),
            })),
          ]}
          onChange={(name) => change(setSetsDuring(document, id, name === "" ? null : name))}
        />
      )}
      <AgainstFields
        editing={editing}
        label={t("setsPeriod")}
        against={setsAgainstOf(widget)}
        none={t(
          periodAgainst(isDict(widget?.modelData) ? widget.modelData.compare : undefined) === null
            ? "setsPeriodNone"
            : "setsPeriodSame",
        )}
        onChange={(next) => change(setSetsAgainst(document, id, next))}
      >
        <PanelSwitch
          label={t("setsSamePoint")}
          checked={setsStopAtSamePoint(widget)}
          onChange={(on) => change(setSetsSamePoint(document, id, on))}
        />
      </AgainstFields>
    </>
  );
}

/** Which set of its model the widget looks at, or the control that says it (ADR 0430). */
function Within({ editing }: { editing: Editing }) {
  const { document, id, widget, model, change } = editing;
  const t = useTranslations("pages.panel");
  const within = withinOf(widget);
  const offered = [
    ...(model?.sets ?? []).map(({ name, label }) => ({ kind: "value" as const, name, label })),
    ...sayingControls(document, "set").map(({ name, label }) => ({
      kind: "variable" as const,
      name,
      label: t("whatControlSays", { name: label }),
    })),
  ];
  const key = (one: WithinSet) => `${one.kind}:${one.name}`;
  const chosen = within === null ? "" : within === "other" ? "other" : key(within);
  return (
    <PanelSelect
      label={t("within")}
      value={chosen}
      options={[
        ...(chosen === "" || offered.some((one) => key(one) === chosen)
          ? []
          : [{ value: chosen, label: t("otherComparison") }]),
        { value: "", label: t("withinAll") },
        ...offered.map((one) => ({ value: key(one), label: one.label })),
      ]}
      onChange={(value) => {
        const next = offered.find((one) => key(one) === value);
        if (value !== "" && next === undefined) return;
        change(setWithin(document, id, next ? { kind: next.kind, name: next.name } : null, model));
      }}
    />
  );
}

// ── The options ────────────────────────────────────────────────────────────────────────

function OptionField({ editing, option }: { editing: Editing; option: EditorPanelOption }) {
  const { document, id, widget, numbers, local, change } = editing;
  const t = useTranslations("pages.panel");
  const names = useFieldNames(editing);
  const { control } = option;
  if (control.kind === "values") return null;
  if (control.kind === "items") return <ItemsField editing={editing} option={option} />;
  if (!isShown(editing, option)) return null;
  if (control.kind === "set") {
    const given = optionOf(widget, option.option);
    return (
      <PanelPicks
        label={local(option.label)}
        values={control.values}
        chosen={
          Array.isArray(given)
            ? control.values.filter((value) => given.includes(value))
            : control.fallback
        }
        minimum={control.minimum}
        maximum={control.maximum}
        names={(value) => {
          const name = option.valueLabels[value];
          return name ? local(name) : value;
        }}
        onChange={(chosen) =>
          change(setOption(document, id, option.option, chosen, control.fallback))
        }
      />
    );
  }
  if (option.names) {
    return (
      <PlaceSelect
        label={local(option.label)}
        value={optionOf(widget, option.option) ?? null}
        fields={names(fieldsOf(widget, option.names))}
        none={option.empty ? local(option.empty) : t("none")}
        onChange={(place) => change(setOption(document, id, option.option, place, null))}
      />
    );
  }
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

/** One of the fields of a slot, by its place. */
function PlaceSelect({
  label,
  value,
  fields,
  none,
  onChange,
}: {
  label: string;
  value: unknown;
  fields: readonly { readonly name: string }[];
  /** What it says while it names none; `null`, it always names one. */
  none: string | null;
  onChange: (place: number | null) => void;
}) {
  return (
    <PanelSelect
      label={label}
      value={value === null ? "" : String(value)}
      options={[
        ...(none === null ? [] : [{ value: "", label: none }]),
        ...fields.map(({ name }, place) => ({ value: String(place), label: name })),
      ]}
      onChange={(place) => onChange(place === "" ? null : Number(place))}
    />
  );
}

/** What would name a field of a slot that has none yet: where to put the first one. */
function NoneToName({ label, slot }: { label: string; slot: string }) {
  const t = useTranslations("pages.panel");
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-muted-foreground">{label}</span>
      <p>{t("addFirst", { slot })}</p>
    </div>
  );
}

/** What is left without a value of its own has to be filled in for the item to be drawn. */
const lacking = (fields: readonly EditorPanelField[], item: Dict) =>
  fields.filter(
    ({ key, control }) => control.required && (item[key] === undefined || item[key] === ""),
  );

/** What one of a list is called in it: the name it was given or, without one, what it is. */
function titleOf(
  fields: readonly EditorPanelField[],
  item: Dict,
  local: Local,
  written: (value: number) => string,
) {
  const worth = (field: EditorPanelField | undefined) =>
    field === undefined ? "" : String(item[field.key] ?? field.control.fallback ?? "").trim();
  const kind = fields.find(({ control }) => control.kind === "choice");
  const label = kind?.valueLabels[worth(kind)];
  // «From» says nothing without from where.
  const figure = fields.find(({ control }) => control.kind === "number" && control.required);
  const value = figure && item[figure.key];
  const what = [
    label ? local(label) : worth(kind),
    ...(typeof value === "number" ? [written(value)] : []),
  ].join(" ");
  const own = worth(fields.find(({ control, slot }) => control.kind === "text" && slot === null));
  return own === "" ? { title: what, detail: null } : { title: own, detail: what };
}

/** What is being written of an item, and the item of the document it comes from (`null`: a new one). */
interface ItemDraft {
  readonly base: string | null;
  readonly item: Dict;
}

/**
 * What is set of one field of a list, when it is several values: a column of a table with its name,
 * its format and how it is drawn. What is a list in turn (its rules) goes under the rest.
 */
function PlacedFields({
  editing,
  option,
  index,
  placeholder,
  isNumber,
  around,
}: {
  editing: Editing;
  option: EditorPanelOption;
  index: number;
  /** What it is called without a name of its own. */
  placeholder: string;
  isNumber: boolean;
  around: Worth;
}) {
  const { document, id, widget, local, change } = editing;
  const item = placeItem(widget, option.option, index);
  const set = (key: string, value: unknown, fallback: unknown) =>
    change(
      setPlaceItem(document, id, option.option, index, key, value, fallback),
      `${option.option}:${index}:${key}`,
    );
  const worth = worthInside(option.option, option, item, around);
  return (
    <>
      <FieldsGrid
        editing={editing}
        fields={option.fields}
        item={item}
        worth={worth}
        isNumber={isNumber}
        placeholder={placeholder}
        onChange={(key, value, control) => set(key, value, control.fallback)}
      />
      {(option.lists ?? []).map((list) => {
        if (list.control.kind !== "items" || !doesSomething(list, editing, worth, isNumber)) {
          return null;
        }
        const { fallback } = list.control;
        const given = item[list.option] ?? fallback;
        return (
          <div key={list.option} className="flex flex-col gap-2">
            <span className="text-caption text-muted-foreground">{local(list.label)}</span>
            <ItemsList
              editing={editing}
              option={list}
              path={`${option.option}.*.${list.option}`}
              around={worth}
              items={Array.isArray(given) ? given.filter(isDict) : []}
              onStore={(next) => set(list.option, next, fallback)}
            />
          </div>
        );
      })}
    </>
  );
}

function ItemsField({ editing, option }: { editing: Editing; option: EditorPanelOption }) {
  const { document, id, widget, change } = editing;
  if (option.control.kind !== "items") return null;
  const { fallback, identity } = option.control;
  const given = optionOf(widget, option.option) ?? fallback;
  return (
    <ItemsList
      editing={editing}
      option={option}
      path={option.option}
      around={worthOfAll(editing)}
      items={Array.isArray(given) ? given.filter(isDict) : []}
      onStore={(next, about) => {
        const items = identity === undefined ? next : identified(next, identity, option.option);
        change(
          option.areas
            ? setAreas(document, id, items, editing.types)
            : setOption(document, id, option.option, items, fallback),
          about,
        );
      }}
    />
  );
}

/**
 * A list where each one has several values. What is still incomplete stays here, without going to
 * the document: half a band cannot be drawn, and it would leave the whole page without drawing.
 */
function ItemsList({
  editing,
  option,
  path,
  around,
  items,
  onStore: store,
}: {
  editing: Editing;
  option: EditorPanelOption;
  /** Where the list is among the options: `views`, `columns.*.rules`. */
  path: string;
  /** What is worth everything it is inside of. */
  around: Worth;
  items: readonly Dict[];
  onStore: (next: readonly Dict[], about?: string) => void;
}) {
  const { local } = editing;
  const t = useTranslations("pages.panel");
  const format = useAppFormat();
  /** By the place in the list; that of a new one goes after the last. */
  const [drafts, setDrafts] = useState<Readonly<Record<number, ItemDraft>>>({});
  const [open, setOpen] = useState<number | null>(null);
  const body = useId();
  if (option.control.kind !== "items") return null;
  const { maximum } = option.control;
  const { fields } = option;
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
  /** What of an item is seen: one that is not drawn does not name it either. */
  const said = (item: Dict) => {
    const worth = worthInside(path, option, item, around);
    return fields.filter((field) => doesSomething(field, editing, worth));
  };
  const fieldsAt = (item: Dict, index: number) => {
    const missing = lacking(fields, item);
    return (
      <ItemFields
        // The place in the list is the identity of the item: two may say the same.
        key={index}
        editing={editing}
        option={option}
        item={item}
        worth={worthInside(path, option, item, around)}
        note={
          missing.length === 0
            ? null
            : t("incomplete", { fields: missing.map((one) => local(one.label)).join(", ") })
        }
        onChange={(next, key) => write(index, next, key)}
        canMove={(step) => settled(index) && settled(index + step)}
        onMove={option.ordered ? (step) => move(index, index + step) : null}
        // A container always has an area.
        onRemove={option.areas && items.length < 2 && index === 0 ? null : () => remove(index)}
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
                {...titleOf(said(item), item, local, format.number)}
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
  worth,
  note,
  onChange,
  canMove,
  onMove,
  onRemove,
}: {
  editing: Editing;
  option: EditorPanelOption;
  item: Dict;
  worth: Worth;
  note: string | null;
  onChange: (item: Dict, key: string) => void;
  canMove: (step: Step) => boolean;
  /** `null`: the order of the list is not seen. */
  onMove: ((step: Step) => void) | null;
  /** `null`: it cannot be without it. */
  onRemove: (() => void) | null;
}) {
  const { local } = editing;
  const t = useTranslations("pages.panel");
  return (
    <fieldset
      className={`flex min-w-0 flex-col gap-3 ${option.ordered ? "px-3 pt-1 pb-3" : "rounded-theme border p-2"}`}
    >
      <legend className="sr-only">{local(option.label)}</legend>
      <FieldsGrid
        editing={editing}
        fields={option.fields}
        item={item}
        worth={worth}
        onChange={(key, value) => onChange({ ...item, [key]: value }, key)}
      />
      {note === null ? null : (
        <p role="status" className="text-caption text-muted-foreground">
          {note}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 text-caption">
        {onMove === null ? null : <MoveButtons canMove={canMove} onMove={onMove} />}
        {onRemove === null ? null : (
          <button
            type="button"
            className="min-h-control font-emphasis text-danger underline-offset-4 hover:underline md:min-h-6"
            onClick={onRemove}
          >
            {t("remove")}
          </button>
        )}
      </div>
    </fieldset>
  );
}

const worthIn = (item: Dict, { key, control }: EditorPanelField): unknown =>
  item[key] ?? control.fallback;

/** What is worth what an item of that list says and, of the rest, what is worth around it. */
const worthInside =
  (list: string, { fields, lists = [] }: EditorPanelOption, item: Dict, around: Worth): Worth =>
  (path) => {
    const own = fields.find(({ key }) => path === `${list}.*.${key}`);
    if (own !== undefined) return worthIn(item, own);
    const inner = lists.find((one) => path === `${list}.*.${one.option}`);
    return inner === undefined ? around(path) : (item[inner.option] ?? []);
  };

/** From how many letters the longest value of a closed list does not fit in half the width. */
const HALF_LETTERS = 14;

/** The values of an item, each with its control, in two columns. */
function FieldsGrid({
  editing,
  fields,
  item,
  worth: worthAt,
  isNumber,
  placeholder,
  onChange,
}: {
  editing: Editing;
  fields: readonly EditorPanelField[];
  item: Dict;
  worth: Worth;
  /** What it is of is a number: what only says something of numbers is offered. */
  isNumber?: boolean;
  /** What it is called without a name of its own. */
  placeholder?: string;
  onChange: (key: string, value: unknown, control: PanelValueControl) => void;
}) {
  const { type, widget, dataset, choice, numbers, local } = editing;
  const t = useTranslations("pages.panel");
  const names = useFieldNames(editing);
  const lists = type.panel?.series ?? [];
  const slotCalled = (name: string) => {
    const slot = type.data?.slots.find((one) => one.name === name);
    return slot === undefined ? name : shortName(local(slot.label));
  };
  const shown = fields.filter((field) => doesSomething(field, editing, worthAt, isNumber));
  /** The values that say something here; the one it has is always there. */
  const offered = (field: EditorPanelField): PanelValueControl => {
    const { control, ofNumbers } = field;
    if (control.kind !== "choice") return control;
    const has = worthIn(item, field);
    return {
      ...control,
      values: control.values.filter((value) => {
        if (value === has) return true;
        if (isNumber === false && Array.isArray(ofNumbers) && ofNumbers.includes(value))
          return false;
        return isDrawn(field, value, editing);
      }),
    };
  };
  // The text that names it and a yes or no take the whole width, and so do the colors, what is drawn
  // as buttons and what would be cut; the rest goes in pairs, and the one that is left without a pair
  // takes it too.
  const isWide = (field: EditorPanelField) => {
    const { slot, names: named, valueLabels, empty } = field;
    const control = offered(field);
    if (control.kind === "boolean" || (control.kind === "text" && slot === null)) return true;
    if (named != null && fieldsOf(widget, named).length === 0) return true;
    if (control.kind !== "choice") return false;
    const nameOf = (value: string) => {
      const name = valueLabels[value];
      return name ? local(name) : value;
    };
    return (
      isPalette(control.values) ||
      areTogether(choiceOptions(control, nameOf, empty ? local(empty) : t("automatic"))) ||
      Object.values(valueLabels).some((one) => local(one).length >= HALF_LETTERS)
    );
  };
  let half = false;
  const wide = shown.map((field, at) => {
    if (isWide(field)) {
      half = false;
      return true;
    }
    const next = shown[at + 1];
    const alone = !half && (next === undefined || isWide(next));
    half = !half && !alone;
    return alone;
  });
  return (
    <div className="grid grid-cols-2 gap-x-2 gap-y-3 md:gap-y-2">
      {shown.map((field, at) => {
        const set = (value: unknown) => onChange(field.key, value, field.control);
        const label = local(field.label);
        const worth = worthIn(item, field);
        const places = field.place
          ? lists.flatMap(({ slot }) => names(fieldsOf(widget, slot)))
          : field.names
            ? names(fieldsOf(widget, field.names))
            : null;
        const optional = field.control.kind === "number" && field.control.nullable;
        return (
          <div key={field.key} className={wide[at] ? "col-span-2" : "min-w-0"}>
            {field.names && places?.length === 0 ? (
              <NoneToName label={label} slot={slotCalled(field.names)} />
            ) : places !== null && places.length > 0 ? (
              <PlaceSelect
                label={label}
                value={worth ?? null}
                fields={places}
                none={
                  optional || worth === null || worth === undefined
                    ? field.empty
                      ? local(field.empty)
                      : t("none")
                    : null
                }
                onChange={set}
              />
            ) : field.slot !== null ? (
              <PanelText
                label={label}
                type={axisIsDate(widget, field.slot, dataset, choice, type) ? "date" : "text"}
                value={String(worth ?? "")}
                onChange={set}
              />
            ) : (
              <PanelValue
                label={label}
                control={offered(field)}
                value={field.control.required ? item[field.key] : worth}
                valueLabels={field.valueLabels}
                placeholder={
                  field.empty
                    ? local(field.empty)
                    : field.control.kind === "text"
                      ? placeholder
                      : undefined
                }
                numbers={numbers}
                local={local}
                onChange={set}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Whether what a place has is a number: a figure, or a column of them. */
function isNumberField(field: BoundField, slot: EditorSlot, { dataset, choice }: Editing): boolean {
  const numeric = (type: string | undefined) =>
    type === "integer" || type === "decimal" || type === "float";
  if (field.kind === "model") {
    const chosen = choice?.model.fields.find((one) => one.name === field.name);
    return chosen === undefined || numeric(chosen.type);
  }
  if (field.kind === "fixed") return slot.roles.includes("measure");
  const column = dataset?.columns.find((one) => one.name === field.column);
  // To count is a number whatever is counted; the earliest date is a date.
  return field.agg === "count" || field.agg === "count_distinct" || numeric(column?.type);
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
