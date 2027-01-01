/**
 * The table on a phone, from factory (D4, ADR 0191): one card per row. The first column is the card
 * title and the rest go as name and value pairs, which break into lines if they do not fit: no
 * column is lost or cut. The cards go by pages, not in an area with its own scrolling: on a phone
 * the page already scrolls.
 */

import { PICK_TARGET, type RowSelection } from "@mixto/widgets-kit/control";
import { PART_NAME } from "@mixto/widgets-kit/name";
import type { ReactNode } from "react";
import {
  CellContent,
  type CellContext,
  RowCheck,
  type Selection,
  SumContent,
  type TableColumn,
} from "./cell";
import { GroupToggle, type GroupView, type TotalRow, type Totals } from "./grid";

const CARD =
  "flex min-w-0 flex-col gap-2 rounded-theme border-(length:--mx-border-thin) bg-card p-3";
const LINE =
  "flex min-w-0 flex-col gap-1.5 border-t-(length:--mx-border-thin) px-card py-2.5 last:pb-0";
const PAIRS = "m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1";
// A value with its bar and its change also breaks between them, and does not leave the card.
const VALUE = "m-0 min-w-0 break-words text-right text-body *:max-w-full *:flex-wrap";

function Pairs({
  cols,
  value,
}: {
  cols: readonly TableColumn[];
  value: (col: TableColumn, c: number) => ReactNode;
}) {
  const pairs = cols.flatMap((col, c) => {
    const content = value(col, c);
    return content === null ? [] : [{ col, content }];
  });
  if (pairs.length === 0) return null;
  return (
    <dl className={PAIRS}>
      {pairs.map(({ col, content }) => (
        <div key={col.id} className="contents">
          <dt className={PART_NAME}>{col.label}</dt>
          <dd className={`${VALUE} ${col.end ? "numeric" : ""}`}>{content}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What a line says under its name, one beside the other; each with its name for a screen reader. */
function Below({
  cols,
  row,
  index,
  context,
}: {
  cols: readonly TableColumn[];
  row: readonly unknown[];
  index: number;
  context: CellContext;
}) {
  if (cols.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-support text-muted-foreground">
      {cols.map((col) => (
        <span
          key={col.id}
          className={`min-w-0 ${col.end || col.own.display === "progress" ? "numeric ml-auto" : ""}`}
        >
          <span className="sr-only">{col.label} </span>
          <CellContent col={col} row={row} index={index} context={context} />
        </span>
      ))}
    </div>
  );
}

export function Cards({
  label,
  cols,
  rows,
  entries,
  groupView,
  totals,
  context,
  selection,
  touch,
  plain,
  totalsFirst,
}: {
  label: string;
  cols: readonly TableColumn[];
  rows: readonly (readonly unknown[])[];
  /** What is drawn on this page: rows and group headers. */
  entries: ArrayLike<number>;
  groupView: GroupView | null;
  totals: readonly TotalRow[];
  context: CellContext;
  selection: Selection | null;
  /** `null`: touching a card does nothing on the page. */
  touch: RowSelection | null;
  /** Lines instead of cards: the name and its last figure, and the rest below. */
  plain: boolean;
  /** The total goes over the cards. */
  totalsFirst: boolean;
}) {
  const [title, ...rest] = cols;
  const last = plain ? rest.at(-1) : undefined;
  // A line has room for a second one, not for the row over time.
  const between = rest.slice(0, -1).filter((col) => col.own.display !== "balance");
  const card = plain ? LINE : CARD;
  const sumOf = (cells: Totals) => (col: TableColumn) => {
    const sum = cells.get(col.id);
    return sum === undefined ? null : <SumContent col={col} sum={sum} context={context} />;
  };
  const items: ReactNode[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? 0;
    if (entry < 0) {
      const group = groupView?.groups[-entry - 1];
      if (!group || !groupView) continue;
      const summary = groupView.subtotals(group);
      items.push(
        <li
          key={`g:${group.key}`}
          data-group={String(group.value ?? "")}
          className={`${card} bg-muted`}
        >
          <GroupToggle view={groupView} group={group} />
          <Pairs cols={rest} value={sumOf(summary)} />
        </li>,
      );
      continue;
    }
    const row = rows[entry];
    if (!row || !title) continue;
    items.push(
      <li
        key={entry}
        data-row={entry}
        data-enter={plain ? "row" : undefined}
        className={`${card} ${touch ? "relative" : ""} ${touch?.isChosen(row) ? (plain ? "bg-primary/5" : "bg-accent") : ""}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {selection ? (
            <RowCheck
              label={selection.labels.row(title.write(row[title.at]))}
              checked={selection.rows.has(entry)}
              onChange={() => selection.onToggle(entry)}
            />
          ) : null}
          <p
            className={`m-0 min-w-0 break-words font-emphasis ${plain ? "text-body" : "text-body-large"}`}
          >
            {touch ? (
              <button
                type="button"
                aria-pressed={touch.isChosen(row)}
                onClick={() => touch.pick(entry)}
                className={`${PICK_TARGET} aria-pressed:no-underline`}
              >
                <CellContent col={title} row={row} index={entry} context={context} />
              </button>
            ) : (
              <CellContent col={title} row={row} index={entry} context={context} />
            )}
          </p>
          {last ? (
            <span className="numeric ml-auto shrink-0 text-body">
              <span className="sr-only">{last.label} </span>
              <CellContent col={last} row={row} index={entry} context={context} />
            </span>
          ) : null}
        </div>
        {plain ? (
          <Below cols={between} row={row} index={entry} context={context} />
        ) : (
          <Pairs
            cols={rest}
            value={(col) => <CellContent col={col} row={row} index={entry} context={context} />}
          />
        )}
      </li>,
    );
  }
  const sums = totals.map((line) => (
    <li key={line.key} data-total={line.key} data-totals="" className={`${card} bg-muted`}>
      <p className="m-0 text-body-large font-emphasis">{line.label}</p>
      <Pairs cols={cols} value={sumOf(line.cells)} />
    </li>
  ));
  return (
    <ul
      aria-label={label}
      className={`m-0 flex min-w-0 list-none flex-col p-0 ${plain ? "in-data-mx-cell:-mx-card" : "gap-3"}`}
    >
      {totalsFirst ? sums : null}
      {items}
      {totalsFirst ? null : sums}
    </ul>
  );
}
