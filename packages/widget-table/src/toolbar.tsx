/**
 * The tools of whoever looks (ADR 0241 and 0243): the filter chips per column and the notice of the
 * chosen rows. They keep nothing: the table passes them what there is and receives the change.
 */
import {
  buttonClass,
  chipClass,
  Icon,
  Popover,
  segmentClass,
  segmentedClass,
  TextField,
} from "@mixto/ui";
import { CheckMenu } from "@mixto/widgets-kit/check-menu";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import type { TableColumn } from "./cell";
import { choiceKey, distinctValues, type Filter, filterKind, isActive } from "./filter";
import { isMissing } from "./rows";

/** The text and look of a filter's chip: its column and, if something is chosen, what. */
function chip(text: string, active: boolean) {
  return {
    className: chipClass(active),
    content: (
      <>
        <span className="min-w-0 truncate">{text}</span>
        <Icon name="expand" className="size-4 text-muted-foreground" />
      </>
    ),
  };
}

/** A filter of fields (text, range, dates) in a box that opens from its chip. */
function FieldsChip({
  name,
  text,
  active,
  children,
}: {
  name: string;
  text: string;
  active: boolean;
  children: ReactNode;
}) {
  const face = chip(text, active);
  return (
    <Popover
      label={name}
      trigger={
        <button type="button" className={face.className}>
          {face.content}
        </button>
      }
    >
      <div className="flex w-56 max-w-full flex-col gap-3">{children}</div>
    </Popover>
  );
}

function ColumnControl({
  col,
  rows,
  filter,
  writeTyped,
  onChange,
}: {
  col: TableColumn;
  rows: readonly (readonly unknown[])[];
  filter: Filter | undefined;
  /** A number as the workspace writes it, with the decimals it brings. */
  writeTyped: (value: number) => string;
  onChange: (filter: Filter) => void;
}) {
  const t = useTranslations("widgets.table");
  const choices = useMemo(() => distinctValues(rows, col.at), [rows, col.at]);
  const kind = filterKind(col.column, choices);
  const active = filter !== undefined && isActive(filter);
  const write = (value: unknown) => (isMissing(value) ? t("noValue") : col.write(value));

  if (kind === "choices") {
    const chosen = filter?.kind === "choices" ? filter.values : new Set<string>();
    const picked = (choices ?? []).filter((choice) => chosen.has(choice.key));
    const only = picked.length === 1 ? picked[0] : undefined;
    const text = only
      ? t("chip.one", { name: col.label, value: write(only.value) })
      : chosen.size > 0
        ? t("chosen", { name: col.label, count: chosen.size })
        : col.label;
    return (
      <CheckMenu
        label={col.label}
        trigger={chip(text, active)}
        items={(choices ?? []).map((choice) => ({
          id: choice.key,
          label: write(choice.value),
          checked: chosen.has(choice.key),
        }))}
        onCheckedChange={(key, checked) => {
          const values = new Set(chosen);
          if (checked) values.add(choiceKey(key));
          else values.delete(choiceKey(key));
          onChange({ kind: "choices", values });
        }}
      />
    );
  }
  if (kind === "range") {
    const range = filter?.kind === "range" ? filter : { kind, min: "", max: "" };
    // What was typed in the filter, with the workspace format and not that of the language (ADR
    // 0229).
    const [from, to] = [writeTyped(Number(range.min)), writeTyped(Number(range.max))];
    const text = !active
      ? col.label
      : range.max === ""
        ? t("chip.atLeast", { name: col.label, from })
        : range.min === ""
          ? t("chip.atMost", { name: col.label, to })
          : t("chip.range", { name: col.label, from, to });
    return (
      <FieldsChip name={col.label} text={text} active={active}>
        <TextField
          label={t("from", { name: col.label })}
          type="number"
          step="any"
          value={range.min}
          onChange={(event) => onChange({ ...range, min: event.target.value })}
        />
        <TextField
          label={t("to", { name: col.label })}
          type="number"
          step="any"
          value={range.max}
          onChange={(event) => onChange({ ...range, max: event.target.value })}
        />
      </FieldsChip>
    );
  }
  if (kind === "dates") {
    const dates = filter?.kind === "dates" ? filter : { kind, from: "", to: "" };
    const day = (value: string) => col.write(value);
    const text = !active
      ? col.label
      : dates.to === ""
        ? t("chip.from", { name: col.label, from: day(dates.from) })
        : dates.from === ""
          ? t("chip.to", { name: col.label, to: day(dates.to) })
          : t("chip.between", { name: col.label, from: day(dates.from), to: day(dates.to) });
    return (
      <FieldsChip name={col.label} text={text} active={active}>
        <TextField
          label={t("from", { name: col.label })}
          type="date"
          value={dates.from}
          onChange={(event) => onChange({ ...dates, from: event.target.value })}
        />
        <TextField
          label={t("to", { name: col.label })}
          type="date"
          value={dates.to}
          onChange={(event) => onChange({ ...dates, to: event.target.value })}
        />
      </FieldsChip>
    );
  }
  const typed = filter?.kind === "text" ? filter.text : "";
  return (
    <FieldsChip
      name={col.label}
      text={active ? t("chip.contains", { name: col.label, text: typed }) : col.label}
      active={active}
    >
      <TextField
        label={t("contains", { name: col.label })}
        value={typed}
        onChange={(event) => onChange({ kind: "text", text: event.target.value })}
      />
    </FieldsChip>
  );
}

