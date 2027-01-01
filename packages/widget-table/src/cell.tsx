/**
 * What goes inside a cell (ADR 0191): the value written by the format function, and depending on
 * the column, its bar, its change, its link or its sparkline. The tone of a rule is not said by
 * color alone: it carries its word for whoever does not see it.
 */
import { Checkbox, Icon, type IconName } from "@mixto/ui";
import type { WidgetColumn } from "@mixto/widgets";
import { Bar, barShare, GoalBar } from "@mixto/widgets-kit/bar";
import { type Abbreviate, ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { Delta } from "@mixto/widgets-kit/delta";
import { LookGlyph, LookSquare, LookTile } from "@mixto/widgets-kit/look";
import { lookOf } from "@mixto/widgets-kit/names";
import { goalProgress, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { partKey } from "@mixto/widgets-kit/parts";
import { sparkPath } from "@mixto/widgets-kit/spark";
import { NameMark } from "@mixto/widgets-kit/tint";
import type { ReactNode } from "react";
import type { ColumnOptions, Display, MarkTone, RuleTone } from "./options";
import { type ColumnStats, markOf, ruleOf, ruleTone, safeLink } from "./rows";
import type { Said } from "./said";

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
  /** Its place in the `columns` slot, where the same field may be twice. */
  readonly place: number;
  /** What it says of its value against another one; `null`: it says its value. */
  readonly said: Said | null;
  /** Everything a row says in it, to look for it. */
  readonly words: (row: readonly unknown[]) => string;
  readonly stats: ColumnStats;
  /** The place in the result of its comparison measure, or -1. */
  readonly againstAt: number;
  /** The column of that measure: it says in which currency or unit it is. */
  readonly againstColumn: WidgetColumn | undefined;
  /** The place in the result of the column its rules look at: its own, or another. */
  readonly toneAt: number;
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
  readonly balance: (name: string) => string;
  /** Why there is no progress: the goal is in another currency or unit. */
  readonly otherUnit: string;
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
  /** The sparkline curves between its points. */
  readonly smooth: boolean;
  /** The largest of all those values, without its sign: the scale the rows share. */
  readonly trendMax: number;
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

const TONE_STROKE: Readonly<Record<RuleTone, string>> = {
  success: "stroke-success",
  warning: "stroke-warning",
  danger: "stroke-danger",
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
  const said = ruleOf(col.own.rules, value)?.label;
  return (
    <span
      data-tone={tone}
      className="inline-flex items-center gap-1.5 rounded-theme border-(length:--mx-border-thin) px-2 align-middle text-caption font-emphasis text-foreground"
    >
      {icon === "dot" ? (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-pill bg-current ${MARK_TEXT[tone]}`}
        />
      ) : (
        <Icon name={icon} className={`size-3 ${MARK_TEXT[tone]}`} />
      )}
      {said || col.write(value)}
      {tone === "neutral" ? null : <span className="sr-only"> {texts.rule[tone]}</span>}
    </span>
  );
}

/** The written value, with the tone of its rule if it meets any. */
function Value({
  col,
  value,
  judged = value,
  texts,
}: {
  col: TableColumn;
  value: unknown;
  /** What its rules look at, if it is not the value itself. */
  judged?: unknown;
  texts: CellTexts;
}) {
  const tone = ruleTone(col.own.rules, judged);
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

/** What is drawn with its change against the other period under it. */
const COMPARED: ReadonlySet<Display> = new Set(["auto", "plain", "bar"]);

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
  const compared = COMPARED.has(col.own.display);
  if (col.previous === null || !compared) return drawn;
  return (
    <Compared col={col} value={row[col.at]} previous={col.previous(index)} context={context}>
      {drawn}
    </Compared>
  );
}

/** How much a value changed against its comparison measure: that of a row, or that of a total. */
function Change({
  col,
  value,
  other,
  context,
}: {
  col: TableColumn;
  value: unknown;
  other: unknown;
  context: CellContext;
}) {
  const delta = context.change(
    col.column,
    { format: col.own.format, decimals: col.own.decimals, abbreviate: context.abbreviate },
    value,
    other,
    col.againstColumn,
    col.own.decimals ?? undefined,
  );
  return (
    <span className="inline-flex">
      <Delta
        change={delta.change}
        text={delta.text}
        goodWhen={col.own.goodWhen}
        labels={context.texts.delta}
        tones={context.texts.tones}
        note={null}
      />
    </span>
  );
}

/** What a total says in a column: written, or the two figures whose change it says. */
export type Sum = { readonly text: string } | { readonly value: unknown; readonly other: unknown };

export const SumContent = ({
  col,
  sum,
  context,
}: {
  col: TableColumn;
  sum: Sum;
  context: CellContext;
}): ReactNode =>
  "text" in sum ? (
    sum.text
  ) : (
    <Change col={col} value={sum.value} other={sum.other} context={context} />
  );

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
  const judged = row[col.toneAt];
  const { texts } = context;
  switch (col.own.display) {
    case "bar":
      return (
        <span className="flex items-center justify-end gap-2">
          <Value col={col} value={value} judged={judged} texts={texts} />
          <Bar
            share={barShare(value, col.stats.maxAbs)}
            accent={col.own.accent}
            className="h-2 w-16"
          />
        </span>
      );
    case "glyph":
    case "square": {
      if (value === null || value === "") {
        return <Value col={col} value={value} judged={judged} texts={texts} />;
      }
      const Look = col.own.display === "glyph" ? LookGlyph : LookSquare;
      return (
        <span className="inline-flex items-center gap-2.5 align-middle">
          <Look names={col.own.names} value={value} name={col.write(value)} />
          <Value col={col} value={value} judged={judged} texts={texts} />
        </span>
      );
    }
    case "tile":
    case "avatar": {
      if (value === null || value === "")
        return <Value col={col} value={value} judged={judged} texts={texts} />;
      return (
        <span className="inline-flex items-center gap-2 align-middle">
          {lookOf(col.own.names, value) ? (
            <LookTile names={col.own.names} value={value} name={col.write(value)} />
          ) : (
            <NameMark name={col.write(value)} round={col.own.display === "avatar"} />
          )}
          <Value col={col} value={value} judged={judged} texts={texts} />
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
            <Value col={col} value={value} judged={judged} texts={texts} />
            <span className="text-muted-foreground">{texts.otherUnit}</span>
          </span>
        );
      // Against its comparison measure; without it, against the 100 % the column says. A chosen
      // comparison that is not in the result is not replaced by that 100 %.
      const whole = col.own.against === null ? (col.own.full ?? 1) : toNumber(row[col.againstAt]);
      const ratio = goalProgress(toNumber(value), whole);
      if (ratio === null) return <Value col={col} value={value} judged={judged} texts={texts} />;
      const { shown, text } = context.progress(ratio);
      // The rules of a progress compare what was advanced (1 = 100 %), not the value.
      const tone = ruleTone(col.own.rules, shown);
      return (
        <span
          // With room past the goal the bar gives way before the table scrolls sideways.
          className={`${col.own.upTo === null ? "inline-flex" : "flex"} items-center gap-2 align-middle`}
          data-tone={tone ?? undefined}
        >
          {col.own.upTo === null ? (
            <Bar
              share={Math.max(0, Math.min(100, shown * 100))}
              accent={col.own.accent}
              fill={tone === null ? undefined : TONE_FILL[tone]}
              className="h-2 w-20"
            />
          ) : (
            <GoalBar
              progress={shown}
              upTo={col.own.upTo}
              accent={col.own.accent}
              stroke={tone === null ? undefined : TONE_STROKE[tone]}
              className="h-2.5 w-full min-w-6 max-w-24"
            />
          )}
          <span className="numeric min-w-16 shrink-0 text-right">{text}</span>
          <span className="sr-only">
            {col.write(value)}
            {tone === null ? "" : ` ${texts.rule[tone]}`}
          </span>
        </span>
      );
    }
    case "change":
      return (
        <Change
          col={col}
          value={value}
          other={col.againstAt < 0 ? undefined : row[col.againstAt]}
          context={context}
        />
      );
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
      const values = context.trends?.get(partKey(key)) ?? [];
      const path = sparkPath(values, context.smooth);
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
    case "balance": {
      const key = context.trendKeyAt < 0 ? undefined : row[context.trendKeyAt];
      const values = context.trends?.get(partKey(key)) ?? [];
      if (values.length === 0) {
        return <span className="text-muted-foreground">{col.write(null)}</span>;
      }
      return <Balance values={values} max={context.trendMax} label={texts.balance(col.label)} />;
    }
    default:
      return <Value col={col} value={value} judged={judged} texts={texts} />;
  }
}

/** The columns of a balance: 4 wide, 3 apart, and half of the box for each side of zero. */
const STEP = 7;
const HALF = 12;
/** The last ones of a row over time that fit in a cell. */
const MAX_BALANCE = 26;

/**
 * A row over time against zero: up what is over, down what is short. All the rows share their scale,
 * so a store that is far from its goal does not look like one that is close. A value next to zero
 * keeps a sliver: it says there was one.
 */
function Balance({
  values,
  max,
  label,
}: {
  values: readonly number[];
  max: number;
  label: string;
}) {
  const shown = values.slice(-MAX_BALANCE);
  const width = shown.length * STEP - 3;
  const columns = shown.map((value, i) => {
    const tall = max > 0 ? Math.max(1.5, (Math.abs(value) / max) * (HALF - 1)) : 1.5;
    return { under: value < 0, d: `M${i * STEP} ${HALF}v${value < 0 ? tall : -tall}h4V${HALF}z` };
  });
  const side = (under: boolean) =>
    columns.flatMap((column) => (column.under === under ? [column.d] : [])).join("");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${2 * HALF}`}
      preserveAspectRatio="xMinYMid meet"
      className={`block h-6 ${shown.length > 13 ? "w-44" : "w-24"}`}
    >
      <path d={side(false)} className="fill-trend-up" />
      <path d={side(true)} className="fill-trend-down" />
    </svg>
  );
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
  if (own.display === "change" || own.display === "trend" || own.display === "balance") {
    return "compare";
  }
  if (column.type === "date" || column.type === "datetime") return "calendar";
  if (column.type === "integer" || column.type === "decimal" || column.type === "float") {
    const format = own.format === "auto" ? column.format : own.format;
    return format === "currency" ? "coins" : "number";
  }
  return "text";
}
