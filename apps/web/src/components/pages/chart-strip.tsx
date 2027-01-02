"use client";

/**
 * What the chosen chart shows, over the page (ADR 0388): its type and each of its places with the
 * data it has. A place is filled from the list beside it, by touching or by dragging. It is one line
 * of a constant height: choosing a chart does not move the page.
 */
import type { OwnColumn } from "@mixto/core";
import type { WrittenNumbers } from "@mixto/core/format";
import { iconButtonClass, Popover } from "@mixto/ui";
import {
  Calculator,
  ChevronDown,
  Ellipsis,
  History,
  type LucideIcon,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { buttonPrimary } from "@/components/forms/classes";
import { DataGlyph } from "@/components/workbench/data-glyph";
import {
  type BoundField,
  fieldsOf,
  isGrouped,
  levelIn,
  modelChoiceOf,
  removeField,
  setField,
  setModelField,
} from "@/lib/page-editor/edit-widget";
import { type Aggregation, aggregationsFor, parameterInput } from "@/lib/page-editor/insert-widget";
import type { EditorModelField, EditorSlot, EditorWidgetType } from "@/lib/page-editor/model";
import { levelsFor, rawFits } from "@/lib/page-editor/model-slots";
import { type LooseUse, usedAs } from "@/lib/page-editor/own-columns";
import {
  type Datum,
  putField,
  removalBlock,
  roomIn,
  typesFor,
  usesIn,
} from "@/lib/page-editor/place-field";
import { takeFocus } from "@/lib/take-focus";
import { type DataDesk, type DeskChart, nameOfDatum } from "./data-desk";
import { DatumOrigin } from "./datum-card";
import { sourcesIn, useFieldDetail, useFieldNames } from "./field-names";
import { PanelSelect } from "./panel-fields";
import { typeIcon } from "./type-look";
import { ParameterField } from "./widget-gallery";

/** What opens at the right of the page. */
export type SideTool = "look" | "gallery" | "formulas" | "versions";

type ChartWithType = DeskChart & { readonly type: EditorWidgetType };

const strong = (chunks: ReactNode) => <b className="font-strong text-foreground">{chunks}</b>;
const chip =
  "inline-flex h-9 max-w-56 shrink-0 items-center gap-1.5 rounded-theme border bg-surface px-2 text-support text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground md:h-7";
const dashed =
  "inline-flex h-9 shrink-0 items-center gap-1 rounded-theme border border-dashed border-border-strong px-2 text-support text-muted-foreground motion-colors hover:bg-accent hover:text-accent-foreground md:h-7";
const tool =
  "inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme px-2.5 text-support font-emphasis motion-colors hover:bg-accent hover:text-accent-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground max-lg:w-control max-lg:justify-center max-lg:px-0";

export function ChartStrip({
  desk,
  numbers,
  tools,
  open,
  proposing,
  onTool,
  onList,
}: {
  desk: DataDesk;
  /** The page is empty and shows charts to start with. */
  proposing: boolean;
  /** The numbers as the workspace writes them. */
  numbers: WrittenNumbers;
  /** What can be opened at the right with no chart chosen. */
  tools: readonly Exclude<SideTool, "look">[];
  open: SideTool | null;
  onTool: (tool: SideTool | null) => void;
  /** Where the list is not in sight, it comes up. */
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const side = useTranslations("pages.side");
  const { chart, starting } = desk;
  const bar = useRef<HTMLElement>(null);
  // Whoever chooses a chart with the keyboard goes on from here.
  const id = chart?.id ?? null;
  useEffect(() => {
    if (id !== null) takeFocus(bar.current);
  }, [id]);
  const ICONS: Readonly<Record<string, LucideIcon>> = { formulas: Calculator, versions: History };
  return (
    <section
      ref={bar}
      tabIndex={-1}
      aria-label={chart === null ? side("label") : t("label", { name: chart.name })}
      className="sticky top-(--mx-sticky-top) layer-sticky flex h-14 min-w-0 md:h-10 items-center gap-2 border-b bg-background px-3 text-body outline-none"
    >
      {/* `relative`: what is only heard goes inside what scrolls, and does not widen the screen. */}
      <div className="relative flex h-full min-w-0 flex-1 items-center gap-4 overflow-x-auto overscroll-x-contain pr-6 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] [scrollbar-width:none]">
        {starting !== null ? (
          <Starting desk={desk} datum={starting} numbers={numbers} />
        ) : chart === null ? (
          <p className="truncate text-muted-foreground max-md:whitespace-normal max-md:text-caption">
            {t(proposing ? "hintStart" : isEmpty(desk) ? "hintEmpty" : "hint")}
          </p>
        ) : chart.type === null ? (
          <p className="truncate text-muted-foreground">{chart.name}</p>
        ) : (
          <Shown desk={desk} chart={{ ...chart, type: chart.type }} onList={onList} />
        )}
      </div>
      {starting !== null ? (
        <button
          type="button"
          className={tool.replace(/max-lg:\S+/g, "")}
          onClick={desk.cancelStart}
        >
          {t("cancel")}
        </button>
      ) : chart === null ? (
        <div className="flex shrink-0 items-center">
          {tools.map((one) => {
            const Icon = ICONS[one] ?? Plus;
            const name = one === "gallery" ? t("newChart") : side(one);
            return (
              <button
                key={one}
                type="button"
                aria-pressed={open === one}
                title={name}
                className={tool}
                onClick={() => onTool(open === one ? null : one)}
              >
                <Icon aria-hidden className="size-4" />
                <span className="max-lg:sr-only">{name}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-pressed={open === "look"}
            title={t("look")}
            className={tool}
            onClick={() => onTool(open === "look" ? null : "look")}
          >
            <SlidersHorizontal aria-hidden className="size-4" />
            <span className="max-lg:sr-only">{t("look")}</span>
          </button>
          <button
            type="button"
            title={t("removeChart")}
            className={tool}
            onClick={() => {
              desk.removeChosen();
              // What was chosen is no longer there: whoever uses the keyboard goes on from the bar.
              bar.current?.focus({ preventScroll: true });
            }}
          >
            <Trash2 aria-hidden className="size-4" />
            <span className="sr-only">{t("removeChart")}</span>
          </button>
          <button
            type="button"
            className="inline-flex h-control shrink-0 items-center rounded-theme border bg-surface px-3 text-support font-emphasis text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground"
            onClick={() => desk.choose(null)}
          >
            {t("done")}
          </button>
        </div>
      )}
    </section>
  );
}

export const isEmpty = ({ document }: DataDesk) =>
  !Array.isArray(document?.widgets) || document.widgets.length === 0;

// ── A chart that is about to start ─────────────────────────────────────────────────────

function Starting({
  desk,
  datum,
  numbers,
}: {
  desk: DataDesk;
  datum: Datum;
  numbers: WrittenNumbers;
}) {
  const t = useTranslations("pages.strip");
  const { chart, types, local } = desk;
  const offered = useMemo(() => typesFor(types, datum), [types, datum]);
  const asked = desk.asksFor(datum);
  const [asking, setAsking] = useState<string | null>(null);
  const [written, setWritten] = useState<Readonly<Record<string, string>>>({});
  const values = Object.fromEntries(
    asked.map((one) => [one.name, parameterInput(one, written[one.name] ?? "", numbers)]),
  );
  const name = nameOfDatum(datum);
  return (
    <>
      <p className="shrink-0 whitespace-nowrap text-muted-foreground max-md:max-w-40 max-md:truncate">
        {chart === null
          ? t.rich("start", { b: strong, name })
          : t.rich("startElse", { b: strong, name, chart: chart.name })}
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        {offered.map((type) => {
          const Icon = typeIcon(type);
          const button = (
            <button
              key={type.type}
              type="button"
              title={local(type.description)}
              className={chip}
              onClick={asked.length > 0 ? undefined : () => desk.start(type)}
            >
              <Icon aria-hidden className="size-4 text-muted-foreground" />
              {local(type.name)}
            </button>
          );
          if (asked.length === 0) return button;
          return (
            <Popover
              key={type.type}
              label={local(type.name)}
              trigger={button}
              open={asking === type.type}
              onOpenChange={(show) => setAsking(show ? type.type : null)}
            >
              <form
                className="flex w-64 flex-col gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  desk.start(type, values);
                }}
              >
                <p className="text-caption text-muted-foreground">{t("wait")}</p>
                {asked.map((one) => (
                  <ParameterField
                    key={one.name}
                    parameter={one}
                    value={written[one.name] ?? ""}
                    unreadable={
                      (written[one.name] ?? "").trim() !== "" && values[one.name] === undefined
                    }
                    numbers={numbers}
                    onChange={(value) => setWritten((all) => ({ ...all, [one.name]: value }))}
                  />
                ))}
                <button
                  type="submit"
                  className={buttonPrimary}
                  disabled={asked.some((one) => values[one.name] === undefined)}
                >
                  {t("make")}
                </button>
              </form>
            </Popover>
          );
        })}
      </div>
    </>
  );
}

// ── What the chosen one shows ──────────────────────────────────────────────────────────

function Shown({
  desk,
  chart,
  onList,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const { type, widget, source } = chart;
  const slots = type.data?.slots ?? [];
  // What was just put is in sight, however many there are.
  const row = useRef<HTMLSpanElement>(null);
  const { recent } = desk;
  useEffect(() => {
    if (recent === null) return;
    row.current?.parentElement
      ?.querySelector(`[data-place="${CSS.escape(`${recent.slot}:${recent.index}`)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [recent]);
  const reads = widget.data !== undefined || widget.modelData !== undefined;
  if (slots.length === 0 || !reads || source === null) {
    return (
      <>
        <TypeButton desk={desk} chart={chart} />
        <p className="truncate text-muted-foreground">
          {t(slots.length === 0 || !reads ? "noData" : "unreadable")}
        </p>
      </>
    );
  }
  if (source.kind === "model" && modelChoiceOf(desk.document, widget, source.model) === null) {
    return (
      <>
        <TypeButton desk={desk} chart={chart} />
        <p className="truncate text-muted-foreground">{t("codeOnly")}</p>
      </>
    );
  }
  const filled = (slot: EditorSlot) => fieldsOf(widget, slot.name).length > 0;
  const empty = slots.filter((slot) => slot.min === 0 && !filled(slot));
  // One empty place shows that there is more to say; the others wait together.
  const next = empty.find((slot) => roomIn(type, widget, slot) > 0);
  const rest = empty.filter((slot) => slot !== next && roomIn(type, widget, slot) > 0);
  return (
    <>
      <span ref={row} hidden />
      <TypeButton desk={desk} chart={chart} />
      {slots
        .filter((slot) => slot.min > 0 || filled(slot) || slot === next)
        .map((slot) => (
          <Slot key={slot.name} desk={desk} chart={chart} slot={slot} onList={onList} />
        ))}
      {rest.length === 0 ? null : <MoreSlots desk={desk} slots={rest} onList={onList} />}
    </>
  );
}

function TypeButton({ desk, chart }: { desk: DataDesk; chart: ChartWithType }) {
  const t = useTranslations("pages.strip");
  const { local } = desk;
  const [open, setOpen] = useState(false);
  const Icon = typeIcon(chart.type);
  const name = local(chart.type.name);
  const look = (
    <>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="truncate max-sm:sr-only">{name}</span>
    </>
  );
  const shape =
    "inline-flex h-control max-w-56 shrink-0 items-center gap-2 rounded-theme px-2.5 font-emphasis";
  // A filter or a text does not become a chart.
  if (chart.source === null || chart.type.writes.length > 0) return <p className={shape}>{look}</p>;
  return (
    <Popover
      label={t("type", { name })}
      open={open}
      onOpenChange={setOpen}
      menu
      trigger={
        <button
          type="button"
          aria-label={t("type", { name })}
          className={`${shape} border bg-surface text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground`}
        >
          {look}
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      }
    >
      {open ? <TypeList desk={desk} chart={chart} onDone={() => setOpen(false)} /> : null}
    </Popover>
  );
}

function TypeList({
  desk,
  chart,
  onDone,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  onDone: () => void;
}) {
  const t = useTranslations("pages.strip");
  const { local, types } = desk;
  const options = types
    .filter((type) => type.data?.required === true && type.category !== "free")
    .map((type) => ({ type, next: type.type === chart.type.type ? null : desk.becoming(type) }));
  return (
    <ul className="grid w-108 max-w-full sm:grid-cols-2">
      {options.map(({ type, next }) => {
        const Icon = typeIcon(type);
        const own = type.type === chart.type.type;
        return (
          <li key={type.type}>
            <button
              type="button"
              aria-pressed={own}
              disabled={!own && next === null}
              title={!own && next === null ? t("typeNeeds") : local(type.description)}
              className="flex min-h-control w-full items-center gap-2 rounded-theme px-2 py-1.5 text-left text-support enabled:hover:bg-accent enabled:hover:text-accent-foreground disabled:opacity-40 aria-pressed:bg-primary/10 aria-pressed:text-primary"
              onClick={() => {
                onDone();
                desk.write(next, type);
              }}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0">{local(type.name)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What is being dragged over a place that takes it. */
const dropProps = (desk: DataDesk, slot: string, place: () => { slot: string; index: number }) => {
  const { dragged } = desk;
  if (dragged === null || !desk.takes(slot, dragged)) return {};
  return {
    onDragOver: (event: React.DragEvent) => event.preventDefault(),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      desk.drag(null);
      desk.put(dragged, place());
    },
  };
};

function Slot({
  desk,
  chart,
  slot,
  onList,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  slot: EditorSlot;
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const { type, widget, source } = chart;
  const { waiting, dragged } = desk;
  const names = useFieldNames(sourcesIn(source));
  const detailOf = useFieldDetail(sourcesIn(source));
  const fields = fieldsOf(widget, slot.name);
  const said = names(fields);
  const label = desk.slotLabel(slot.name);
  const room = roomIn(type, widget, slot);
  const waits = waiting?.slot === slot.name;
  const takes = dragged !== null && desk.takes(slot.name, dragged);
  const ask = () => {
    if (waits) {
      desk.wait(null);
      return;
    }
    desk.wait(desk.nextPlace(slot.name));
    onList();
  };
  return (
    <fieldset
      className={`flex shrink-0 items-center gap-1.5 rounded-theme py-1 ${waits || takes ? "bg-primary/10 px-2 outline-1 outline-primary" : ""} ${dragged !== null && !takes ? "opacity-40" : ""}`}
      {...dropProps(desk, slot.name, () => desk.nextPlace(slot.name))}
    >
      <legend className="sr-only">{desk.local(slot.label)}</legend>
      <span aria-hidden className="shrink-0 text-caption text-muted-foreground">
        {label}
      </span>
      {fields.map((field, index) => (
        <Chip
          // The place in the slot is the identity of the field: the column may repeat.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={index}
          desk={desk}
          chart={chart}
          slot={slot}
          index={index}
          field={field}
          name={said[index]?.name ?? ""}
          detail={detailOf(widget, slot, field)}
          onList={onList}
        />
      ))}
      {room === 0 ? null : fields.length > 0 ? (
        <button
          type="button"
          aria-label={t("addTo", { slot: label })}
          title={t("addTo", { slot: label })}
          aria-pressed={waits}
          className={iconButtonClass("ghost", "small")}
          onClick={ask}
        >
          <Plus aria-hidden className="size-4" />
        </button>
      ) : (
        <button
          type="button"
          aria-label={t("addTo", { slot: label })}
          aria-pressed={waits}
          className={dashed}
          onClick={ask}
        >
          <Plus aria-hidden className="size-3.5" />
          {t(slot.min === 0 ? "optional" : "choose")}
        </button>
      )}
    </fieldset>
  );
}

function MoreSlots({
  desk,
  slots,
  onList,
}: {
  desk: DataDesk;
  slots: readonly EditorSlot[];
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label={t("moreSlots")}
      open={open}
      onOpenChange={setOpen}
      menu
      trigger={
        <button
          type="button"
          aria-label={t("moreSlots")}
          title={t("moreSlots")}
          className={iconButtonClass("ghost", "small")}
        >
          <Ellipsis aria-hidden className="size-4" />
        </button>
      }
    >
      <ul className="w-64">
        {slots.map((slot) => (
          <li key={slot.name}>
            <button
              type="button"
              className="flex min-h-control w-full items-center gap-2 rounded-theme px-2 text-left text-support hover:bg-accent hover:text-accent-foreground"
              onClick={() => {
                setOpen(false);
                desk.wait(desk.nextPlace(slot.name));
                onList();
              }}
            >
              <Plus aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {desk.local(slot.label)}
            </button>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

function Chip({
  desk,
  chart,
  slot,
  index,
  field,
  name,
  detail,
  onList,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  slot: EditorSlot;
  index: number;
  field: BoundField;
  name: string;
  detail: string | null;
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const { looking } = desk;
  const open = looking?.slot === slot.name && looking.index === index;
  const datum = datumOf(chart, field);
  const waits = desk.waiting?.slot === slot.name && desk.waiting.index === index;
  return (
    <Popover
      label={t("field", { slot: desk.slotLabel(slot.name), name })}
      open={open}
      onOpenChange={(show) => desk.look(show ? { slot: slot.name, index } : null)}
      trigger={
        <button
          type="button"
          aria-label={t("field", { slot: desk.slotLabel(slot.name), name })}
          data-place={`${slot.name}:${index}`}
          className={`${chip} ${open || waits ? "border-primary" : ""}`}
          {...dropProps(desk, slot.name, () => ({ slot: slot.name, index }))}
        >
          {datum === null ? null : (
            <DataGlyph
              type={datum.kind === "model" ? datum.field.type : (datum.column?.type ?? "integer")}
              measure={datum.kind === "model" && datum.field.role === "measure"}
              className="text-muted-foreground"
            />
          )}
          <span className="min-w-0 truncate">{name}</span>
          {detail === null ? null : (
            <span className="shrink-0 text-caption text-muted-foreground">{detail}</span>
          )}
        </button>
      }
    >
      <FieldSettings
        desk={desk}
        chart={chart}
        slot={slot}
        index={index}
        field={field}
        name={name}
        datum={datum}
        onList={onList}
      />
    </Popover>
  );
}

/** The piece of data a place has; `null` if it comes from the code or is not there anymore. */
function datumOf({ source }: DeskChart, field: BoundField): Datum | null {
  if (field.kind === "model" && source?.kind === "model") {
    const found = source.model.fields.find((one) => one.name === field.name);
    return found === undefined ? null : { kind: "model", model: source.model, field: found };
  }
  if (field.kind === "column" && source?.kind === "dataset") {
    const column = source.dataset.columns.find((one) => one.name === field.column);
    return column === undefined ? null : { kind: "column", dataset: source.dataset, column };
  }
  return null;
}

function FieldSettings({
  desk,
  chart,
  slot,
  index,
  field,
  name,
  datum,
  onList,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  slot: EditorSlot;
  index: number;
  field: BoundField;
  name: string;
  datum: Datum | null;
  onList: () => void;
}) {
  const t = useTranslations("pages.strip");
  const block = removalBlock(chart.type, chart.widget, chart.source, { slot: slot.name, index });
  const { document } = desk;
  if (document === null) return null;
  return (
    <div className="flex w-64 flex-col gap-3">
      <div className="flex flex-col gap-0.5 text-caption text-muted-foreground">
        <p className="text-body font-strong text-foreground">{name}</p>
        {field.kind === "fixed" ? <p>{field.chosen ? t("chosen") : t("fromCode")}</p> : null}
        {datum === null ? null : <DatumOrigin desk={desk} datum={datum} />}
      </div>
      {datum === null ? null : (
        <Reading desk={desk} chart={chart} slot={slot} index={index} field={field} datum={datum} />
      )}
      <div className="-mx-3 -mb-3 flex flex-col border-t p-1">
        {field.kind === "fixed" ? null : (
          <button
            type="button"
            className="flex min-h-control items-center rounded-theme px-2 text-left text-support hover:bg-accent hover:text-accent-foreground"
            onClick={() => {
              desk.wait({ slot: slot.name, index });
              onList();
            }}
          >
            {t("change")}
          </button>
        )}
        {datum?.kind !== "model" || datum.field.page !== true ? null : (
          <button
            type="button"
            className="flex min-h-control items-center rounded-theme px-2 text-left text-support hover:bg-accent hover:text-accent-foreground"
            onClick={() => {
              desk.measure(datum.model, datum.field.name);
              onList();
            }}
          >
            {t("changeMeasure")}
          </button>
        )}
        <button
          type="button"
          disabled={block !== null}
          className="flex min-h-control flex-col justify-center rounded-theme px-2 py-1 text-left text-support enabled:text-danger enabled:hover:bg-accent disabled:text-muted-foreground"
          onClick={() => {
            desk.look(null);
            desk.write(removeField(document, chart.id, chart.type, slot.name, index));
          }}
        >
          <span>{t("remove")}</span>
          {block === null ? null : <span className="text-caption">{t(`blocks.${block}`)}</span>}
        </button>
      </div>
    </div>
  );
}

/** How another field of the slot uses that same column; `undefined` if it is not of it. */
function usedBy(fields: readonly EditorModelField[], own: OwnColumn | undefined, name: string) {
  const other = fields.find((one) => one.name === name)?.own;
  const column = (one: OwnColumn) => (one.kind === "rows" ? null : one.column);
  return own && other && other.table === own.table && column(other) === column(own)
    ? usedAs(other)
    : undefined;
}

/** How a figure is calculated, or how often a date is cut. */
function Reading({
  desk,
  chart,
  slot,
  index,
  field,
  datum,
}: {
  desk: DataDesk;
  chart: ChartWithType;
  slot: EditorSlot;
  index: number;
  field: BoundField;
  datum: Datum;
}) {
  const t = useTranslations("pages.strip");
  const gallery = useTranslations("pages.gallery");
  const { document } = desk;
  const { type, widget, id } = chart;
  if (document === null) return null;
  if (datum.kind === "loose") return null;
  if (datum.kind === "model") {
    const choice = modelChoiceOf(document, widget, datum.model);
    if (choice === null) return null;
    const { name: own, own: brought } = datum.field;
    const levels = levelsFor(slot, datum.field);
    const others = (choice.picks[slot.name] ?? []).filter((_, i) => i !== index);
    // How it is calculated is only chosen here if the model does not say it.
    const uses = (brought === undefined ? [] : usesIn(slot, datum)).filter(
      (use) => !others.some((name) => usedBy(datum.model.fields, brought, name) === use),
    );
    return (
      <>
        {uses.length < 2 ? null : (
          <PanelSelect
            label={t("calculation")}
            value={(brought && usedAs(brought)) ?? ""}
            options={uses.map((use) => ({
              value: use ?? "",
              label:
                use === null
                  ? gallery("group")
                  : gallery(`agg.${use === "count_rows" ? "count" : use}`),
            }))}
            onChange={(use) =>
              desk.write(
                putField(
                  document,
                  id,
                  type,
                  datum,
                  { slot: slot.name, index },
                  use === "" ? null : (use as LooseUse),
                ),
              )
            }
          />
        )}
        {levels.length === 0 ? null : (
          <PanelSelect
            label={t("level")}
            value={levelIn(slot, choice, own)}
            options={[
              ...(rawFits(slot, datum.field) ? [{ value: "", label: gallery("levels.raw") }] : []),
              ...levels.map((level) => ({
                value: level.name,
                label: level.label ?? gallery(`levels.${level.name}` as "levels.day"),
              })),
            ]}
            onChange={(level) =>
              desk.write(setModelField(document, id, type, choice, slot.name, index, own, level))
            }
          />
        )}
      </>
    );
  }
  if (field.kind !== "column" || !isGrouped(widget)) return null;
  const calculations = aggregationsFor(slot, datum.column.type);
  if (calculations.length < 2) return null;
  return (
    <PanelSelect
      label={t("calculation")}
      value={field.agg ?? ""}
      options={calculations.map((agg) => ({
        value: agg ?? "",
        label: agg === null ? gallery("group") : gallery(`agg.${agg}`),
      }))}
      onChange={(agg) =>
        desk.write(
          setField(document, id, type, slot.name, index, {
            column: field.column,
            agg: agg === "" ? null : (agg as Aggregation),
          }),
        )
      }
    />
  );
}
