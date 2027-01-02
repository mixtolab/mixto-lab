/**
 * The points by their name, in the order that says something (ADR 0413): above those over what is
 * expected, below those under it and, between them, how many are usual.
 */
import { useEffect, useRef } from "react";
import { HeadText } from "./head-text";
import { type Layout, LIST_LINE } from "./layout";
import type { ScatterOptions } from "./options";
import type { Paint } from "./paint";
import { quietOf, quietSaid } from "./quiet";
import type { Axis, Point, Reading } from "./read";
import { HEAD_ROW, type Item, TALL_ROW, USUAL_ROW } from "./rows";
import { cornerOf, type Sayer } from "./say";
import { Swatch, Usual } from "./swatch";

const FIGURE = "numeric whitespace-nowrap p-0 pl-3 text-right last:pr-card";
const HEADING = `${FIGURE} text-caption font-regular text-muted-foreground align-bottom pb-1`;
const PICK =
  "m-0 block w-full min-w-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-['']";

export interface ListProps {
  readonly items: readonly Item[];
  readonly layout: Layout;
  readonly reading: Reading;
  readonly chosen: ScatterOptions;
  readonly say: Sayer;
  readonly paint: Paint;
  /** The one somebody points at, and those that were asked about. */
  readonly spot: number | null;
  readonly asked: readonly number[];
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onSpot: (point: Point | null, row: Element | null) => void;
  readonly onPick: (point: Point) => void;
}

