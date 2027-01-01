"use client";

/**
 * A model drawn (ADR 0360): its tables, how they join, what is measured in them and which pages ask
 * for it. Touching anything lights up where it comes from and what uses it. The lines go from where
 * each thing ended up on the screen: with little room there are none, and the joins are a list.
 */
import { iconButtonClass } from "@mixto/ui";
import { BadgeCheck, LayoutDashboard, Link2, type LucideIcon, Plus, Sigma } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { sourceIcon } from "@/components/workbench/data-tree";
import {
  askedKey,
  directKey,
  endKey,
  joinKey,
  litBy,
  type MapChoice,
  type MapEnd,
  type MapJoin,
  type MapTable,
  type ModelMap,
  measureKey,
  pageKey,
  readKey,
} from "@/lib/model-map/graph";
import { useAppFormat } from "@/lib/use-format";
import { figureOr } from "./shared";
import type { ModelFigures } from "./use-model-figures";

interface Look {
  readonly map: ModelMap;
  readonly choice: MapChoice | null;
  readonly lit: ReadonlySet<string>;
  /** What the server says is wrong, by its key. */
  readonly broken: ReadonlySet<string>;
  readonly figures: ModelFigures;
  readonly now: Date;
  readonly onChoose: (choice: MapChoice) => void;
}

// Each measure is read with its figure. In a class: the content policy blocks a `style` that comes
// written in the page.
const COLUMNS = {
  whole:
    "lg:grid-cols-[minmax(10rem,1fr)_minmax(10rem,1fr)_minmax(13rem,1.3fr)_minmax(8.5rem,0.9fr)]",
  /** No table is looked up in another. */
  facts: "lg:grid-cols-[minmax(10rem,1fr)_minmax(13rem,1.3fr)_minmax(8.5rem,0.9fr)]",
  /** There is nothing to measure: what is read is read of the tables. */
  tables: "lg:grid-cols-[minmax(10rem,1fr)_minmax(10rem,1fr)_minmax(10rem,1fr)]",
  only: "lg:grid-cols-[minmax(10rem,20rem)_minmax(10rem,20rem)] lg:gap-x-24",
};

/** What is at the end of the map: who asks for what is in it. */
export interface MapReaders {
  readonly title: string;
  /** What it says when nobody does. */
  readonly none: string;
  /** The drawing of each one; without it, that of a page. */
  readonly icon?: (at: number) => LucideIcon;
  /** What goes under them. */
  readonly more?: ReactNode;
}

