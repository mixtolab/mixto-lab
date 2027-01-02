import { SearchField } from "@mixto/ui";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside, CellBeside } from "@mixto/widgets-kit/cell-head";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { rowSelection, searchOptions } from "@mixto/widgets-kit/control";
import { LookTile } from "@mixto/widgets-kit/look";
import { useHeight } from "@mixto/widgets-kit/measured";
import { writers as makeWriters, slotIndex, type Writers } from "@mixto/widgets-kit/numbers";
import { BesideMouse } from "@mixto/widgets-kit/parts/beside";
import { EDGE_TO_EDGE, PLOT_NOTE, PlotRuler, usePlotRoom } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { aloudOf, TimeCard } from "./card";
import { sharedSince, shownColumns } from "./columns";
import { type FrameSayer, frameOf } from "./frame";
import { Front, toneClass } from "./front";
import { columnsIn, layoutOf, SAID } from "./layout";
import { List } from "./list";
import type { News, Series } from "./news";
import { type FindingsOptions, readOptions } from "./options";
import { paintOf } from "./paint";
import { Plot, type Spot } from "./plot";
import { Quiet } from "./quiet";
import { type Edition, editionOf, onlyChosen, type Reading, readFindings } from "./read";
import { eachOf, type GroupKey, groupsOf, type Row } from "./rows";
import { isByAmount, type Sayer, sayerOf } from "./say";
import { GoalSentence, NewsSentence, Note } from "./sentence";
import type { Times } from "./steps";
import { todayIn } from "./today";

/** From how many on, a name is looked for by writing it. */
const MANY = 12;
/** The letter of a row, and that of a caption, in the figures of the theme. */
const BODY = 13 / 12;

/**
 * What happened this time that does not always happen (ADR 0311 and 0411). What is least likely goes
 * first with its proof, and under it everybody else something happened to. It is counted, never
 * guessed, and every text comes from the language keys. States are drawn by the viewer.
 */
export default function Findings(props: WidgetViewProps<ReactNode>) {
  const { data, format, options, locale } = props;
  const t = useTranslations("widgets.findings");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const { weekStart, timeZone } = format.environment;
  const reading = useMemo(
    () =>
      data &&
      readFindings(data, chosen, write.comparable, {
        weekStart,
        timeZone,
        today: todayIn(timeZone),
      }),
    [data, chosen, write, weekStart, timeZone],
  );
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, format, t, shared, locale }),
    [reading, chosen, write, format, t, shared, locale],
  );
  const edition = useMemo(
    () => reading && editionOf(reading, chosen, isByAmount(reading, chosen, write)),
    [reading, chosen, write],
  );
  if (!data || !reading || !say || !edition) return null;
  const { main } = data;
  const hasGoal = slotIndex(main, "goal") >= 0;
  // Without dates nothing can be told of how it went, but how far each one is from its goal can.
  const isOfGoal =
    chosen.look === "sentence" &&
    (chosen.about === "goal" || (reading.axis === undefined && hasGoal));
  if (isOfGoal) {
    if (!hasGoal) return <Note>{t("needsGoal")}</Note>;
    return reading.goalApart ? (
      <Note>{shared("goalNotComparable")}</Note>
    ) : (
      <GoalSentence
        main={onlyChosen(main, timeZone)}
        write={write}
        chosen={chosen}
        nameOf={nameIn(reading, write, shared)}
      />
    );
  }
  if (reading.axis === undefined) return <Note>{t("needsDates")}</Note>;
  if (reading.series.length === 0) return <Note>{t("nothing")}</Note>;
  if (chosen.look === "sentence") {
    return <NewsSentence reading={reading} edition={edition} say={say} />;
  }
  const known: Known = {
    result: main,
    interactions: props.interactions,
    reading,
    edition,
    say,
    chosen,
  };
  return chosen.look === "list" ? <Lines known={known} /> : <FrontPage known={known} />;
}

