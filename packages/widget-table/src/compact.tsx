/**
 * The compact table (ADR 0450): rows of one line, each figure with its change beside it, and behind
 * the column the rows are sorted by, the outline its figures draw. Its widths come from what is
 * written (`fit.ts`) and are measured in the browser: until then, and in the page that arrives, the
 * columns take what their cells ask for.
 *
 * Like the other look, of its rows only those in sight are drawn, and what opens under a row is made
 * of lines as tall as a row (`details.ts`).
 */
import type { RowSelection } from "@mixto/widgets-kit/control";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type About, aboutCell, aboutColumn, aboutSum } from "./about";
import { type CardContent, type CardHandle, PointerCard } from "./card";
import {
  type CellContext,
  Drawn,
  Initials,
  NameDrawing,
  RowCheck,
  type Selection,
  sumTexts,
  type TableColumn,
  UnderBar,
  Value,
} from "./cell";
import {
  Arrow,
  BETWEEN,
  CELL,
  ChangeText,
  CompactContent,
  Gap,
  GroupName,
  HeadWords,
  HOVER,
  LINE,
  MEASURED,
  PINNED,
  type Placed,
  placed,
  ROWS,
  Strut,
  SumCells,
  TALL_ROWS,
  TINT,
  TOUCHABLE_ROWS,
  TouchSign,
  Tracks,
  useSigns,
} from "./compact-parts";
import { DetailRow } from "./detail-row";
import { detailOf, isDetail, isUnder, type Opens, withDetails } from "./details";
import { type Facts, factsOf, figureAt } from "./facts";
import { type FitColumn, type FitTrack, fitColumns, type Side } from "./fit";
import {
  GroupToggle,
  type GroupView,
  NO_SCROLL_ANCHOR,
  type SortedBy,
  type TotalRow,
  type Totals,
} from "./grid";
import { type Letter, leftBeside, measured, shownText } from "./measure";
import type { FactChoice, RowSpace, SortOf } from "./options";
import { FIRST_PAINT_ROWS, rowWindow, safeLink } from "./rows";
import { LETTER, LETTERS, useSeen } from "./seen";
import { laneOf, type Outlined, OutlineStretch } from "./silhouette";

/** What touching a row does: it opens, or the page is filtered by it. */
export type RowTouch =
  | { readonly does: "open" }
  | { readonly does: "filter"; readonly rows: RowSelection };

export interface CompactProps {
  readonly label: string;
  readonly cols: readonly TableColumn[];
  /** The same columns with their figures written short, for when they do not fit whole. */
  readonly shorter: readonly TableColumn[] | null;
  readonly rows: readonly (readonly unknown[])[];
  /** There are more rows than those that arrived: nothing is said of all of them together. */
  readonly truncated: boolean;
  /** What is drawn in this stretch (`groupEntries`): rows and group headers. */
  readonly entries: ArrayLike<number>;
  readonly offset: number;
  readonly total: number;
  readonly groupView: GroupView | null;
  readonly sort: SortedBy | null;
  /** `null`: it cannot be sorted. */
  readonly onSort: ((column: TableColumn, of: SortOf) => void) | null;
  readonly totals: readonly TotalRow[];
  readonly totalsFirst: boolean;
  /** Only the visible rows are drawn, within an area with this maximum height. */
  readonly virtual: boolean;
  readonly heightClass: string;
  readonly pinFirst: boolean;
  readonly context: CellContext;
  readonly selection: Selection | null;
  readonly touch: RowTouch | null;
  readonly showHeader: boolean;
  readonly rowSpace: RowSpace;
  readonly striped: boolean;
  /** Nothing goes below the table: in a cell it reaches the bottom edge. */
  readonly flush: boolean;
  /** Whose initials each row starts with. */
  readonly initials: TableColumn | null;
  readonly outline: Outlined | null;
  /** What is told of a figure on pointing at it and on opening its row, in its order. */
  readonly told: readonly FactChoice[];
  /** A card follows the pointer. */
  readonly pointed: boolean;
  /** When it changes, the rows are others or go in another order: the area goes back to the top. */
  readonly from: string;
}

/**
 * A text that fits leaves two pixels (`fit.ts`). With less than one it may already be cut: what the
 * browser draws is not to the tenth what it says it measures.
 */
const SPARE = 1;
/** What goes before a name: its initials, its box, and the step of what is in a group. */
const LEAD = { mark: 26, check: 26, step: 16, sign: 20 } as const;