export function ModelMapView({
  map,
  choice,
  broken,
  figures,
  verified,
  now,
  onChoose,
  onAddMeasure,
  onOffers,
  readers,
}: Omit<Look, "lit"> & {
  readonly verified: ReadonlySet<string>;
  /** `null`: this map is only to look at. */
  readonly onAddMeasure: (() => void) | null;
  /** Without them, the pages that use the model. */
  readonly readers?: MapReaders;
  /** Shows what could be measured; `null` if it is already in sight. */
  readonly onOffers: (() => void) | null;
}) {
  const t = useTranslations("models.map");
  const box = useRef<HTMLDivElement>(null);
  const lit = litBy(map, choice);
  const look: Look = { map, choice, lit, broken, figures, now, onChoose };
  /** The tables whose columns nobody uses are being seen. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const isOpen = ({ name, unused }: MapTable) =>
    opened.has(name) ||
    (choice?.kind === "column" &&
      choice.table === name &&
      unused.some((one) => one.name === choice.column));
  useInSight(box, choice);
  const lines = useLines(box, map, [...opened].join("\n") + JSON.stringify(choice));
  const card = (table: MapTable) => (
    <TableCard
      key={table.name}
      table={table}
      look={look}
      open={isOpen(table)}
      onToggle={() =>
        setOpened((before) => {
          const next = new Set(before);
          if (!next.delete(table.name)) next.add(table.name);
          return next;
        })
      }
    />
  );
  const measured = map.measures.length > 0 || onAddMeasure !== null;
  const looks = map.lookups.length > 0;
  const columns = measured ? (looks ? "whole" : "facts") : looks ? "tables" : "only";
  const { title, none, icon, more = null } = readers ?? { title: t("pages"), none: t("noPages") };
  return (
    <section
      ref={box}
      aria-label={t("label")}
      className={`relative grid min-w-0 content-start gap-x-10 gap-y-6 p-4 lg:min-w-min 2xl:gap-x-14 lg:px-6 lg:pb-8 ${COLUMNS[columns]}`}
    >
      <Lines lines={lines} lit={lit} direct={!measured} />
      {map.lookups.length > 0 ? (
        <Column title={t("tables")} only="wide" className="max-lg:order-3">
          {map.lookups.map(card)}
        </Column>
      ) : null}
      <Column
        title={t("tables")}
        only={map.lookups.length > 0 ? "narrow" : undefined}
        className="max-lg:order-2"
      >
        {map.facts.map(card)}
      </Column>
      {map.joins.length > 0 ? (
        <Column title={t("joins")} className="max-lg:order-4 lg:hidden">
          <ul className="flex flex-col gap-2">
            {map.joins.map((join) => (
              <li key={join.key}>
                <JoinRow join={join} look={look} />
              </li>
            ))}
          </ul>
        </Column>
      ) : null}
      {!measured ? null : (
        <Column
          title={t("measures")}
          className="max-lg:order-1"
          action={
            onAddMeasure === null ? null : (
              <button
                type="button"
                aria-label={t("newMeasure")}
                title={t("newMeasure")}
                className={iconButtonClass("ghost", "small")}
                onClick={onAddMeasure}
              >
                <Plus aria-hidden className="size-4" />
              </button>
            )
          }
        >
          {map.measures.length === 0 ? (
            onOffers === null ? (
              <p className="text-caption text-muted-foreground">{t("noMeasures")}</p>
            ) : (
              <button
                type="button"
                className={`${nodeShape} border-dashed text-primary hover:border-primary`}
                onClick={onOffers}
              >
                <Sigma aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{t("seeOffers")}</span>
              </button>
            )
          ) : (
            <ul className="flex flex-col gap-2">
              {map.measures.map(({ name, title }) => (
                <li key={name}>
                  <Node
                    look={look}
                    node={measureKey(name)}
                    choice={{ kind: "measure", name }}
                    pressed={choice?.kind === "measure" && choice.name === name}
                  >
                    <Sigma aria-hidden className="size-3.5 shrink-0 opacity-70" />
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    {verified.has(name) ? (
                      <BadgeCheck
                        aria-label={t("verified")}
                        className="size-4 shrink-0 text-primary"
                      />
                    ) : null}
                    <span className="numeric max-w-1/2 shrink-0 truncate font-emphasis">
                      {figureOr(figures.measures.get(name), figures.reading)}
                    </span>
                  </Node>
                </li>
              ))}
            </ul>
          )}
        </Column>
      )}
      <Column
        title={title}
        className={readers === undefined ? "max-lg:order-5" : "max-lg:order-first"}
      >
        {map.pages.length === 0 ? (
          <p className="text-caption text-muted-foreground">{none}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {map.pages.map(({ id, name }, at) => (
              // Two that are not seen have neither name nor id.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <li key={at}>
                <Node
                  look={look}
                  node={pageKey(at)}
                  choice={{ kind: "page", at }}
                  pressed={choice?.kind === "page" && choice.at === at}
                >
                  <ReaderIcon icon={icon?.(at) ?? LayoutDashboard} />
                  <span className="min-w-0 truncate">{id === "" ? t("unseenPage") : name}</span>
                </Node>
              </li>
            ))}
          </ul>
        )}
        {more}
      </Column>
      {lines.map(({ key, badge, join }) =>
        badge === undefined || join === undefined ? null : (
          <JoinBadge key={key} join={join} at={badge} look={look} />
        ),
      )}
    </section>
  );
}

function ReaderIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon aria-hidden className="size-3.5 shrink-0 opacity-70" />;
}

/** What is chosen elsewhere comes into sight; the page itself does not move. */
function useInSight(box: RefObject<HTMLDivElement | null>, choice: MapChoice | null) {
  const chosen = JSON.stringify(choice);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when something else is chosen
  useEffect(() => {
    const frame = box.current?.parentElement;
    const own = box.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!frame || !own) return;
    const bring = () => {
      const [seen, at] = [frame.getBoundingClientRect(), own.getBoundingClientRect()];
      const gap = 24;
      if (frame.scrollWidth > frame.clientWidth) {
        if (at.right + gap > seen.right) frame.scrollLeft += at.right + gap - seen.right;
        else if (at.left < seen.left) frame.scrollLeft -= seen.left - at.left + gap;
      }
      if (frame.scrollHeight > frame.clientHeight) {
        if (at.bottom > seen.bottom) frame.scrollTop += at.bottom + gap - seen.bottom;
        else if (at.top < seen.top) frame.scrollTop -= seen.top - at.top + gap;
      }
    };
    bring();
    // A panel beside leaves less room.
    const watch = new ResizeObserver(bring);
    watch.observe(frame);
    return () => watch.disconnect();
  }, [box, chosen]);
}