const nameIn =
  (
    { member }: Reading,
    write: Writers,
    shared: ReturnType<typeof useTranslations<"widgets.shared">>,
  ) =>
  (value: unknown): string =>
    value === "" ? shared("emptyText") : write.of(member)(value);

/** What every part of it starts from. */
interface Known {
  readonly result: WidgetResult;
  readonly interactions: WidgetInteractions | undefined;
  readonly reading: Reading;
  readonly edition: Edition;
  readonly say: Sayer;
  readonly chosen: FindingsOptions;
}

/** Beside the title: of when all this is, and what is not over. */
function Period({ times, say }: { times: Times; say: Sayer }) {
  const last = times.moments.at(-1);
  if (!last) return null;
  // One that is all there is says it where it is told, with what comes of it.
  const { open, step, chosen } = times;
  return (
    <CellBeside>
      <span data-findings-period="" className="numeric text-caption text-muted-foreground">
        {say.date(last)}
        {open && chosen !== "part"
          ? ` · ${say.t("open", { step, date: say.inDate(open.moment) })}`
          : null}
      </span>
    </CellBeside>
  );
}

/** What is not as it was asked for, and why. */
function Notes({ reading, say, className }: { reading: Reading; say: Sayer; className: string }) {
  const { asked } = reading.times;
  const notes = [
    reading.goalApart ? say.shared("goalNotComparable") : null,
    asked ? say.t("asItComes", { why: asked.why, by: say.t("by", { level: asked.level }) }) : null,
  ].filter((note) => note !== null);
  if (notes.length === 0) return null;
  return (
    <div className={className}>
      {notes.map((note) => (
        <p key={note} className={PLOT_NOTE}>
          {note}
        </p>
      ))}
    </div>
  );
}

/** All of them together, at the end of the line of the title. */
function Together({ total, say }: { total: Reading["total"]; say: Sayer }) {
  if (!total) return null;
  const { series, kind, missing } = total;
  const last = series.values.length - 1;
  const change = series.changes[last] ?? null;
  const [first] = missing;
  const said = say.change(series, last);
  return (
    <span
      data-findings-total=""
      className="numeric whitespace-nowrap text-caption text-muted-foreground"
    >
      <strong className="font-strong text-foreground">{say.valueOf(series, last)}</strong>{" "}
      {say.t("summary", { kind })}
      {first ? (
        `, ${say.t("without", { count: missing.length, name: say.name(first) })}`
      ) : change === null || said === null ? null : (
        <span className={toneClass(say.tone(change))}> {said}</span>
      )}
    </span>
  );
}

/** What to draw a line with: the texts of the drawing, already in the words of the piece. */
function drawingSayer(say: Sayer, { times: { moments } }: Reading): FrameSayer {
  const momentAt = (at: number) => moments[at] ?? { from: "", to: "", raw: null };
  const last = moments.at(-1);
  return {
    measured: say.valueOf,
    goal: (one, at) => say.t("goalOf", { value: say.goalOf(one, at) }),
    change: say.bareGap,
    ticks: say.ticks,
    tick: (at, withYear) => say.tick(momentAt(at), withYear),
    year: (at) => say.year(momentAt(at)),
    now: last ? say.tickOfNow(last) : "",
    on: (at) => say.shortOn(momentAt(at)),
    name: say.name,
    span: (news: News) => (news.kind === "gone" ? "" : say.lasts(news)),
    missing: say.t("noData"),
  };
}

