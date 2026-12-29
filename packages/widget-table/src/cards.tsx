/**
 * The table on a phone, from factory (D4, ADR 0191): one card per row. The first column is the card
 * title and the rest go as name and value pairs, which break into lines if they do not fit: no
 * column is lost or cut. The cards go by pages, not in an area with its own scrolling: on a phone
 * the page already scrolls.
 */

import { PART_NAME } from "@mixto/widgets-kit/name";
import type { ReactNode } from "react";
import { CellContent, type CellContext, RowCheck, type Selection, type TableColumn } from "./cell";
import { GroupToggle, type GroupView, type TotalRow } from "./grid";

const CARD =
  "flex min-w-0 flex-col gap-2 rounded-theme border-(length:--mx-border-thin) bg-card p-3";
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

export function Cards({
  label,
  cols,
  rows,
  entries,
  groupView,
  totals,
  context,
  selection,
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
}) {
  const [title, ...rest] = cols;
  const items: ReactNode[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? 0;
    if (entry < 0) {
      const group = groupView?.groups[-entry - 1];
      if (!group || !groupView) continue;
      const summary = groupView.subtotals(group);
      items.push(
        <li key={`g:${group.key}`} data-group={group.key} className={`${CARD} bg-muted`}>
          <GroupToggle view={groupView} group={group} />
          <Pairs cols={rest} value={(col) => summary.get(col.id) ?? null} />
        </li>,
      );
      continue;
    }
    const row = rows[entry];
    if (!row || !title) continue;
    items.push(
      <li key={entry} data-row={entry} className={CARD}>
        <div className="flex min-w-0 items-center gap-2">
          {selection ? (
            <RowCheck
              label={selection.labels.row(title.write(row[title.at]))}
              checked={selection.rows.has(entry)}
              onChange={() => selection.onToggle(entry)}
            />
          ) : null}
          <p className="m-0 min-w-0 break-words text-body-large font-emphasis">
            <CellContent col={title} row={row} index={entry} context={context} />
          </p>
        </div>
        <Pairs
          cols={rest}
          value={(col) => <CellContent col={col} row={row} index={entry} context={context} />}
        />
      </li>,
    );
  }
  return (
    <ul aria-label={label} className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">
      {items}
      {totals.map((line) => (
        <li key={line.key} data-total={line.key} data-totals="" className={`${CARD} bg-muted`}>
          <p className="m-0 text-body-large font-emphasis">{line.label}</p>
          <Pairs cols={cols} value={(col) => line.cells.get(col.id) ?? null} />
        </li>
      ))}
    </ul>
  );
}