/** The filters per column: one chip each, which opens on being touched. */
export function FilterRow({
  id,
  cols,
  rows,
  filters,
  writeTyped,
  onChange,
  onClear,
}: {
  id: string;
  cols: readonly TableColumn[];
  rows: readonly (readonly unknown[])[];
  filters: ReadonlyMap<string, Filter>;
  writeTyped: (value: number) => string;
  onChange: (id: string, filter: Filter) => void;
  onClear: () => void;
}) {
  const t = useTranslations("widgets.table");
  const some = cols.some((col) => {
    const filter = filters.get(col.id);
    return filter !== undefined && isActive(filter);
  });
  return (
    <fieldset id={id} className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
      <legend className="sr-only">{t("filters")}</legend>
      {cols.map((col) => (
        <ColumnControl
          key={col.id}
          col={col}
          rows={rows}
          filter={filters.get(col.id)}
          writeTyped={writeTyped}
          onChange={(filter) => onChange(col.id, filter)}
        />
      ))}
      {some ? (
        <button type="button" className={buttonClass("ghost")} onClick={onClear}>
          {t("clear")}
        </button>
      ) : null}
    </fieldset>
  );
}

export function SelectionBar({
  text,
  only,
  onOnly,
  onClear,
}: {
  /** How many rows are chosen, already written. */
  text: string;
  only: boolean;
  onOnly: () => void;
  onClear: () => void;
}) {
  const t = useTranslations("widgets.table");
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-theme bg-accent px-3 py-1 text-accent-foreground text-body">
      <span role="status" className="mr-auto font-emphasis">
        {text}
      </span>
      <button type="button" className={buttonClass("ghost")} aria-pressed={only} onClick={onOnly}>
        {only ? t("showAll") : t("onlySelected")}
      </button>
      <button type="button" className={buttonClass("ghost")} onClick={onClear}>
        {t("clearSelection")}
      </button>
    </div>
  );
}

/** The views of the page, on the title line: which rows are seen, and how many each one has. */
export function ViewTabs({
  label,
  views,
  at,
  onPick,
}: {
  label: string;
  views: readonly { readonly label: string; readonly count: string }[];
  at: number;
  onPick: (at: number) => void;
}) {
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">{label}</legend>
      <div className={segmentedClass()}>
        {views.map((view, i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: two views may carry the same name
            key={i}
            type="button"
            aria-pressed={i === at}
            onClick={() => onPick(i)}
            className={`cursor-pointer ${segmentClass(i === at)}`}
          >
            {view.label}
            <span className="numeric font-regular text-muted-foreground">{view.count}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