export function Compact({
  label,
  cols: whole,
  shorter,
  rows,
  truncated,
  entries: given,
  offset,
  total,
  groupView,
  sort,
  onSort,
  totals,
  totalsFirst,
  virtual,
  heightClass,
  pinFirst,
  context,
  selection,
  touch,
  showHeader,
  rowSpace,
  striped,
  flush,
  initials,
  outline,
  told,
  pointed,
  from,
}: CompactProps) {
  const t = useTranslations("widgets.table");
  const signOf = useSigns();
  const box = useRef<HTMLElement | null>(null);
  const shell = useRef<HTMLDivElement | null>(null);
  const card = useRef<CardHandle>(null);
  const seen = useSeen(box);
  const [first, setFirst] = useState(0);
  const [visible, setVisible] = useState(FIRST_PAINT_ROWS);
  /** The open rows hold for the rows they were opened with. */
  const [opened, setOpened] = useState<{ rows: unknown; set: ReadonlySet<number> }>({
    rows: null,
    set: new Set(),
  });
  const open = opened.rows === rows ? opened.set : NONE;

  // ── How wide each column is ─────────────────────────────────────────────────────
  const head = whole[0];
  const ownMark =
    head !== undefined && ["tile", "avatar", "glyph", "square"].includes(head.own.display);
  const hasMark = ownMark || initials !== null;
  const lead =
    (selection ? LEAD.check : 0) +
    (hasMark ? LEAD.mark : touch?.does === "filter" ? LEAD.sign : 0) +
    (groupView ? LEAD.step : 0);
  const letters = seen?.letters ?? null;
  const signs = whole.map(signOf).join("|");
  const { trends, trendKeyAt, comparable, texts } = context;
  /** What each column asks for. It looks at all the rows: only when they or the letters change. */
  const asking = useMemo(() => {
    if (letters === null) return null;
    const { ruler, scale, size } = letters;
    const asked = (cols: readonly TableColumn[]) =>
      cols.map((col, at) =>
        measured(col, rows, {
          ruler,
          scale,
          size,
          context: { trends, trendKeyAt, comparable, texts },
          name: at === 0 && !col.figure ? lead : null,
          sign: signs.split("|")[at] ?? "",
          clean: (text) => (col.change !== null ? texts.points(text) : text),
        }),
      );
    const short = shorter && whole.map((col) => shorter.find(({ id }) => id === col.id) ?? col);
    let askingLess: readonly FitColumn[] | null = null;
    return {
      ruler,
      scale,
      whole: asked(whole),
      short,
      less: (cols: readonly TableColumn[]) => {
        askingLess ??= asked(cols);
        return askingLess;
      },
    };
  }, [letters, whole, shorter, rows, trends, trendKeyAt, comparable, texts, lead, signs]);
  const laid = useMemo(() => {
    if (asking === null || seen === null) return null;
    const { ruler, scale, short } = asking;
    const { width, card } = seen;
    const sums = [
      ...totals.map(({ cells }) => cells),
      ...(groupView?.groups.map((group) => groupView.subtotals(group)) ?? []),
    ];
    const place = (cols: readonly TableColumn[], asked: readonly FitColumn[]) => {
      // A total is a figure like the others, in a stronger letter.
      const columns = asked.map((column, at) => {
        const col = cols[at];
        if (!col || !column.figure) return column;
        let { widest, beside } = column;
        for (const cells of sums) {
          const sum = cells.get(col.id);
          if (sum === undefined) continue;
          const { figure, change } = sumTexts(col, sum);
          widest = Math.max(widest, ruler(figure, "strong") / scale + leftBeside(col));
          if (beside > 0) beside = Math.max(beside, ruler(change?.text ?? "", "head") / scale);
        }
        return { ...column, widest, beside };
      });
      const fit = fitColumns({
        width,
        columns,
        card,
        widthOf: (text) => ruler(text, "head") / scale,
      });
      return { cols, asked, fit };
    };
    const first = place(whole, asking.whole);
    if (short === null || first.fit.total <= width) return first;
    const second = place(short, asking.less(short));
    return second.fit.total < first.fit.total ? second : first;
  }, [asking, seen, whole, totals, groupView]);
  const fit = laid?.fit ?? null;
  const cols = laid?.cols ?? whole;
  const shown = placed(cols, fit);
  const narrow = fit?.narrow ?? false;
  const name = shown[0];
  /**
   * On a narrow table a name that does not fit in a line goes in two. With the mouse that makes all
   * the rows taller, so it takes more than one name in ten: the card says the rest.
   */
  const names = laid?.asked[0];
  const long = (seen?.coarse ? names?.widest : names && names.most - 2) ?? 0;
  const twoLines =
    narrow &&
    name !== undefined &&
    !name.col.figure &&
    long > (name.track?.room ?? 0) - lead - SPARE;

  // ── What is known of each column ────────────────────────────────────────────────
  const facts = useMemo(() => {
    const known = new Map<TableColumn, Facts>();
    return (col: TableColumn): Facts => {
      let found = known.get(col);
      if (!found) {
        found = factsOf(rows, (row, index) => figureAt(col, row, index));
        known.set(col, found);
      }
      return found;
    };
  }, [rows]);
  /** In the card there is room for the whole figure. */
  const entire = (col: TableColumn) => whole.find(({ id }) => id === col.id) ?? col;

  /** The width a text takes, in the same pixels as the widths. */
  const wide = (text: string, letter: Letter) =>
    letters === null ? 0 : letters.ruler(text, letter) / letters.scale;
  /** The air at a side of a cell, in what the table is measured in. */
  const airOf = (side: Side) => (side === "card" ? (seen?.card ?? 0) : side);
  /** How much of a name is seen: on a narrow table it goes in two lines, which break where they can. */
  const nameRoom = (track: FitTrack) => (track.room - lead) * (twoLines ? 1.75 : 1);
  const isCut = (text: string, place: Placed) => {
    if (place.track === null || place.col.figure) return false;
    const room = place === name ? nameRoom(place.track) : place.track.room;
    return wide(text, "figure") > room - SPARE;
  };

  // ── What is drawn ───────────────────────────────────────────────────────────────
  const compares = (col: TableColumn) => col.figure && col.column.role === "measure";
  const opens: Opens = {
    nameLines: (row) => {
      const values = rows[row];
      if (!name || !values || seen === null) return 0;
      const text = shownText(name.col, values, row);
      if (!isCut(text, name)) return 0;
      const lines = Math.ceil(wide(text, "small") / Math.max(120, seen.width - 64));
      return Math.ceil((lines * 16 + 10) / (seen.row / seen.letters.scale || 28));
    },
    under: told.flatMap(({ says }) =>
      isUnder(says) &&
      shown.some(
        ({ col }) =>
          compares(col) && (says !== "before" || (col.moved !== null && col.said === null)),
      ) &&
      (says === "before" || (!truncated && rows.length > 1))
        ? [says]
        : [],
    ),
    listed: narrow ? shown.length - 1 : 0,
  };
  /** How each thing that is told is called. */
  const nameOf = ({ says, name: own }: FactChoice, over = false) =>
    own || t(`facts.${over ? "over" : says}`);
  const ranked = (rank: number, of: number | null) =>
    of === null
      ? t("rankIs", { rank: context.count(rank) })
      : t("rankOf", { rank: context.count(rank), total: context.count(of) });
  const entries = touch?.does === "open" ? withDetails(given, open, opens) : given;
  const count = entries.length;
  const part = virtual ? rowWindow(count, first, visible) : { start: 0, end: count };
  const span = Math.max(
    1,
    shown.reduce((cells, { beside }) => cells + (beside ? 2 : 1), 0),
  );

  useEffect(() => {
    const element = box.current;
    if (!element || !virtual || seen === null || seen.row === 0) return;
    const measure = () => setVisible(Math.ceil(element.clientHeight / seen.row));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtual, seen]);

  /** Whether there is more at the sides: the name gets its edge, and the end fades. */
  const sides = () => {
    const [area, around] = [box.current, shell.current];
    if (!area || !around) return;
    around.dataset.moved = String(area.scrollLeft > 0);
    around.dataset.more = String(area.scrollWidth - area.clientWidth - area.scrollLeft > 2);
  };
  useLayoutEffect(sides);
  const [origin, setOrigin] = useState(from);
  if (origin !== from) {
    setOrigin(from);
    setFirst(0);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: `from` is what sends it to the top
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = 0;
    card.current?.say(null, 0, 0);
  }, [from]);

  // ── The outline ─────────────────────────────────────────────────────────────────
  const outlinedAt = outline ? shown.find(({ col }) => col.id === outline.col.id) : undefined;
  const lane =
    outline && outlinedAt?.track && laid
      ? laneOf(outline, {
          left: airOf(outlinedAt.track.left),
          room: outlinedAt.track.room,
          // Of its rows only: behind a total nothing is drawn.
          widest: laid.asked.find(({ id }) => id === outline.col.id)?.widest ?? 0,
        })
      : undefined;
  const stretch = (row: readonly unknown[], index: number, next: number | undefined) => {
    if (!outline || lane === null || (lane === undefined && outline.onlyRoomy)) return null;
    const after = next === undefined || next < 0 || isDetail(next) ? undefined : rows[next];
    return (
      <OutlineStretch
        outline={outline}
        lane={lane}
        across={outlinedAt?.track?.width ?? 100}
        row={row}
        index={index}
        next={after && next !== undefined ? outline.at(after, next) : null}
      />
    );
  };

  // ── What a cell says ────────────────────────────────────────────────────────────
  /** The first column names its rows, also with a number: it goes at the end only if it is chosen. */
  const ends = (col: TableColumn) => (col === name?.col ? col.own.align === "end" : col.end);
  const align = (col: TableColumn) => (ends(col) ? "text-right" : "text-left");
  const pinned = (tint: keyof typeof TINT, hover: boolean) =>
    `${PINNED} ${TINT[tint].pinned} ${hover ? HOVER.pinned : ""} group-data-[moved=true]/table:border-r-(length:--mx-border-thin)`;
  const sumCells = (sums: Totals, quiet: boolean) =>
    shown.map(({ col, left, right, beside }, at) => {
      if (at === 0) return null;
      const sum = sums.get(col.id);
      const { figure, change } = sum === undefined ? NOTHING : sumTexts(col, sum);
      return (
        <SumCells
          key={col.id}
          at={at}
          left={left}
          right={right}
          beside={beside}
          align={align(col)}
          quiet={quiet}
          figure={
            col.change !== null && change ? (
              <ChangeText written={change} col={col} context={context} unit />
            ) : (
              <UnderBar col={col}>{figure}</UnderBar>
            )
          }
          change={
            beside && change ? <ChangeText written={change} col={col} context={context} /> : null
          }
        />
      );
    });

  /** What a row says in a column. `marked`: its mark is drawn apart. */
  const says = (col: TableColumn, row: readonly unknown[], entry: number, marked = false) =>
    col.change !== null ? (
      <ChangeText
        written={col.change.written(row[col.at], col.other(row, entry))}
        col={col}
        context={context}
        unit
      />
    ) : marked ? (
      <Value col={col} value={row[col.at]} judged={row[col.toneAt]} texts={texts} />
    ) : (
      <CompactContent col={col} row={row} index={entry} context={context} />
    );

  const nameCell = (place: Placed, row: readonly unknown[], entry: number, on: boolean) => {
    const { col } = place;
    const value = row[col.at];
    const text = shownText(col, row, entry);
    const isOpen = open.has(entry);
    const filters = touch?.does === "filter";
    const sign = filters && !col.figure ? <TouchSign on={on} className="absolute inset-0" /> : null;
    const marked = ownMark ? (
      <NameDrawing col={col} value={value} />
    ) : initials ? (
      <Initials
        name={initials.write(row[initials.at])}
        chosen={on}
        over={
          filters ? (
            <TouchSign
              on={on}
              className={`absolute inset-0 ${on ? "bg-primary" : "bg-muted text-foreground"}`}
            />
          ) : null
        }
      />
    ) : filters && !col.figure ? (
      <span className="relative size-3.5 shrink-0 text-muted-foreground">{sign}</span>
    ) : null;
    const words = (
      <span
        className={
          twoLines
            ? "line-clamp-2 min-w-0 whitespace-normal break-words text-support leading-(--mx-text-caption-line)"
            : "min-w-0 truncate"
        }
      >
        {says(col, row, entry, ownMark)}
      </span>
    );
    const link = col.own.display === "link" && safeLink(value) !== null;
    const inside = `flex w-full min-w-0 items-center gap-1.5 ${ends(col) ? "justify-end text-right" : "text-left"}`;
    const opened = touch?.does === "open" ? isOpen : undefined;
    const pressed = filters ? on : undefined;
    const content =
      touch === null ? (
        <span
          data-name=""
          className={`${inside} ${CLEAR}`}
          tabIndex={isCut(text, place) ? 0 : undefined}
        >
          {marked}
          {link ? <Drawn col={col} row={row} index={entry} context={context} /> : words}
        </span>
      ) : link ? (
        // The link is one thing, and touching its row another.
        <span className={inside}>
          <button
            type="button"
            data-name=""
            aria-expanded={opened}
            aria-pressed={pressed}
            aria-label={text}
            className={NAME_BUTTON}
          >
            {marked ?? <Arrow up={isOpen} className="" />}
          </button>
          <Drawn col={col} row={row} index={entry} context={context} />
        </span>
      ) : (
        <button
          type="button"
          data-name=""
          aria-expanded={opened}
          aria-pressed={pressed}
          className={`${inside} ${NAME_BUTTON}`}
        >
          {marked}
          {words}
        </button>
      );
    return (
      <span className={`flex min-w-0 items-center gap-1.5 ${groupView ? "pl-4" : ""}`}>
        {selection ? (
          <span
            className={`shrink-0 pointer-coarse:opacity-100 @max-cell-lg:opacity-100 ${
              selection.rows.size > 0
                ? ""
                : "opacity-0 has-focus-visible:opacity-100 group-hover/row:opacity-100"
            }`}
          >
            <RowCheck
              label={selection.labels.row(text)}
              checked={selection.rows.has(entry)}
              onChange={() => selection.onToggle(entry)}
              inRow
            />
          </span>
        ) : null}
        {content}
      </span>
    );
  };

  const saidIn = (
    place: Placed,
    at: number,
    row: readonly unknown[],
    entry: number,
    on: boolean,
  ) => {
    const { col } = place;
    const named = at === 0 && (!col.figure || touch !== null || selection !== null);
    const content = named ? nameCell(place, row, entry, on) : says(col, row, entry);
    // Over its outline; and a text that is not a name is cut.
    return at === 0 && !col.figure ? (
      content
    ) : (
      <span className={`relative ${!col.figure && at > 0 ? "block truncate" : ""}`}>{content}</span>
    );
  };

  const body: ReactNode[] = [];
  // A row is called by its place among the rows, without what is open over it.
  let before = 0;
  if (entries !== given) {
    for (let i = 0; i < part.start; i += 1) if (isDetail(entries[i] ?? 0)) before += 1;
  }
  for (let i = part.start; i < part.end; i += 1) {
    const entry = entries[i] ?? 0;
    if (isDetail(entry)) {
      before += 1;
      const detail = detailOf(entry);
      const after = entries[i + 1];
      const ends = after === undefined || !isDetail(after) || detailOf(after).row !== detail.row;
      body.push(
        <DetailRow
          key={`d:${entry}`}
          detail={detail}
          ends={ends}
          lines={detail.kind === "name" && detail.at === 0 ? opens.nameLines(detail.row) : 0}
          shown={shown}
          span={span}
          row={rows[detail.row] ?? []}
          facts={facts}
          across={seen?.width ?? 0}
          narrow={narrow}
          context={context}
          name={nameOf}
          told={told}
          ranked={truncated || !told.some(({ says }) => says === "rank") ? null : ranked}
          fits={(text, room) => wide(text, "small") <= room + 1}
        />,
      );
      continue;
    }
    const index = offset + i - before + 2 + (totalsFirst ? totals.length : 0);
    if (entry < 0) {
      const group = groupView?.groups[-entry - 1];
      if (!group || !groupView || !name) continue;
      body.push(
        <tr
          key={`g:${group.key}`}
          aria-rowindex={index}
          data-group={String(group.value ?? "")}
          data-enter="row"
        >
          <th
            scope="row"
            className={`${CELL} ${BETWEEN} text-left ${name.left} ${name.right} ${pinFirst ? pinned("none", false) : ""}`}
            {...(name.beside ? { colSpan: 2 } : {})}
          >
            <GroupToggle view={groupView} group={group} />
          </th>
          {sumCells(groupView.subtotals(group), false)}
        </tr>,
      );
      continue;
    }
    const row = rows[entry];
    if (!row) continue;
    const on = touch?.does === "filter" && touch.rows.isChosen(row);
    const picked = selection?.rows.has(entry) ?? false;
    const isOpen = touch?.does === "open" && open.has(entry);
    const tint =
      on || picked || isOpen
        ? "on"
        : striped && (offset + i - before) % 2 === 1
          ? "stripe"
          : "none";
    const hover = tint !== "on";
    body.push(
      <tr
        key={entry}
        aria-rowindex={index}
        data-row={entry}
        data-enter="row"
        data-shown={on || undefined}
        {...(selection ? { "aria-selected": picked } : {})}
        className={`group/row motion-colors ${touch ? "cursor-pointer" : ""} ${TINT[tint].row} ${hover ? HOVER.row : ""}`}
      >
        {shown.map((place, at) => {
          const { col, left, right, beside } = place;
          const value = row[col.at];
          const background =
            outline && outlinedAt === place ? stretch(row, entry, entries[i + 1]) : null;
          const Cell = at === 0 ? "th" : "td";
          const text = !col.figure && at > 0;
          const cells = [
            <Cell
              key={col.id}
              data-at={at}
              {...(at === 0 ? { scope: "row" } : {})}
              className={`${CELL} ${BETWEEN} ${at > 0 ? "relative" : ""} ${left} ${beside ? "pr-0" : right} ${align(col)} ${text ? "text-muted-foreground" : ""} ${at === 0 && pinFirst ? pinned(tint, hover) : ""} ${col.change !== null ? "text-caption" : ""}`}
            >
              {background}
              {saidIn(place, at, row, entry, on)}
            </Cell>,
          ];
          if (beside) {
            cells.push(
              <td
                key={`${col.id}:change`}
                data-at={at}
                className={`${CELL} ${BETWEEN} text-right text-caption ${right} ${place.track ? "pl-0" : "pl-2.5"}`}
              >
                {value === null || value === undefined ? null : (
                  <ChangeText
                    written={
                      col.moved?.written(value, col.previous?.(entry)) ?? { change: null, text: "" }
                    }
                    col={col}
                    context={context}
                  />
                )}
              </td>,
            );
          }
          return cells;
        })}
      </tr>,
    );
  }

  // ── The names of the columns ────────────────────────────────────────────────────
  const grouped = shown.some(({ col }) => col.own.group !== "");
  const over = shown.reduce<{ group: string; cells: number; place: Placed; last: Placed }[]>(
    (all, place) => {
      const before = all.at(-1);
      const cells = place.beside ? 2 : 1;
      if (before && all.length > 1 && before.group === place.col.own.group) {
        before.cells += cells;
        before.last = place;
      } else all.push({ group: place.col.own.group, cells, place, last: place });
      return all;
    },
    [],
  );
  /** The name over some columns stays beside the fixed one, while it has room over its own. */
  const staysBeside = (group: string, { track }: Placed, { track: end }: Placed) => {
    if (!pinFirst || !fit || !name?.track || !track || !end || track === name.track) return null;
    const own = fit.tracks
      .slice(fit.tracks.indexOf(track), fit.tracks.indexOf(end) + 1)
      .reduce((all, one) => all + one.width + one.beside, -airOf(track.left) - airOf(end.right));
    return wide(group, "head") > own
      ? null
      : { behind: name.track.width + name.track.beside + airOf(track.left), own };
  };
  const sortedAs = (col: TableColumn, of: SortOf) =>
    sort?.id === col.id && sort.of === of ? sort.direction : "none";
  const button = (col: TableColumn, of: SortOf, content: ReactNode, named?: string) => {
    const direction = sortedAs(col, of);
    const sorted = direction !== "none";
    const arrow = (
      <Arrow
        up={direction === "ascending"}
        className={ends(col) ? "absolute left-0.5 bottom-1.5" : ""}
      />
    );
    const look = `relative -mx-1 inline-block rounded-theme-small px-1 py-0.5 align-bottom ${
      sorted ? "font-emphasis text-foreground" : ""
    } ${sorted && ends(col) ? "-ml-4 pl-4" : ""}`;
    if (!onSort) {
      return (
        <span className={look}>
          {content}
          {named === undefined ? null : <span className="sr-only">{named}</span>}
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onSort(col, of)}
        data-sort={of}
        {...(named === undefined ? {} : { "aria-label": named })}
        // What is touched is bigger than what is written.
        className={`${look} motion-colors cursor-pointer text-inherit before:absolute before:-inset-x-0.5 before:-inset-y-1.5 hover:bg-foreground/6 hover:text-foreground`}
      >
        {sorted && ends(col) ? arrow : null}
        {content}
        {sorted && !ends(col) ? (
          <span className="ml-1 inline-block align-middle">{arrow}</span>
        ) : null}
      </button>
    );
  };
  const HEAD = `align-bottom font-regular text-caption text-muted-foreground whitespace-nowrap ${LINE} pb-0.5`;
  const heads = shown.map((place, at) => {
    const { col, track, left, right, beside } = place;
    const lines = track?.head ?? [col.label];
    const named = Math.max(...lines.map((line) => wide(line, "head")));
    const words = <HeadWords key="words" col={col} lines={lines} known={track !== null} />;
    const of: SortOf = col.change !== null && col.change === col.moved ? "change" : "value";
    const mark =
      outline?.mark && outline.mark.text !== "" && outlinedAt === place && lane?.roomy && track
        ? markPlace(lane, outline.mark, wide(outline.mark.text, "small"), track.room - named - 16)
        : null;
    return [
      <th
        key={col.id}
        scope="col"
        data-head={at}
        aria-sort={sortedAs(col, of)}
        className={`${HEAD} relative ${left} ${beside ? "pr-0" : right} ${align(col)} ${at === 0 && pinFirst ? `${pinned("none", false)} z-3` : ""}`}
      >
        {mark === null ? null : (
          <span className="pointer-events-none absolute bottom-1 left-0 flex text-muted-foreground">
            <Strut of={mark} />
            {outline?.mark?.text}
          </span>
        )}
        {at === 0 && selection ? (
          <span className="flex items-end gap-1.5">
            <RowCheck
              label={selection.labels.all}
              checked={selection.all === "all"}
              indeterminate={selection.all === "some"}
              onChange={selection.onToggleAll}
              inRow
            />
            {button(col, of, words)}
          </span>
        ) : (
          button(col, of, words)
        )}
      </th>,
      beside ? (
        <th
          key={`${col.id}:change`}
          scope="col"
          data-head={at}
          aria-sort={sortedAs(col, "change")}
          className={`${HEAD} text-right ${right} ${track ? "pl-0" : "pl-2.5"}`}
        >
          {button(
            col,
            "change",
            <span aria-hidden="true">{signOf(col)}</span>,
            onSort ? t("sortByChange", { name: col.label }) : t("changeOf", { name: col.label }),
          )}
        </th>
      ) : null,
    ];
  });
  const sums = totals.map((line, i) => (
    <tr
      key={line.key}
      data-total={line.key}
      aria-rowindex={totalsFirst ? 2 + i : total + 2 + i}
      className={i === 0 ? "font-strong" : "text-muted-foreground"}
    >
      <th
        scope="row"
        {...(name?.beside ? { colSpan: 2 } : {})}
        className={`h-(--mx-table-row-height) py-0 text-left whitespace-nowrap ${name?.left ?? ""} ${name?.right ?? ""} ${totalsFirst ? LINE : "border-t-(length:--mx-border-thin)"} border-border-strong ${i === 0 ? "font-strong" : "font-regular"} ${pinFirst ? pinned("none", false) : ""}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate">{line.label}</span>
          {line.onClear ? (
            <button
              type="button"
              aria-label={t("clearSelection")}
              onClick={line.onClear}
              className="motion-colors inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-theme-small text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                className="size-3 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
              >
                <path d="M3 3l6 6M9 3l-6 6" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </span>
      </th>
      {sumCells(line.cells, i > 0)}
    </tr>
  ));

  // ── Touching and pointing ───────────────────────────────────────────────────────
  const onClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    const row = target.closest<HTMLElement>("tr[data-row]");
    if (!row || !touch || target.closest("a, input, label")) return;
    // Whoever is taking a text with the mouse is not touching the row.
    if (event.detail > 0 && String(getSelection()) !== "") return;
    const entry = Number(row.dataset.row);
    card.current?.say(null, 0, 0);
    if (touch.does === "filter") {
      touch.rows.pick(entry);
      return;
    }
    const next = new Set(open);
    if (!next.delete(entry)) next.add(entry);
    setOpened({ rows, set: next });
  };
  const at = useRef("");
  const say = (key: string, x: number, y: number, content: () => CardContent | null) => {
    if (at.current === key) {
      card.current?.move(x, y);
      return;
    }
    at.current = key;
    card.current?.say(content(), x, y);
  };
  const quiet = () => {
    at.current = "";
    card.current?.say(null, 0, 0);
  };
  const totalOf = (col: TableColumn): unknown => {
    const sum = totals.find(({ key }) => key === "all")?.cells.get(col.id);
    return sum && "text" in sum && sum.adds ? sum.value : undefined;
  };
  const about: About = {
    told,
    named: nameOf,
    ranked,
    context,
    facts,
    truncated,
    totalOf,
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const target = event.target as Element;
    const { clientX: x, clientY: y } = event;
    const column = target.closest<HTMLElement>("th[data-head]");
    if (column) {
      const place = shown[Number(column.dataset.head)];
      say(`h:${column.dataset.head}`, x, y, () =>
        pointed && place && compares(place.col) ? aboutColumn(entire(place.col), about) : null,
      );
      return;
    }
    const cell = target.closest<HTMLElement>("[data-at]");
    const line = target.closest<HTMLElement>("tr");
    const place = cell ? shown[Number(cell.dataset.at)] : undefined;
    if (!cell || !line || !place || !name) {
      quiet();
      return;
    }
    const entry = line.dataset.row === undefined ? null : Number(line.dataset.row);
    const row = entry === null ? undefined : rows[entry];
    const key = `${line.dataset.row ?? line.dataset.total ?? `g${line.dataset.group}`}:${cell.dataset.at}`;
    say(key, x, y, () => {
      if (entry === null || !row) {
        const totalLine = totals.find((one) => one.key === line.dataset.total);
        const group = groupView?.groups.find(
          (one) => String(one.value ?? "") === line.dataset.group,
        );
        const cells = totalLine?.cells ?? (group && groupView?.subtotals(group));
        const title = totalLine?.label ?? (group && groupView?.keyColumn?.write(group.value)) ?? "";
        const sum = cells?.get(place.col.id);
        return pointed && sum && compares(place.col)
          ? aboutSum(title, entire(place.col), sum, about)
          : null;
      }
      const title = shownText(name.col, row, entry);
      if (!compares(place.col)) {
        const text = shownText(place.col, row, entry);
        return isCut(text, place) ? { title: text, lines: [] } : null;
      }
      return pointed ? aboutCell(title, entire(place.col), row, entry, about) : null;
    });
  };
  // ── The keyboard ────────────────────────────────────────────────────────────────
  /** The row that is to have the focus; one that is far is not drawn until the table gets there. */
  const going = useRef<number | null>(null);
  /** Scrolling takes away the row that has the focus: the table keeps it, and not the page. */
  const leaving = useRef(false);
  const arrive = () => {
    const area = box.current;
    if (!area) return;
    if (going.current !== null) {
      const button = area.querySelector<HTMLElement>(`tr[data-row="${going.current}"] [data-name]`);
      const line = button?.closest("tr");
      if (!button || !line) return;
      going.current = null;
      // Before it has the focus: the card beside it goes where the row ends up.
      const head = area.querySelector("thead")?.getBoundingClientRect().bottom ?? 0;
      const foot = area.querySelector("tfoot")?.offsetHeight ?? 0;
      const last = area.getBoundingClientRect().top + area.clientHeight - foot;
      const { top, bottom } = line.getBoundingClientRect();
      if (top < head) area.scrollTop -= head - top;
      else if (bottom > last) area.scrollTop += bottom - last;
      button.scrollIntoView?.({ block: "nearest" });
      button.focus({ preventScroll: true });
    } else if (leaving.current && document.activeElement === document.body) {
      area.focus({ preventScroll: true });
    }
    leaving.current = false;
  };
  useLayoutEffect(arrive);
  /** From the name of a row, the keys that move go to another row. */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") quiet();
    const line = (event.target as Element).closest<HTMLElement>("tr[data-row]");
    if (touch === null || !line || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target as Element).matches("[data-name]")) return;
    const from = Array.prototype.indexOf.call(entries, Number(line.dataset.row));
    const screen = Math.max(1, visible - 2);
    const steps: Readonly<Record<string, number>> = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: screen,
      PageUp: -screen,
      Home: -count,
      End: count,
    };
    const step = steps[event.key];
    if (step === undefined || from < 0) return;
    event.preventDefault();
    const way = Math.sign(step);
    let to = Math.min(count - 1, Math.max(0, from + step));
    // What is not a row is passed by; and at an end, the last one before it.
    const isRow = (at: number) => (entries[at] ?? -1) >= 0 && !isDetail(entries[at] ?? 0);
    while (to >= 0 && to < count && !isRow(to)) to += way;
    if (to < 0 || to >= count) {
      to -= way;
      while (to !== from && !isRow(to)) to -= way;
    }
    going.current = entries[to] ?? null;
    arrive();
    if (going.current !== null) setFirst(to);
  };
  /** With the keyboard, what is cut in the row of what has the focus is read beside it. */
  const sayFocused = (target: HTMLElement) => {
    const line = target.closest<HTMLElement>("tr[data-row]");
    if (!line || !target.matches("[data-name]:focus-visible")) return;
    const entry = Number(line.dataset.row);
    const row = rows[entry];
    if (!row || !name) return;
    const cut = shown.flatMap((place) => {
      const text = shownText(place.col, row, entry);
      return isCut(text, place) ? [{ place, text }] : [];
    });
    const title = cut.find(({ place }) => place === name)?.text;
    const rest = cut.filter(({ place }) => place !== name);
    if (title === undefined && rest.length === 0) return;
    const { left, bottom } = target.getBoundingClientRect();
    at.current = FOCUSED;
    card.current?.say(
      {
        title: title ?? shownText(name.col, row, entry),
        lines: rest.map(({ place, text }) => ({ name: place.col.label, text })),
      },
      left,
      bottom - 8,
    );
  };

  const zone = (
    <section
      ref={box}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box with scrolling is operated with the keyboard
      tabIndex={0}
      data-virtual={virtual || undefined}
      onScroll={(event) => {
        sides();
        const area = event.currentTarget;
        const focused = document.activeElement;
        const inside = focused instanceof HTMLElement && area.contains(focused);
        // The card of the pointer is of what was under it; the other one goes with its row.
        if (inside && at.current === FOCUSED) sayFocused(focused);
        else quiet();
        if (!virtual || !seen || seen.row <= 0) return;
        const top = Math.floor(area.scrollTop / seen.row);
        if (top === first) return;
        leaving.current = inside;
        setFirst(top);
      }}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerLeave={quiet}
      onFocus={(event) => sayFocused(event.target)}
      onBlur={quiet}
      className={`relative min-w-0 overflow-auto overscroll-contain ${twoLines ? TALL_ROWS : ROWS[rowSpace]} ${TOUCHABLE_ROWS} ${showHeader ? "border-t-(length:--mx-border-thin)" : ""} ${
        virtual
          ? `${heightClass} ${NO_SCROLL_ANCHOR} in-data-mx-cell:absolute in-data-mx-cell:inset-x-0 in-data-mx-cell:top-0 in-data-mx-cell:max-h-full`
          : ""
      } ${flush ? "in-data-mx-cell:rounded-b-theme-large" : ""}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none invisible absolute h-0 w-0 overflow-hidden whitespace-nowrap"
      >
        {LETTERS.map((letter) => (
          <span key={letter} data-measure={letter} className={LETTER[letter]} />
        ))}
        <span data-measure="card" className="inline-block w-card" />
        <span data-measure="row" className="inline-block w-(--mx-table-row-height)" />
      </div>
      <table
        aria-rowcount={total + 1 + totals.length}
        className={`numeric border-separate border-spacing-0 text-body ${fit ? MEASURED : "w-full"}`}
      >
        <thead className={`sticky top-0 layer-sticky bg-card`}>
          {fit ? <Tracks tracks={fit.tracks} /> : null}
          {showHeader && grouped ? (
            <tr>
              {over.map(({ group, cells, place, last }, at) => (
                <th
                  key={place.col.id}
                  colSpan={cells}
                  {...(group === "" ? {} : { scope: "colgroup" as const })}
                  className={`h-6 pb-0 text-left align-bottom text-caption font-regular text-muted-foreground ${place.left} ${last.right} ${at === 0 && pinFirst ? `${pinned("none", false)} z-3` : ""}`}
                >
                  {group === "" ? null : (
                    <GroupName name={group} stays={staysBeside(group, place, last)} />
                  )}
                </th>
              ))}
            </tr>
          ) : null}
          {showHeader ? (
            <tr aria-rowindex={1} className={fit?.split ? "h-10" : "h-7 pointer-coarse:h-9"}>
              {heads}
            </tr>
          ) : (
            <tr aria-rowindex={1}>
              {shown.map(({ col, beside }) => (
                <th key={col.id} scope="col" className="p-0" colSpan={beside ? 2 : 1}>
                  <span className="sr-only">{col.label}</span>
                </th>
              ))}
            </tr>
          )}
          {totalsFirst ? sums : null}
        </thead>
        <tbody>
          <Gap count={part.start} span={span} />
          {body}
          <Gap count={count - part.end} span={span} />
        </tbody>
        {totals.length > 0 && !totalsFirst ? (
          <tfoot className="sticky bottom-0 layer-sticky bg-card">{sums}</tfoot>
        ) : null}
      </table>
    </section>
  );
  return (
    <div
      ref={shell}
      data-look="compact"
      className={`group/table @container relative min-w-0 in-data-mx-cell:-mx-card in-data-mx-under-header:nth-3:-mt-[calc(var(--mx-card-padding)+--spacing(3))] in-data-mx-under-header:nth-3:*:border-t-0 ${flush ? "in-data-mx-cell:-mb-card" : ""} ${
        virtual ? "in-data-mx-cell:min-h-48 in-data-mx-cell:grow in-data-mx-cell:basis-0" : ""
      }`}
    >
      {zone}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 right-0 hidden w-5 bg-linear-to-l from-card to-transparent layer-sticky group-data-[more=true]/table:block ${flush ? "in-data-mx-cell:rounded-br-theme-large" : ""}`}
      />
      <PointerCard ref={card} />
    </div>
  );
}

/**
 * Getting to a row with the keys leaves in sight what goes over it: the names of the columns, the
 * total and, in the page, the bar that stays at the top. All that is as tall as five rows.
 */
const CLEAR = "scroll-mt-[calc(var(--mx-table-row-height)*5)]";
const NAME_BUTTON = `${CLEAR} m-0 min-w-0 cursor-pointer appearance-none rounded-theme-small border-0 bg-transparent p-0 text-inherit`;

/** What the card says is of what has the focus, and not of what is pointed at. */
const FOCUSED = "focus";
const NONE: ReadonlySet<number> = new Set();
const NOTHING = { figure: "", change: null } as const;
/** Where the name of a goal goes, beside its line and without touching that of the column. */
function markPlace(
  lane: { readonly left: number; readonly width: number },
  mark: { readonly at: number },
  width: number,
  until: number,
): number | null {
  const left = Math.min(lane.left + (mark.at / 100) * lane.width - width - 5, until - width);
  return left >= lane.left ? left : null;
}
