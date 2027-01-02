/**
 * Everybody else something happened to, in short columns (ADR 0411): each thing with those it
 * happened to, since when, its figure and how much it changed. Touching one tells it above.
 */
import { LookTile } from "@mixto/widgets-kit/look";
import { FIGURE_TONES } from "@mixto/widgets-kit/plot-columns";
import { cellOf, type FigureColumn, headOf, type Shown } from "./columns";
import { toneClass } from "./front";
import type { Series } from "./news";
import type { FindingsOptions } from "./options";
import {
  type Columns,
  type GroupKey,
  HEAD,
  LIST_PAD,
  MARKED,
  MORE,
  ROW,
  type Row,
  type Section,
} from "./rows";
import type { Sayer } from "./say";
import { Sign } from "./sign";

const FIGURE = "numeric whitespace-nowrap p-0 pl-3 text-right last:pr-card";
const PICK =
  "m-0 block w-full min-w-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-['']";
const GRIDS = ["", "grid-cols-1", "grid-cols-2", "grid-cols-3"] as const;

export interface ListProps {
  readonly list: Columns;
  /** What all those of a group share of since when. */
  readonly since: ReadonlyMap<GroupKey, string>;
  readonly shown: Shown;
  readonly say: Sayer;
  readonly chosen: FindingsOptions;
  /** The one that is told above. */
  readonly top: Series | null;
  /** Nothing can be told of anybody: those that are seen are all of them, and not those with nothing new. */
  readonly untold: boolean;
  /** In how many columns it could go: one on its own does not take the whole width. */
  readonly most: number;
  readonly onPick: (one: Series) => void;
  readonly onOpen: (key: GroupKey) => void;
  readonly onMore: () => void;
}

function Head({
  section: { key, part, isFirst, rows },
  columns,
  of: { say, untold, since: shared },
}: {
  section: Section;
  columns: readonly FigureColumn[];
  of: ListProps;
}) {
  const named =
    key === "all"
      ? say.each
      : key === "quiet"
        ? untold
          ? say.each
          : say.t("quietName")
        : say.kind(key);
  // What goes on from the column before is not named again.
  const name = part > 0 ? "" : named;
  // Since when is under the name of what happened: both are read as one.
  const since = columns.includes("since");
  const kind = key === "all" || key === "quiet" ? null : (rows[0]?.news[0]?.kind ?? null);
  return (
    <tr className={HEAD.row}>
      <th
        scope="colgroup"
        colSpan={since ? 2 : 1}
        className="w-full max-w-0 p-0 pb-1 pl-card text-left align-bottom text-caption font-emphasis"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {kind && part === 0 ? <Sign kind={kind} /> : null}
          <span title={name} className="min-w-0 truncate">
            {name}
          </span>
          {since && part === 0 && shared.has(key) ? (
            <span className="shrink-0 font-regular text-muted-foreground">{shared.get(key)}</span>
          ) : null}
        </span>
      </th>
      {columns
        .filter((column) => column !== "since")
        .map((column) => (
          <th
            key={column}
            scope="col"
            className={`${FIGURE} pb-1 align-bottom text-caption font-regular text-muted-foreground`}
          >
            {isFirst ? headOf(column, say) : ""}
          </th>
        ))}
    </tr>
  );
}

function Line({
  row,
  count,
  isSaid,
  of,
}: {
  row: Row;
  count: number;
  /** Since when is already over it. */
  isSaid: boolean;
  of: ListProps;
}) {
  const { shown, say, chosen, top, onPick } = of;
  const { one } = row;
  const [news] = row.news;
  const isTop = one === top;
  const name = say.name(one);
  const change = one.changes.at(-1) ?? null;
  const classOf = (column: FigureColumn) =>
    column === "change"
      ? say.tone(change) === "quiet"
        ? FIGURE_TONES.quiet
        : toneClass(say.tone(change))
      : column === "figure"
        ? ""
        : "text-muted-foreground";
  return (
    <tr
      data-enter="row"
      data-findings-row={one.at}
      className={`relative ${chosen.showMarks ? MARKED.row : ROW.row} ${isTop ? "bg-primary/10" : "hover:bg-muted"}`}
    >
      <th scope="row" className="w-full max-w-0 p-0 py-0.5 pl-card text-left font-regular">
        <button
          type="button"
          aria-pressed={isTop}
          title={news ? `${name}: ${say.tells(news)}` : name}
          onClick={() => onPick(one)}
          className={PICK}
        >
          <span className="flex min-w-0 items-center gap-2">
            {chosen.showMarks && one.at >= 0 ? (
              <LookTile names={chosen.names} value={one.who} name={name} size="small" />
            ) : null}
            <span className={`line-clamp-2 min-w-0 break-words ${one.at < 0 ? "font-strong" : ""}`}>
              {name}
            </span>
          </span>
        </button>
      </th>
      {shown.columnsIn(count).map((column) => (
        <td key={column} className={`${FIGURE} ${classOf(column)}`}>
          {column === "since" && isSaid ? null : column === "since" && !chosen.together && news ? (
            <span className="inline-flex items-center gap-1.5 align-middle">
              <Sign kind={news.kind} />
              {cellOf(column, row, say)}
            </span>
          ) : (
            cellOf(column, row, say)
          )}
        </td>
      ))}
    </tr>
  );
}

const TELL_MORE =
  "flex w-full cursor-pointer items-center border-0 bg-transparent px-card text-left text-caption text-muted-foreground hover:text-foreground";

export function List(props: ListProps) {
  const { list, since, shown, say, most, onOpen, onMore } = props;
  const { t } = say;
  const count = list.columns.length;
  if (count === 0) return null;
  const columns = shown.columnsIn(count);
  return (
    <div
      data-findings-list=""
      className={`shrink-0 border-t-(length:--mx-border-thin) ${LIST_PAD.pad}`}
    >
      <div
        className={`grid items-start ${GRIDS[count] ?? ""} ${count === 1 && most > 1 ? "max-w-140" : ""}`}
      >
        {list.columns.map((sections, at) => (
          <div
            // A column is its place.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={at}
            className={`min-w-0 ${at > 0 ? "border-l-(length:--mx-border-thin)" : ""}`}
          >
            <table className="w-full border-collapse text-body">
              {sections.map((section) => (
                <tbody key={`${section.key}:${section.part}`} data-findings-group={section.key}>
                  <Head section={section} columns={columns} of={props} />
                  {section.rows.map((row) => (
                    <Line
                      key={row.one.at}
                      row={row}
                      count={count}
                      isSaid={since.has(section.key)}
                      of={props}
                    />
                  ))}
                  {section.hidden > 0 ? (
                    <tr>
                      <td colSpan={columns.length + 1} className="p-0">
                        <button
                          type="button"
                          onClick={() => onOpen(section.key)}
                          className={`${TELL_MORE} ${MORE.row}`}
                        >
                          {t("more", { count: section.hidden })}
                        </button>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              ))}
            </table>
          </div>
        ))}
      </div>
      {list.hidden > 0 ? (
        <button type="button" onClick={onMore} className={`${TELL_MORE} ${MORE.row}`}>
          {t("moreNews", { count: list.hidden })}
        </button>
      ) : null}
    </div>
  );
}
