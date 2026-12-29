/**
 * Lo que va dentro de una celda (ADR 0191): el valor escrito por la función de formato, y según
 * la columna, su barra, su variación, su enlace o su minigráfico. El tono de una regla no lo dice
 * solo el color: lleva su palabra para quien no lo ve.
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

/** Una columna lista para dibujar: su campo, sus ajustes y cómo escribe sus valores. */
export interface TableColumn {
  /** Llave estable: el campo y cuántas veces va en la ranura. */
  readonly id: string;
  /** Su lugar en las columnas del resultado. */
  readonly at: number;
  readonly column: WidgetColumn;
  readonly own: ColumnOptions;
  readonly label: string;
  /** Va a la derecha, con cifras tabulares. */
  readonly end: boolean;
  readonly write: (value: unknown) => string;
  readonly stats: ColumnStats;
  /** El lugar en el resultado de su medida de comparación, o -1. */
  readonly againstAt: number;
  /** La columna de esa medida: dice en qué moneda o unidad está. */
  readonly againstColumn: WidgetColumn | undefined;
  /** Lo que valía en el otro período la fila de ese lugar; `null` si la columna no se compara. */
  readonly previous: ((index: number) => unknown) | null;
}

/** Los textos de la pantalla que las celdas necesitan, ya traducidos. */
export interface CellTexts {
  readonly delta: Parameters<typeof Delta>[0]["labels"];
  readonly tones: Parameters<typeof Delta>[0]["tones"];
  readonly rule: Readonly<Record<RuleTone, string>>;
  readonly trend: (name: string) => string;
}

export interface CellContext {
  readonly texts: CellTexts;
  /** El período con que se compara todavía no termina: la variación va sin juicio (ADR 0264). */
  readonly pending: boolean;
  readonly change: Writers["change"];
  readonly progress: Writers["progress"];
  /** ¿Las dos columnas están en la misma moneda o unidad? */
  readonly comparable: Writers["comparable"];
  readonly abbreviate: Abbreviate;
  /** Los valores del minigráfico de cada fila, por su llave. */
  readonly trends: ReadonlyMap<string, readonly number[]> | null;
  /** El lugar en el resultado de la columna que identifica la fila para el minigráfico, o -1. */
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
 * El valor como estado: un ícono o punto del color de su tono y la palabra, que es la que lo dice.
 * El color acompaña; quien no lo ve oye además el tono.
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

/** El valor escrito, con el tono de su regla si cumple alguna. */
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

/** La cifra y, a su lado, cuánto cambió frente al otro período. */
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

/** El contenido de la celda de `col` en la fila `row`. */
export function CellContent(props: {
  col: TableColumn;
  row: readonly unknown[];
  /** El lugar de la fila en el resultado: por él se encuentra su valor del otro período. */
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
  /** Sin nada que tome el foco: para la fila que solo fija el ancho de la columna. */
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
      // Contra una meta en otra moneda o unidad no hay avance: se dice (ADR 0223).
      if (!context.comparable(col.column, col.againstColumn))
        return (
          <span className="inline-flex items-center gap-2 align-middle">
            <Value col={col} value={value} texts={texts} />
            <span className="text-muted-foreground">{texts.delta.missing}</span>
          </span>
        );
      // Contra su medida de comparación; sin ella, contra el 100 % que diga la columna. Una
      // comparación elegida que no está en el resultado no se reemplaza por ese 100 %.
      const whole = col.own.against === null ? (col.own.full ?? 1) : toNumber(row[col.againstAt]);
      const ratio = goalProgress(toNumber(value), whole);
      if (ratio === null) return <Value col={col} value={value} texts={texts} />;
      const { shown, text } = context.progress(ratio);
      // Las reglas de un avance comparan lo avanzado (1 = 100 %), no el valor.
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
      // Lo que no es una dirección http o https se escribe como texto: nunca se vuelve enlace.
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

/** La casilla de una fila, con su nombre solo para quien no la ve. */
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
      // Más baja que un control suelto: la casilla no puede estirar la fila, que mide lo del tema.
      className="shrink-0 [&>label]:min-h-8"
    />
  );
}

/** Lo que la tabla sabe de las filas elegidas. */
export interface Selection {
  readonly rows: ReadonlySet<number>;
  readonly onToggle: (row: number) => void;
  /** Todas las que se ven, algunas o ninguna. */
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
