/**
 * What goes inside a cell (ADR 0191): the value written by the format function, and depending on
 * the column, its bar, its change, its link or its sparkline. The tone of a rule is not said by
 * color alone: it carries its word for whoever does not see it.
 */
import { Checkbox, Icon, type IconName } from "@mixto/ui";
import type { WidgetColumn } from "@mixto/widgets";
import { Bar, barShare } from "@mixto/widgets-kit/bar";
import { type Abbreviate, ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { Delta } from "@mixto/widgets-kit/delta";
import { goalProgress, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { sparkPath } from "@mixto/widgets-kit/spark";
import { NameMark } from "@mixto/widgets-kit/tint";
import type { ReactNode } from "react";
import type { ColumnOptions, MarkTone, RuleTone } from "./options";
import { type ColumnStats, markOf, ruleTone, safeLink } from "./rows";

/** A column ready to draw: its field, its settings and how it writes its values. */
export interface TableColumn {
  /** Stable key: the field and how many times it goes in the slot. */
  readonly id: string;
  /** Its place in the result columns. */
  readonly at: number;
  readonly column: WidgetColumn;
  readonly own: ColumnOptions;
  readonly label: string;
  /** It goes on the right, with tabular figures. */
  readonly end: boolean;
  readonly write: (value: unknown) => string;
  readonly stats: ColumnStats;
  /** The place in the result of its comparison measure, or -1. */
  readonly againstAt: number;
  /** The column of that measure: it says in which currency or unit it is. */
  readonly againstColumn: WidgetColumn | undefined;
  /**
   * What the row of that place was worth in the other period; `null` if the column is not compared.
   */
  readonly previous: ((index: number) => unknown) | null;
}

/** The screen texts the cells need, already translated. */
export interface CellTexts {
  readonly delta: Parameters<typeof Delta>[0]["labels"];
  readonly tones: Parameters<typeof Delta>[0]["tones"];
  readonly rule: Readonly<Record<RuleTone, string>>;
  readonly trend: (name: string) => string;
}

export interface CellContext {
  readonly texts: CellTexts;
  /** The period compared with is not over yet: the change goes without judgment (ADR 0264). */
  readonly pending: boolean;
  readonly change: Writers["change"];
  readonly progress: Writers["progress"];
  /** Are the two columns in the same currency or unit? */
  readonly comparable: Writers["comparable"];
  readonly abbreviate: Abbreviate;
  /** The sparkline values of each row, by its key. */
  readonly trends: ReadonlyMap<string, readonly number[]> | null;
  /** The place in the result of the column that identifies the row for the sparkline, or -1. */
  readonly trendKeyAt: number;
}

const TONE_TEXT: Readonly<Record<RuleTone, string>> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

const TONE_FILL: Readonly<Record<RuleTone, string>> = {
  success: "fill-success",
  warning: "fill-warning",
  danger: "fill-danger",
};

const MARK_TEXT: Readonly<Record<MarkTone, string>> = {
  neutral: "text-muted-foreground",
  ...TONE_TEXT,
};

/**
 * The value as a status: an icon or dot in the color of its tone and the word, which is what says
 * it. The color goes along; whoever does not see it also hears the tone.
 */
function Status({ col, value, texts }: { col: TableColumn; value: unknown; texts: CellTexts }) {
  const { tone, icon } = markOf(col.own, value);
  return (
    <span
      data-tone={tone}
      className="inline-flex items-center gap-1.5 rounded-theme border-(length:--mx-border-thin) px-2 text-caption font-emphasis text-foreground"
    >
      {icon === "dot" ? (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-pill bg-current ${MARK_TEXT[tone]}`}
        />
      ) : (
        <Icon name={icon} className={`size-3 ${MARK_TEXT[tone]}`} />
      )}
      {col.write(value)}
      {tone === "neutral" ? null : <span className="sr-only"> {texts.rule[tone]}</span>}
    </span>
  );
}

/** The written value, with the tone of its rule if it meets any. */
function Value({ col, value, texts }: { col: TableColumn; value: unknown; texts: CellTexts }) {
  const tone = ruleTone(col.own.rules, value);
  if (tone === null) return <>{col.write(value)}</>;
  return (
    <span data-tone={tone} className={`font-emphasis ${TONE_TEXT[tone]}`}>
      {col.write(value)}
      <span className="sr-only"> {texts.rule[tone]}</span>
    </span>
  );
}

/** The figure and, at its side, how much it changed against the other period. */
function Compared({
  col,
  value,
  previous,
  context,
  children,
}: {
  col: TableColumn;
  value: unknown;
  previous: unknown;
  context: CellContext;
  children: ReactNode;
}) {
  const delta = context.change(
    col.column,
    { format: col.own.format, decimals: col.own.decimals, abbreviate: context.abbreviate },
    value,
    previous,
    col.column,
  );
  return (
    <span className="inline-flex items-center justify-end gap-3 whitespace-nowrap">
      {children}
      <Delta
        change={delta.change}
        text={delta.text}
        goodWhen={col.own.goodWhen}
        labels={context.texts.delta}
        tones={context.texts.tones}
        note={null}
        pending={context.pending}
      />
    </span>
  );
}

/** The content of the cell of `col` in the row `row`. */
export function CellContent(props: {
  col: TableColumn;
  row: readonly unknown[];
  /** The place of the row in the result: its value of the other period is found by it. */
  index: number;
  context: CellContext;
  still?: boolean;
}): ReactNode {
  const { col, row, index, context, still = false } = props;
  const drawn = <Drawn col={col} row={row} context={context} still={still} />;
  const compared = col.own.display === "auto" || col.own.display === "bar";
  if (col.previous === null || !compared) return drawn;
  return (
    <Compared col={col} value={row[col.at]} previous={col.previous(index)} context={context}>
      {drawn}
    </Compared>
  );
}

function Drawn({
  col,
  row,
  context,
  still = false,
}: {
  col: TableColumn;
  row: readonly unknown[];
  context: CellContext;
  /** With nothing that takes focus: for the row that only fixes the column width. */
  still?: boolean;
}): ReactNode {
  const value = row[col.at];
  const { texts } = context;
  switch (col.own.display) {
    case "bar":
      return (
        <span className="flex items-center justify-end gap-2">
          <Value col={col} value={value} texts={texts} />
          <Bar
            share={barShare(value, col.stats.maxAbs)}
            accent={col.own.accent}
            className="h-2 w-16"
          />
        </span>
      );
    case "tile":
    case "avatar": {
      if (value === null || value === "") return <Value col={col} value={value} texts={texts} />;
      return (
        <span className="inline-flex items-center gap-2 align-middle">
          <NameMark name={col.write(value)} round={col.own.display === "avatar"} />
          <Value col={col} value={value} texts={texts} />
        </span>
      );
    }
    case "status":
      return <Status col={col} value={value} texts={texts} />;
    case "progress": {
      // Against a goal in another currency or unit there is no progress: it is said (ADR 0223).
      if (!context.comparable(col.column, col.againstColumn))
        return (
          <span className="inline-flex items-center gap-2 align-middle">
            <Value col={col} value={value} texts={texts} />
            <span className="text-muted-foreground">{texts.delta.missing}</span>
          </span>
        );
      // Against its comparison measure; without it, against the 100 % the column says. A chosen
      // comparison that is not in the result is not replaced by that 100 %.
      const whole = col.own.against === null ? (col.own.full ?? 1) : toNumber(row[col.againstAt]);
      const ratio = goalProgress(toNumber(value), whole);
      if (ratio === null) return <Value col={col} value={value} texts={texts} />;
      const { shown, text } = context.progress(ratio);
      // The rules of a progress compare what was advanced (1 = 100 %), not the value.
      const tone = ruleTone(col.own.rules, shown);
      return (
        <span className="inline-flex items-center gap-2 align-middle" data-tone={tone ?? undefined}>
          <Bar
            share={Math.max(0, Math.min(100, shown * 100))}
            accent={col.own.accent}
            fill={tone === null ? undefined : TONE_FILL[tone]}
            className="h-2 w-20"
          />
          <span className="numeric min-w-16 text-right">{text}</span>
          <span className="sr-only">
            {col.write(value)}
            {tone === null ? "" : ` ${texts.rule[tone]}`}
          </span>
        </span>
      );
    }
    case "change": {
      const delta = context.change(
        col.column,
        { format: col.own.format, decimals: col.own.decimals, abbreviate: context.abbreviate },
        value,
        col.againstAt < 0 ? undefined : row[col.againstAt],
        col.againstColumn,
      );
      return (
        <span className="inline-flex">
          <Delta
            change={delta.change}
            text={delta.text}
            goodWhen={col.own.goodWhen}
            labels={texts.delta}
            tones={texts.tones}
            note={null}
          />
        </span>
      );
    }
    case "link": {
      const href = safeLink(value);
      // What is not an http or https address is written as text: it never becomes a link.
      if (href === null || still) return col.write(value);
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-(--mx-border-thick)"
        >
          {col.write(value)}
        </a>
      );
    }
    case "trend": {
      const key = context.trendKeyAt < 0 ? undefined : row[context.trendKeyAt];
      const values = context.trends?.get(String(key ?? "")) ?? [];
      const path = sparkPath(values);
      if (path === "") return <span className="text-muted-foreground">{col.write(null)}</span>;
      return (
        <svg
          role="img"
          aria-label={texts.trend(col.label)}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className={`block h-5 w-20 overflow-visible fill-none stroke-(length:--mx-stroke-spark) ${ACCENT_STROKE[col.own.accent]}`}
        >
          <path
            d={path}
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    default:
      return <Value col={col} value={value} texts={texts} />;
  }
}

/** The checkbox of a row, with its name only for whoever does not see it. */
export function RowCheck({
  label,
  checked,
  indeterminate = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
}) {
  return (
    <Checkbox
      label=""
      aria-label={label}
      checked={checked}
      indeterminate={indeterminate}
      onChange={onChange}
      // Lower than a loose control: the checkbox cannot stretch the row, which measures what the
      // theme says.
      className="shrink-0 [&>label]:min-h-8"
    />
  );
}

/** What the table knows of the chosen rows. */
export interface Selection {
  readonly rows: ReadonlySet<number>;
  readonly onToggle: (row: number) => void;
  /** All those seen, some or none. */
  readonly all: "all" | "some" | "none";
  readonly onToggleAll: () => void;
  readonly labels: { readonly all: string; readonly row: (name: string) => string };
}

/** The icon of what a column holds, for its name. */
export function headerIcon({ own, column }: TableColumn): IconName {
  if (own.display === "avatar") return "user";
  if (own.display === "progress") return "target";
  if (own.display === "change" || own.display === "trend") return "compare";
  if (column.type === "date" || column.type === "datetime") return "calendar";
  if (column.type === "integer" || column.type === "decimal" || column.type === "float") {
    const format = own.format === "auto" ? column.format : own.format;
    return format === "currency" ? "coins" : "number";
  }
  return "text";
}
