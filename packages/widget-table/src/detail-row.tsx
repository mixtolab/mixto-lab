/** What opens under a row of the compact look (ADR 0450), line by line (`details.ts`). */
import type { CellContext, TableColumn } from "./cell";
import {
  ChangeText,
  CompactContent,
  LINE,
  PINNED,
  type Placed,
  Strut,
  TINT,
} from "./compact-parts";
import type { Detail } from "./details";
import { type Facts, figureAt, medianOf, rankOf } from "./facts";
import { shownText } from "./measure";
import type { FactChoice } from "./options";

/** A line of what opens under a row: each thing under its figure, or each column in its own line. */
export function DetailRow({
  detail,
  ends,
  lines,
  shown,
  span,
  row,
  facts,
  across,
  narrow,
  context,
  name: nameOf,
  told,
  ranked,
  fits,
}: {
  detail: Detail;
  /** It is the last line of its row. */
  ends: boolean;
  /** Of the whole name, how many lines it takes. */
  lines: number;
  shown: readonly Placed[];
  span: number;
  row: readonly unknown[];
  facts: (col: TableColumn) => Facts;
  /** How wide the table is seen. */
  across: number;
  narrow: boolean;
  context: CellContext;
  name: (fact: FactChoice) => string;
  told: readonly FactChoice[];
  /** A place, out of how many or alone; `null`: it is not said. */
  ranked: ((rank: number, of: number | null) => string) | null;
  fits: (text: string, room: number) => boolean;
}) {
  const cell = `h-(--mx-table-row-height) py-0 text-caption whitespace-nowrap text-muted-foreground ${ends ? LINE : ""}`;
  const rank = (col: TableColumn, whole: boolean): string => {
    const figure = figureAt(col, row, detail.row);
    const known = facts(col);
    if (figure === null || ranked === null || known.sorted.length < 2) return "";
    return ranked(rankOf(known, figure), whole ? known.sorted.length : null);
  };
  const compares = (col: TableColumn) => col.figure && col.column.role === "measure";
  const name = shown[0];
  if (!name) return null;

  if (detail.kind === "name") {
    return (
      <tr data-detail="name" className={TINT.under.row}>
        {detail.at > 0 ? null : (
          <td
            colSpan={span}
            rowSpan={lines}
            className={`py-1 align-top text-caption text-foreground ${name.left} ${ends ? LINE : ""}`}
          >
            <div
              className={`sticky w-min whitespace-normal wrap-anywhere ${narrow ? "left-3" : "left-card"}`}
            >
              <Strut of={Math.max(120, across - 64)} />
              {shownText(name.col, row, detail.row)}
            </div>
          </td>
        )}
      </tr>
    );
  }
  if (detail.kind === "column") {
    const col = shown[detail.at + 1]?.col;
    if (!col) return null;
    const value = row[col.at];
    const change = col.moved?.written(value, col.previous?.(detail.row)) ?? null;
    return (
      <tr data-detail="column" className={TINT.under.row}>
        <td colSpan={span} className={`${cell} p-0`}>
          <div className="sticky left-0 w-min">
            <Strut of={across} />
            {/* At the right, out of what fades when there is more at that side. */}
            <div className="flex w-0 min-w-full items-baseline gap-2 pr-6 pl-3">
              <span className="min-w-0 flex-1 truncate">{col.label}</span>
              <span className="text-foreground">
                {col.change !== null ||
                col.own.display === "trend" ||
                col.own.display === "balance" ? (
                  col.change !== null ? (
                    col.write(value)
                  ) : null
                ) : (
                  <CompactContent col={col} row={row} index={detail.row} context={context} />
                )}
              </span>
              <span className="w-14 shrink-0 text-right">
                {change === null ? null : (
                  <ChangeText written={change} col={col} context={context} unit />
                )}
              </span>
              <span className="w-10 shrink-0 text-right">
                {compares(col) ? rank(col, false) : null}
              </span>
            </div>
          </div>
        </td>
      </tr>
    );
  }
  const { kind } = detail;
  const fact = told.find(({ says }) => says === kind);
  const says = (col: TableColumn): { readonly text: string; readonly beside: string } => {
    if (!compares(col)) return { text: "", beside: "" };
    if (kind === "rank") return { text: rank(col, true), beside: "" };
    if (kind === "median") {
      const median = medianOf(facts(col));
      if (median === null) return { text: "", beside: "" };
      return { text: col.said ? col.said.again(median) : col.write(median), beside: "" };
    }
    // Under a figure that is worked out (a part of a goal, a change) it would be read as one.
    if (col.moved === null || col.said !== null) return { text: "", beside: "" };
    const previous = col.previous?.(detail.row);
    return {
      text: col.write(previous),
      beside: col.moved.by?.(row[col.at], previous) ?? "",
    };
  };
  return (
    <tr data-detail={kind} className={TINT.under.row}>
      <th
        scope="row"
        {...(name.beside ? { colSpan: 2 } : {})}
        className={`${cell} text-left font-regular ${name.left} ${PINNED} ${TINT.under.pinned}`}
      >
        {fact === undefined ? null : nameOf(fact)}
      </th>
      {shown.slice(1).map(({ col, track, left, right, beside }) => {
        const { text, beside: by } = says(col);
        const room = track?.room ?? 0;
        // A place that does not fit whole says only which one it is; a figure is never cut.
        const shorter = kind === "rank" && !fits(text, room) ? rank(col, false) : text;
        return [
          <td key={col.id} className={`${cell} text-right ${left} ${beside ? "pr-0" : right}`}>
            {compares(col) && fits(shorter, room) ? shorter : null}
          </td>,
          beside ? (
            <td key={`${col.id}:by`} className={`${cell} pl-0 text-right ${right}`}>
              {fits(by, track?.besideRoom ?? 0) ? by : null}
            </td>
          ) : null,
        ];
      })}
    </tr>
  );
}