function Column({
  title,
  only,
  action = null,
  className,
  children,
}: {
  title: string;
  /** Two in a row with the same title say it once: whichever comes first in that width. */
  only?: "wide" | "narrow" | undefined;
  action?: ReactNode;
  className: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`relative flex min-w-0 flex-col gap-3 lg:gap-10 ${className}`}
    >
      <div
        className={`flex h-7 items-center justify-between lg:-mb-7 ${only === "wide" ? "max-lg:hidden" : ""}`}
      >
        <h2
          className={`text-caption font-emphasis text-muted-foreground ${only === "narrow" ? "lg:hidden" : ""}`}
        >
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const nodeShape =
  "flex h-control w-full min-w-0 items-center gap-2 rounded-theme border bg-card px-3 text-left text-support text-card-foreground motion-colors md:h-9";

/** A measure or a page. */
function Node({
  look: { lit, broken, onChoose },
  node,
  choice,
  pressed,
  children,
}: {
  look: Look;
  node: string;
  choice: MapChoice;
  pressed: boolean;
  children: ReactNode;
}) {
  const state = pressed
    ? "border-primary bg-primary/10 text-primary ring-1 ring-primary"
    : lit.has(node)
      ? "border-primary bg-primary/10 text-primary"
      : broken.has(node)
        ? "border-danger"
        : "hover:border-muted-foreground";
  return (
    <button
      type="button"
      data-node={node}
      aria-pressed={pressed}
      className={`${nodeShape} ${state}`}
      onClick={() => onChoose(choice)}
    >
      {children}
    </button>
  );
}

function TableCard({
  table,
  look: { choice, lit, broken, figures, now, onChoose },
  open,
  onToggle,
}: {
  table: MapTable;
  look: Look;
  open: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("models.map");
  const format = useAppFormat();
  const { name, title, dataset, used, unused, rowOf } = table;
  const key = endKey({ table: name, column: null });
  const on = lit.has(key);
  const pressed = choice?.kind === "table" && choice.name === name;
  const count = figures.tables.get(name);
  const Icon = sourceIcon(dataset?.source ?? null);
  const columns = open ? [...used, ...unused] : used;
  return (
    <article
      data-card={name}
      aria-label={title}
      className={`min-w-0 overflow-hidden rounded-theme-large border bg-card text-card-foreground ${on ? "border-primary" : broken.has(key) ? "border-danger" : ""} ${pressed ? "ring-1 ring-primary" : ""}`}
    >
      <button
        type="button"
        data-node={key}
        aria-pressed={pressed}
        className={`flex w-full flex-col text-left motion-colors ${on ? "" : "hover:bg-accent"}`}
        onClick={() => onChoose({ kind: "table", name })}
      >
        <span
          className={`flex h-8 w-full items-center gap-2 border-b px-3 text-caption ${on ? "bg-primary/10 text-primary" : "text-muted-foreground"}`}
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {dataset === null ? t("gone") : (dataset.source?.name ?? t("fromTables"))}
          </span>
          {count === undefined || count.readAt === null ? null : (
            <span className="shrink-0">{format.relative(count.readAt, now)}</span>
          )}
        </span>
        <span className="flex w-full flex-col px-3 pt-2 pb-2.5">
          {/* If they do not fit side by side, the name is not cut: how many rows goes under it. */}
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="max-w-full truncate font-strong">{title}</span>
            <span className="numeric shrink-0 text-caption text-muted-foreground">
              {count === undefined || count.rows === null
                ? ""
                : t("rows", { written: count.text ?? "", rows: count.rows })}
            </span>
          </span>
          {rowOf.length === 0 ? null : (
            <span className="truncate text-caption text-muted-foreground">
              {t("rowOf", { names: format.list(rowOf) })}
            </span>
          )}
        </span>
      </button>
      <ul>
        {columns.map((column) => {
          const node = endKey({ table: name, column: column.name });
          const chosen =
            choice?.kind === "column" && choice.table === name && choice.column === column.name;
          return (
            <li key={column.name} className="border-t">
              <button
                type="button"
                data-node={node}
                aria-pressed={chosen}
                className={`flex h-control w-full min-w-0 items-center gap-2 px-3 text-left text-support motion-colors md:h-6.5 ${chosen || lit.has(node) ? "bg-primary/10 text-primary" : column.missing ? "text-danger hover:bg-accent" : "hover:bg-accent hover:text-accent-foreground"}`}
                onClick={() => onChoose({ kind: "column", table: name, column: column.name })}
              >
                <DataGlyph
                  type={column.type}
                  note={column.hidden ? "hidden" : column.joins ? "joins" : null}
                  className="opacity-70"
                />
                <span className="min-w-0 flex-1 truncate">{column.label}</span>
                {column.missing ? (
                  <span className="shrink-0 text-caption">{t("noLonger")}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {unused.length === 0 ? null : (
        <button
          type="button"
          aria-expanded={open}
          className="flex h-control w-full items-center border-t px-3 text-caption text-muted-foreground motion-colors hover:bg-accent hover:text-accent-foreground md:h-7"
          onClick={onToggle}
        >
          {t(open ? "lessColumns" : "unused", { count: unused.length })}
        </button>
      )}
    </article>
  );
}

// ── Joins ──────────────────────────────────────────────────────────────────────────────

/** What a join is called: by its two tables. */
export function joinTitles(map: ModelMap, join: Pick<MapJoin, "from" | "to">) {
  const titleOf = ({ table }: MapEnd) =>
    [...map.facts, ...map.lookups].find((one) => one.name === table)?.title ?? table;
  return { from: titleOf(join.from), to: titleOf(join.to) };
}

function JoinBadge({
  join,
  at,
  look: { map, choice, lit, broken, onChoose },
}: {
  join: MapJoin;
  at: { readonly x: number; readonly y: number };
  look: Look;
}) {
  const t = useTranslations("models.map");
  const name = t(join.offered === null ? "join" : "offer", joinTitles(map, join));
  const pressed = choice?.kind === "join" && choice.key === join.key;
  const state = pressed
    ? "border-primary bg-primary text-primary-foreground"
    : lit.has(joinKey(join.key))
      ? "border-primary bg-background text-primary"
      : broken.has(joinKey(join.key))
        ? "border-danger bg-background text-danger"
        : "bg-background text-muted-foreground hover:border-muted-foreground hover:text-foreground";
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      aria-pressed={pressed}
      style={{ left: at.x, top: at.y }}
      className={`absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-pill border motion-colors max-lg:hidden ${join.offered === null ? "" : "border-dashed"} ${state}`}
      onClick={() => onChoose({ kind: "join", key: join.key })}
    >
      {join.offered === null ? (
        <Link2 aria-hidden className="size-3.5" />
      ) : (
        <Plus aria-hidden className="size-3.5" />
      )}
    </button>
  );
}

function JoinRow({ join, look }: { join: MapJoin; look: Look }) {
  const t = useTranslations("models.map");
  const { map, choice } = look;
  return (
    <Node
      look={look}
      node={joinKey(join.key)}
      choice={{ kind: "join", key: join.key }}
      pressed={choice?.kind === "join" && choice.key === join.key}
    >
      <Link2 aria-hidden className="size-3.5 shrink-0 opacity-70" />
      <span className="min-w-0 flex-1 truncate">{t("joined", joinTitles(map, join))}</span>
      {join.offered === null ? null : (
        <span className="shrink-0 text-caption text-primary">{t("joinHere")}</span>
      )}
    </Node>
  );
}

// ── Lines ──────────────────────────────────────────────────────────────────────────────

interface Line {
  readonly key: string;
  readonly d: string;
  readonly kind: "join" | "offered" | "read" | "asked" | "direct";
  readonly badge?: { readonly x: number; readonly y: number };
  readonly join?: MapJoin;
}

function Lines({
  lines,
  lit,
  direct,
}: {
  lines: readonly Line[];
  lit: ReadonlySet<string>;
  /** Those that go straight from a table are always drawn: there are no measures in between. */
  direct: boolean;
}) {
  // What is lit goes over the others. One that crosses the measures is only drawn when it is.
  const drawn = lines.filter(({ key, kind }) => kind !== "direct" || direct || lit.has(key));
  const ordered = drawn.sort((a, b) => Number(lit.has(a.key)) - Number(lit.has(b.key)));
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full overflow-visible max-lg:hidden"
    >
      {ordered.map(({ key, d, kind }) => {
        const on = lit.has(key);
        const color = on
          ? "stroke-primary"
          : kind === "join" || kind === "offered"
            ? "stroke-muted-foreground"
            : "stroke-border";
        return (
          <path
            key={key}
            d={d}
            fill="none"
            strokeWidth={on ? 2 : 1}
            strokeDasharray={kind === "offered" ? "4 4" : undefined}
            className={color}
          />
        );
      })}
    </svg>
  );
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly middle: number;
}

/** From one side to the other, leaving and arriving level. */
const across = (x1: number, y1: number, x2: number, y2: number): string => {
  const bend = Math.max(24, Math.abs(x2 - x1) / 2);
  return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
};
/** How far over the cards goes a line that jumps them, and how far from them it goes up and down. */
const LANE = 10;
const over =
  (lane: number) =>
  (x1: number, y1: number, x2: number, y2: number): string => {
    const [up, down] = [x1 + LANE, x2 - LANE];
    const turn = Math.min(8, LANE, Math.abs(y1 - lane) / 2, Math.abs(y2 - lane) / 2);
    return [
      `M${x1} ${y1}H${up - turn}Q${up} ${y1} ${up} ${y1 - turn}`,
      `V${lane + turn}Q${up} ${lane} ${up + turn} ${lane}`,
      `H${down - turn}Q${down} ${lane} ${down} ${lane + turn}`,
      `V${y2 - turn}Q${down} ${y2} ${down + turn} ${y2}H${x2}`,
    ].join("");
  };
/** How far apart two badges stay. */
const BADGE = 30;
/** How far a line between two tables of the same column goes out. */
const AROUND = 28;

function linesOf(map: ModelMap, places: ReadonlyMap<string, Box>, cards: ReadonlyMap<string, Box>) {
  /** Where a column is or, if it is not in sight, its table. */
  const at = (end: MapEnd) =>
    places.get(endKey(end)) ?? places.get(endKey({ ...end, column: null }));
  const joins = map.joins.flatMap((join): Line[] => {
    const [from, to] = [at(join.from), at(join.to)];
    const [own, other] = [cards.get(join.from.table), cards.get(join.to.table)];
    if (!from || !to || !own || !other) return [];
    const shared = {
      key: joinKey(join.key),
      kind: join.offered === null ? ("join" as const) : ("offered" as const),
      join,
    };
    if (Math.abs(own.left - other.left) > 1) {
      const [left, right] = own.left < other.left ? [from, to] : [to, from];
      return [
        {
          ...shared,
          d: across(left.right, left.middle, right.left, right.middle),
          badge: { x: (left.right + right.left) / 2, y: (left.middle + right.middle) / 2 },
        },
      ];
    }
    const [upper, lower] = own.top < other.top ? [own, other] : [other, own];
    const between = [...cards.values()].some(({ left, top }) => {
      const sameColumn = Math.abs(left - own.left) <= 1;
      return sameColumn && upper.top < top && top < lower.top;
    });
    if (!between) {
      const x = (upper.left + upper.right) / 2;
      return [
        {
          ...shared,
          d: `M${x} ${upper.bottom}V${lower.top}`,
          badge: { x, y: (upper.bottom + lower.top) / 2 },
        },
      ];
    }
    const x = own.right;
    return [
      {
        ...shared,
        d: `M${x} ${from.middle}C${x + AROUND} ${from.middle} ${x + AROUND} ${to.middle} ${x} ${to.middle}`,
        badge: { x: x + AROUND * 0.75, y: (from.middle + to.middle) / 2 },
      },
    ];
  });
  // Two between the same tables would be one over the other.
  const placed: { x: number; y: number }[] = [];
  const apart = joins.map((line) => {
    if (line.badge === undefined) return line;
    let { x, y } = line.badge;
    while (placed.some((one) => Math.hypot(one.x - x, one.y - y) < BADGE)) y += BADGE;
    placed.push({ x, y });
    return { ...line, badge: { x, y } };
  });
  const reads = map.measures.flatMap(({ name, reads: ends }) => {
    const to = places.get(measureKey(name));
    return ends.flatMap((end): Line[] => {
      const from = at(end);
      return from === undefined || to === undefined
        ? []
        : [
            {
              key: readKey(name, end),
              kind: "read",
              d: across(from.right, from.middle, to.left, to.middle),
            },
          ];
    });
  });
  const asked = map.pages.flatMap(({ measures }, page) => {
    const to = places.get(pageKey(page));
    return measures.flatMap((measure): Line[] => {
      const from = places.get(measureKey(measure));
      return from === undefined || to === undefined
        ? []
        : [
            {
              key: askedKey(measure, page),
              kind: "asked",
              d: across(from.right, from.middle, to.left, to.middle),
            },
          ];
    });
  });
  // With measures in between, over them: crossing would look like coming out of one.
  const measured = map.measures.length > 0;
  const lane = Math.min(...[...cards.values()].map((one) => one.top)) - LANE;
  const direct = map.pages.flatMap(({ reads: ends = [] }, page) => {
    const to = places.get(pageKey(page));
    return ends.flatMap((end): Line[] => {
      const from = at(end);
      return from === undefined || to === undefined
        ? []
        : [
            {
              key: directKey(page, end),
              kind: "direct",
              d: (measured ? over(lane) : across)(from.right, from.middle, to.left, to.middle),
            },
          ];
    });
  });
  return [...direct, ...asked, ...reads, ...apart];
}

/** The lines, from where each thing is now. `shape`: what changes the height of the tables. */
function useLines(box: RefObject<HTMLElement | null>, map: ModelMap, shape: string) {
  const [lines, setLines] = useState<readonly Line[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: with another shape everything moves
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => {
      const origin = element.getBoundingClientRect();
      const boxOf = (one: Element): Box => {
        const { left, right, top, bottom } = one.getBoundingClientRect();
        return {
          left: left - origin.left,
          right: right - origin.left,
          top: top - origin.top,
          bottom: bottom - origin.top,
          middle: (top + bottom) / 2 - origin.top,
        };
      };
      const found = (attribute: "data-node" | "data-card") =>
        new Map(
          [...element.querySelectorAll(`[${attribute}]`)].map((one) => [
            one.getAttribute(attribute) ?? "",
            boxOf(one),
          ]),
        );
      const next = linesOf(map, found("data-node"), found("data-card"));
      setLines((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, map, shape]);
  return lines;
}