function FrontPage({ known }: { known: Known }) {
  const { result, interactions, reading, edition, say, chosen } = known;
  const { t, locale } = say;
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const height = useHeight(place);
  const said = useHeight(words);
  const [picked, setPicked] = useState<{ readonly at: number; readonly news: News | null } | null>(
    null,
  );
  const [opened, setOpened] = useState<ReadonlySet<GroupKey>>(new Set());
  const [isAll, setAll] = useState(false);
  const [isCalm, setCalm] = useState(false);
  const [query, setQuery] = useState("");
  const [spot, setSpot] = useState<Spot | null>(null);

  // What was asked of some data says nothing of the next.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the data that empties it
  useEffect(() => {
    setPicked(null);
    setOpened(new Set());
    setAll(false);
    setCalm(false);
    setSpot(null);
  }, [result]);
  // A finger has nowhere to leave to: touching anywhere else is what lets go of a date.
  const isHeld = spot !== null;
  useEffect(() => {
    if (!isHeld) return;
    const leave = (event: PointerEvent) => {
      if (event.target instanceof Node && place.current?.contains(event.target)) return;
      setSpot(null);
    };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [isHeld]);

  const selection = useMemo(() => rowSelection(interactions, result), [interactions, result]);
  const { series, total, untold, times } = reading;
  const all = useMemo(
    (): readonly Row[] => [...edition.told, ...edition.quiet.map((one) => ({ one, news: [] }))],
    [edition],
  );
  /** The one that is told: that of whoever looks, then that of the page, and if not the first one. */
  const top = useMemo((): Row | null => {
    const mine = picked && all.find(({ one }) => one.at === picked.at);
    if (mine) return mine;
    const ofPage = selection
      ? all.filter(({ one }) => one.row >= 0 && selection.isChosen(result.rows[one.row] ?? []))
      : [];
    if (ofPage.length === 1 && ofPage[0]) return ofPage[0];
    const calm = total ? { one: total.series, news: [] } : (all[0] ?? null);
    return edition.told[0] ?? calm;
  }, [all, picked, selection, result, edition, total]);
  const told =
    (picked?.at === top?.one.at ? top?.news.find((one) => one === picked?.news) : undefined) ??
    top?.news[0] ??
    null;

  const found = useMemo(() => {
    if (query.trim() === "") return null;
    const names = series.map((one) => ({ value: one.at, label: say.name(one) }));
    const matches = new Set(searchOptions(names, query, locale).map(({ value }) => value));
    return (one: Series) => matches.has(one.at);
  }, [series, query, say, locale]);
  const groups = useMemo(
    () =>
      groupsOf(edition, { together: chosen.together, found, isCalm: isCalm || untold !== null }),
    [edition, chosen, found, isCalm, untold],
  );

  const since = useMemo(() => sharedSince(groups, say), [groups, say]);

  const canDraw =
    chosen.showDrawing && top !== null && top.one.values.filter((one) => one !== null).length > 1;
  const showQuiet =
    chosen.showQuiet && edition.quiet.length > 0 && untold === null && found === null;
  const arranged = useMemo(() => {
    if (!room) return null;
    const shown = shownColumns({
      rows: groups.flatMap(({ rows }) => rows),
      chosen,
      say,
      width: room.width,
      inset: room.inset,
      widthOf: (text) => room.widthOf(text) * BODY,
    });
    const columns = shown.listIn(columnsIn(room.width));
    const isOpen = opened.size > 0 || isAll || isCalm || found !== null;
    const layout = layoutOf({
      width: room.width,
      height: height ?? 0,
      said: said ?? 0,
      space: theme.space,
      drawing: canDraw ? chosen.height : null,
      quiet: showQuiet,
      isOpen,
      placing: {
        // One on its own is already told above.
        groups: series.length > 1 ? groups : [],
        columns,
        each: eachOf(chosen, untold !== null),
        most: isAll || isCalm || found ? groups.length : chosen.maxGroups,
        isOpen: (key) => opened.has(key) || found !== null,
        unitsOf: shown.unitsOf,
      },
    });
    return { columns, shown, layout };
  }, [
    room,
    groups,
    chosen,
    say,
    opened,
    untold,
    isAll,
    isCalm,
    found,
    height,
    said,
    theme,
    canDraw,
    showQuiet,
    series,
  ]);

  const paint = useMemo(() => paintOf(chosen, theme), [chosen, theme]);
  const frame = useMemo(() => {
    if (!room || !arranged || !top || !canDraw) return null;
    const { layout } = arranged;
    return frameOf({
      one: top.one,
      news: told,
      times,
      chosen,
      say: drawingSayer(say, reading),
      width: room.width - (layout.beside ? SAID.units * theme.space : 0),
      height: layout.plot,
      inset: room.inset,
      widthOf: room.widthOf,
    });
  }, [room, arranged, top, told, canDraw, times, chosen, say, reading, theme]);

  if (!top) return null;
  const pick = (one: Series) => {
    setSpot(null);
    setPicked(picked?.at === one.at ? null : { at: one.at, news: null });
    // The rest of the page looks at the same one; all of them together are nobody in particular.
    if (selection && one.row >= 0) selection.pick(one.row);
  };
  const layout = arranged?.layout ?? null;
  const moment = times.moments[spot?.at ?? -1];
  const canSearch = chosen.showSearch && series.length > MANY;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <Period times={reading.times} say={say} />
      <CellAside>
        <Together total={reading.total} say={say} />
        {canSearch ? (
          <SearchField
            label={t("search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            className="w-40 shrink-0"
          />
        ) : null}
      </CellAside>
      <div
        ref={box}
        className={`relative -mt-1 flex min-h-0 min-w-0 flex-1 flex-col pt-1 ${EDGE_TO_EDGE}`}
      >
        <PlotRuler />
        <div ref={place} data-findings-body="" className="relative min-h-0 min-w-0 flex-1">
          {room && layout ? (
            /* As tall as it has to be: no style is needed to say it. */
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${room.width} ${Math.max(1, layout.least)}`}
              className="pointer-events-none block w-full"
            />
          ) : null}
          <div className={layout ? "absolute inset-0 flex flex-col" : "flex flex-col"}>
            <div className={layout?.beside ? "flex min-w-0 items-center" : "min-w-0"}>
              <div ref={words} className={layout?.beside ? `${SAID.width} shrink-0` : "min-w-0"}>
                <Front
                  row={top}
                  told={told}
                  say={say}
                  chosen={chosen}
                  onTell={(news) => setPicked({ at: top.one.at, news })}
                />
              </div>
              {frame ? (
                <Plot
                  frame={frame}
                  paint={paint}
                  values={top.one.values}
                  label={t("label", {
                    name: say.name(top.one),
                    said: told ? say.tells(told) : say.untold,
                    value: say.measure,
                    span: say.span(times.moments.length),
                  })}
                  spot={spot?.at ?? null}
                  onSpot={setSpot}
                />
              ) : null}
            </div>
            {arranged ? (
              <List
                list={arranged.layout.list}
                since={since}
                shown={arranged.shown}
                most={arranged.columns}
                say={say}
                chosen={chosen}
                top={top.one}
                untold={untold !== null}
                onPick={pick}
                onOpen={(key) => setOpened(new Set([...opened, key]))}
                onMore={() => setAll(true)}
              />
            ) : null}
            {found && groups.length === 0 ? (
              <p className={`${PLOT_NOTE} border-t-(length:--mx-border-thin) px-card py-2`}>
                {t("notFound")}
              </p>
            ) : null}
            {room && showQuiet && series.length > 1 ? (
              <Quiet
                quiet={edition.quiet}
                isOpen={isCalm}
                say={say}
                across={room.width}
                inset={room.inset}
                widthOf={room.widthOf}
                onOpen={() => setCalm(!isCalm)}
              />
            ) : null}
          </div>
        </div>
        <Notes reading={reading} say={say} className="flex flex-col gap-1 px-card pt-1 pb-3" />
      </div>
      {spot && moment && chosen.showCard ? (
        <BesideMouse at={spot}>
          <div data-findings-card="">
            <TimeCard one={top.one} at={spot.at} moment={moment} say={say} chosen={chosen} />
          </div>
        </BesideMouse>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {spot?.by === "keys" && moment ? aloudOf(top.one, spot.at, moment, say, chosen) : null}
      </p>
    </div>
  );
}

/** Those nothing happened to are asked for too. */
const CALM = { together: true, isCalm: true } as const;

/** A line for each one something happened to: it fits in a narrow cell, without any drawing. */
function Lines({ known }: { known: Known }) {
  const { result, interactions, reading, edition, say, chosen } = known;
  const { t } = say;
  const [isOpen, setOpen] = useState(false);
  const selection = useMemo(() => rowSelection(interactions, result), [interactions, result]);
  const { quiet } = edition;
  const last = reading.times.moments.length - 1;
  // While nothing can be told of anybody, all of them are listed with their figure.
  const told = useMemo(
    (): readonly Row[] =>
      reading.untold
        ? groupsOf(edition, { ...CALM, found: null }).flatMap(({ rows }) => rows)
        : edition.told,
    [reading, edition],
  );
  const shown = isOpen
    ? told
    : told.slice(0, told.length === chosen.limit + 1 ? undefined : chosen.limit);
  const hidden = told.length - shown.length;
  return (
    <>
      <Period times={reading.times} say={say} />
      {reading.total ? (
        <CellAside>
          <Together total={reading.total} say={say} />
        </CellAside>
      ) : null}
      {reading.untold || told.length === 0 ? <Note>{say.untold}</Note> : null}
      {told.length === 0 ? null : (
        <ul data-findings-lines="" className="m-0 -my-1 flex list-none flex-col p-0">
          {shown.map(({ one, news: [news] }) => {
            const name = say.name(one);
            const isChosen = one.row >= 0 && !!selection?.isChosen(result.rows[one.row] ?? []);
            const change = one.changes[last] ?? null;
            const share = say.shareOf(one, last);
            return (
              <li
                key={one.at}
                data-enter="row"
                data-findings-row={one.at}
                className={`relative flex min-w-0 items-start gap-2.5 py-1.5 text-body ${isChosen ? "bg-primary/10" : ""}`}
              >
                {chosen.showMarks && one.at >= 0 ? (
                  <LookTile names={chosen.names} value={one.who} name={name} size="small" />
                ) : null}
                <p className="m-0 min-w-0 flex-1 break-words text-muted-foreground">
                  {selection && one.row >= 0 ? (
                    <button
                      type="button"
                      aria-pressed={isChosen}
                      onClick={() => selection.pick(one.row)}
                      className="m-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left font-emphasis text-foreground after:absolute after:inset-0 after:content-['']"
                    >
                      {name}
                    </button>
                  ) : (
                    <strong className="font-emphasis text-foreground">{name}</strong>
                  )}{" "}
                  {news ? say.tells(news) : null}
                </p>
                {chosen.showFigure ? (
                  <span className="numeric shrink-0 text-right">{say.bareOf(one, last)}</span>
                ) : null}
                {chosen.showShare && share !== null ? (
                  <span className="numeric shrink-0 text-right">{share}</span>
                ) : null}
                {chosen.change === "none" ? null : (
                  <span
                    className={`numeric min-w-12 shrink-0 text-right ${say.tone(change) === "quiet" ? "text-muted-foreground" : toneClass(say.tone(change))}`}
                  >
                    {say.change(one, last) ?? t("none")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 || (isOpen && told.length > chosen.limit) ? (
        <button
          type="button"
          onClick={() => setOpen(!isOpen)}
          className="w-fit cursor-pointer border-0 bg-transparent p-0 text-caption text-muted-foreground hover:text-foreground"
        >
          {isOpen ? t("less") : t("more", { count: hidden })}
        </button>
      ) : null}
      {chosen.showQuiet && quiet.length > 0 && !reading.untold ? (
        <p data-findings-quiet="" className={`${PLOT_NOTE} line-clamp-2 break-words`}>
          <span className="font-emphasis text-foreground">
            {t("quiet", { count: quiet.length })}
          </span>
          {"  "}
          {quiet.map(say.name).join(", ")}
        </p>
      ) : null}
      <Notes reading={reading} say={say} className="flex flex-col gap-1" />
    </>
  );
}