/** The list where it does not fit: how many more there are, and with it all of them are seen. */
export function ListLine({
  items,
  reading,
  chosen,
  say,
  paint,
  onOpen,
}: Pick<ListProps, "items" | "reading" | "chosen" | "say" | "paint" | "onOpen">) {
  const rest =
    items.find((item) => item.is === "usual") ?? items.find((item) => item.is === "more");
  if (!rest) return null;
  const isUsual = rest.is === "usual";
  return (
    <div
      data-scatter-list="line"
      className={`relative flex items-center px-card text-body ${LIST_LINE.row}`}
    >
      {isUsual && reading.kind !== "corners" ? <Usual color={paint.normal} /> : null}
      <button type="button" aria-expanded={false} onClick={() => onOpen(true)} className={PICK}>
        <span className="relative flex min-w-0 items-baseline justify-between gap-3">
          <span className="min-w-0 truncate">
            {isUsual ? quietSaid(reading, say, rest.count) : say.points(rest.count)}
          </span>
          {isUsual ? (
            <span className="numeric whitespace-nowrap text-muted-foreground">
              {quietOf(reading, chosen, say).figure}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}

function Heads({ of: { layout, say, reading } }: { of: ListProps }) {
  const { columns, head, headOf } = layout;
  const { kind } = reading;
  const title = (text: string) => <HeadText text={text} head={headOf(text)} />;
  const place = (
    <th scope="col" className={HEADING}>
      {say.t("place")}
    </th>
  );
  const measured = (axis: Axis) => (
    <th scope="col" className={HEADING}>
      {title(say[axis].title)}
    </th>
  );
  return (
    <>
      {columns.both ? measured("x") : null}
      {columns.ranks ? place : null}
      {columns.both ? measured("y") : null}
      {columns.ranks ? place : null}
      {columns.gap ? (
        <th scope="col" className={HEADING}>
          {say.t("difference")}
        </th>
      ) : columns.both ? null : (
        <th scope="col" className={HEADING}>
          {kind === "center" ? null : head.units > 0 ? title(say.y.title) : null}
        </th>
      )}
    </>
  );
}

function Figures({ point, of }: { point: Point; of: ListProps }) {
  const { layout, say, reading } = of;
  const { columns } = layout;
  const quiet = `${FIGURE} text-muted-foreground`;
  const { rank } = point;
  const ordinal = (place: number) => (
    <td className={`${quiet} text-caption`}>{say.t("ordinal", { place })}</td>
  );
  const byX = reading.kind === "center" && point.by === "x";
  return (
    <>
      {columns.both ? <td className={quiet}>{say.x.bareOf(point)}</td> : null}
      {columns.ranks ? ordinal(rank.x) : null}
      {columns.both ? <td className={quiet}>{say.y.bareOf(point)}</td> : null}
      {columns.ranks ? ordinal(rank.y) : null}
      {columns.gap ? (
        <td className={FIGURE}>{point.gap === null ? say.t("none") : say.bareGap(point.gap)}</td>
      ) : columns.both ? null : (
        <td className={FIGURE}>{byX ? say.x.of(point) : say.y.of(point)}</td>
      )}
    </>
  );
}

export function List(props: ListProps) {
  const { items, layout, reading, chosen, say, paint, spot, asked, open } = props;
  const { onOpen, onSpot, onPick } = props;
  const { t } = say;
  const { columns, row } = layout;
  const box = useRef<HTMLDivElement>(null);
  const count =
    (columns.both ? 2 : 1) + (columns.ranks ? 2 : 0) + (columns.both && columns.gap ? 1 : 0);
  const names = layout.aside ? "pl-2.5" : "pl-card";
  // The one somebody chose in the drawing is looked for in a list that goes on beyond its room.
  const first = asked[0];
  useEffect(() => {
    if (!open || first === undefined) return;
    box.current
      ?.querySelector(`[data-scatter-row="${first}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, first]);
  const headed = (item: Extract<Item, { is: "head" }>) => {
    const { of, count: all } = item;
    const said = {
      over: () => t(reading.kind === "follow" ? "moreThanExpected" : "over"),
      under: () => t(reading.kind === "follow" ? "lessThanExpected" : "under"),
      star: () => (chosen.star === "none" ? "" : cornerOf(t, chosen, chosen.star)),
      all: () => say.points(all),
      found: () => (all === 0 ? t("notFound") : t("found", { number: all, count: say.count(all) })),
    }[of]();
    const color = of === "over" ? paint.over : of === "under" ? paint.under : paint.star;
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        {paint.tinted || of === "all" || of === "found" ? null : <Swatch color={color} />}
        <span
          className={
            item.named && layout.head.units > HEAD_ROW.units ? "line-clamp-2" : "min-w-0 truncate"
          }
        >
          {said}
        </span>
      </span>
    );
  };
  const quiet = quietOf(reading, chosen, say);
  const range = columns.both ? quiet.range : "";
  return (
    <div
      ref={box}
      data-scatter-list=""
      onPointerLeave={() => onSpot(null, null)}
      className={`min-w-0 py-1.5 text-body ${open ? "h-full overflow-y-auto overscroll-contain" : ""}`}
    >
      <table className="w-full border-collapse">
        <caption className="sr-only">{t("list", { name: say.many })}</caption>
        <tbody>
          {items.map((item, at) => {
            if (item.is === "head") {
              const tall = item.named ? layout.head.row : "h-6";
              return (
                <tr key={item.of} className={`${tall} ${open ? "sticky top-0 z-2 bg-card" : ""}`}>
                  <th
                    scope={item.named ? "col" : "colgroup"}
                    colSpan={item.named ? 1 : count + 1}
                    className={`w-full max-w-0 p-0 pb-1 text-left align-bottom text-caption font-emphasis ${names}`}
                  >
                    {headed(item)}
                  </th>
                  {item.named ? <Heads of={props} /> : null}
                </tr>
              );
            }
            if (item.is === "point") {
              const { point } = item;
              const isAsked = asked.includes(point.at);
              return (
                <tr
                  key={point.at}
                  data-enter="row"
                  data-scatter-row={point.at}
                  onPointerEnter={(event) => onSpot(point, event.currentTarget)}
                  className={`relative ${item.units > row.units ? TALL_ROW.row : row.row} ${isAsked ? "bg-primary/10" : spot === point.at ? "bg-muted" : ""}`}
                >
                  <th scope="row" className={`w-full max-w-0 p-0 text-left font-regular ${names}`}>
                    <button
                      type="button"
                      aria-pressed={isAsked}
                      onFocus={(event) => {
                        // A hand that touches is already pointing at it.
                        if (event.currentTarget.matches(":focus-visible")) {
                          onSpot(point, event.currentTarget);
                        }
                      }}
                      onBlur={() => onSpot(null, null)}
                      onClick={() => onPick(point)}
                      className={PICK}
                    >
                      <span
                        title={point.name}
                        className={
                          item.units > row.units ? "line-clamp-2 break-words" : "block truncate"
                        }
                      >
                        {point.name}
                      </span>
                    </button>
                  </th>
                  <Figures of={props} point={point} />
                </tr>
              );
            }
            const isUsual = item.is === "usual";
            const said = isUsual
              ? quietSaid(reading, say, item.count)
              : item.first
                ? say.points(item.count)
                : t("more", { number: item.count, count: say.count(item.count) });
            // With all of them in sight, there is nothing else to open.
            const last = open && item.is === "more";
            const inside = (
              <span className="flex min-w-0 items-baseline justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate">{said}</span>
                  {isUsual && range !== "" ? (
                    <span className="numeric block truncate text-caption text-muted-foreground">
                      {range}
                    </span>
                  ) : null}
                </span>
                {isUsual && quiet.figure !== "" ? (
                  <span className="numeric whitespace-nowrap text-muted-foreground">
                    {quiet.figure}
                  </span>
                ) : null}
              </span>
            );
            const tall = isUsual ? layout.usual.row : row.row;
            // The air around what is usual is not painted.
            const inner = isUsual
              ? layout.usual.units > USUAL_ROW.units
                ? "h-10"
                : "h-7"
              : row.row;
            return (
              <tr
                // Of each one there are two at the most: one above and one below.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={`${item.is}:${at}`}
                data-enter="row"
                data-scatter-inside={isUsual ? "" : undefined}
                className={tall}
              >
                <td colSpan={count + 1} className={`max-w-0 p-0 ${isUsual ? "py-0.5" : ""}`}>
                  <div
                    className={`relative flex ${inner} items-center pr-card ${names} ${isUsual ? "" : "text-caption text-muted-foreground hover:text-foreground"}`}
                  >
                    {isUsual && reading.kind !== "corners" ? (
                      <Usual color={paint.normal} />
                    ) : isUsual ? (
                      <span aria-hidden="true" className="absolute inset-0 bg-muted" />
                    ) : null}
                    {last ? (
                      inside
                    ) : (
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => onOpen(true)}
                        className={PICK}
                      >
                        <span className="relative block">{inside}</span>
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
