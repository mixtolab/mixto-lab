"use client";

/**
 * A cell of the grid: the frame of a widget and its states. The component of the type only draws
 * when there is something to draw; every state (loading, no data, error, no permission, incomplete,
 * late) comes from the common catalog (D5). No type is named here.
 */
import type { ChartSurface } from "@mixto/core";
import type { DataModelErrorCode, DataModelNoticeCode } from "@mixto/core/data-model";
import { tolerantFormatter } from "@mixto/core/format";
import { Skeleton } from "@mixto/ui";
import type {
  WidgetData,
  WidgetEventDetail,
  WidgetFormat,
  WidgetImages,
  WidgetInteractions,
  WidgetPeriod,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
import { CellHeadProvider } from "@mixto/widgets-kit/cell-head";
import { ChartSurfaceContext, ChartSurfaceProvider } from "@mixto/widgets-kit/chart-tokens";
import { EntranceStage, useEntranceMemory } from "@mixto/widgets-kit/entrance-stage";
import { columnLabel } from "@mixto/widgets-kit/name";
import { useLocale, useTranslations } from "next-intl";
import {
  type ComponentType,
  type ReactNode,
  type RefObject,
  Suspense,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { AppDataState } from "@/components/states/app-data-state";
import type { ComponentLoader } from "@/lib/component-loader";
import { dataView, type WidgetDataState } from "@/lib/viewer/data-state";
import { widgetInteractionView } from "@/lib/viewer/interactions";
import type { ViewVariable, ViewWidget } from "@/lib/viewer/model";
import { DATA_SHAPE_CAUSES, SET_NOTICES, type WidgetFormula } from "@/lib/viewer/protocol";
import { useNearViewport } from "./use-near-viewport";
import { WidgetBoundary } from "./widget-boundary";

/** The notices of the figures that have a text. `truncated` comes out like the other data. */
const DATA_NOTICES = [
  "restricted",
  "measure_not_available",
  "currency_missing",
  "rate_missing",
  "rate_fallback",
  "unmatched_rows",
  "photo_date",
  "photo_missing",
  "source_freshness",
  "empty_operands",
  // A formula with `COMPARED` or `CHANGE` in a widget that is compared with nothing (ADR 0283).
  "comparison_required",
  // Why a measure goes empty, when there is something to say of it (ADR 0430).
  ...SET_NOTICES,
] as const satisfies readonly (DataModelNoticeCode | DataModelErrorCode)[];

/** The days of some photos, as the workspace writes its dates. */
function writtenDates(dates: readonly string[], format: WidgetFormat): string {
  const write = tolerantFormatter(format.environment).of({ kind: "date", dateStyle: "medium" });
  return dates
    .map((date) => {
      const written = write(date);
      return written.ok ? written.text : date;
    })
    .join(", ");
}

/** What those columns are called, of the ones the widget has and somebody gave a name to. */
function calledIn(data: WidgetData | null, names: readonly string[]): string {
  const columns = data?.main?.columns ?? [];
  return names
    .flatMap(
      (name) =>
        columnLabel(
          columns.find((one) => one.name === name),
          null,
        ) ?? [],
    )
    .join(", ");
}

export type ViewComponent = ComponentType<WidgetViewProps<ReactNode>>;

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly component: ViewComponent }
  | { readonly kind: "failed" };

const LOADING: Loaded = { kind: "loading" };

/**
 * The component of the type, from when the cell wants it. `retry` asks for it again. A widget that
 * becomes of another type while it is edited starts over: what it has is of the previous one.
 */
function useWidgetComponent(
  loader: ComponentLoader<ViewComponent>,
  type: string,
  wanted: boolean,
): { loaded: Loaded; retry: () => void } {
  const [found, setFound] = useState<{ type: string; loaded: Loaded }>({ type, loaded: LOADING });
  const loaded = found.type === type ? found.loaded : LOADING;
  // It is asked for while it is «cargando»: retrying is going back to that state.
  const pending = wanted && loaded.kind === "loading";
  useEffect(() => {
    if (!pending) return;
    let current = true;
    const keep = (next: Loaded) => {
      if (current) setFound({ type, loaded: next });
    };
    loader.load(type).then(
      (component) => keep({ kind: "ready", component }),
      (error: unknown) => {
        console.error(error);
        keep({ kind: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [loader, type, pending]);
  return { loaded, retry: () => setFound({ type, loaded: LOADING }) };
}

/** What the page editor puts on a cell, drawn by the editor's own code (ADR 0329). */
export interface CellEditing {
  readonly className: string;
  /** The way to choose the widget without a pointer. */
  readonly control: ReactNode;
  /** What is seen in the place of what the widget would draw, under its title. */
  readonly instead?: ReactNode;
}

export interface WidgetCellProps {
  readonly widget: ViewWidget;
  /** How its data are going; without data, `undefined`. */
  readonly data: WidgetDataState | undefined;
  readonly loader: ComponentLoader<ViewComponent>;
  /** How it writes its values: the workspace settings. */
  readonly format: WidgetFormat;
  readonly onRetryData: (id: string) => void;
  /** The page variables: the widget only sees those its interactions name. */
  readonly variables: readonly ViewVariable[];
  /** An event of the widget, with the main shape it had in view (ADR 0195). */
  readonly onEmit: (
    widget: ViewWidget,
    event: string,
    detail: WidgetEventDetail,
    result: WidgetResult | null,
  ) => void;
  /** What goes in each area of a container. */
  readonly areas: Readonly<Record<string, ReactNode>>;
  /** The children of a container that cannot be drawn: they are shown all the same, below. */
  readonly orphans: ReactNode;
  /** The address of the own origin of an image of a widget (ADR 0212). */
  readonly imageSource?: ((widget: string, image: string, row?: number) => string) | undefined;
  /** The dates the page is showing (ADR 0297). */
  readonly period?: WidgetPeriod | null | undefined;
  /**
   * The cell is on the page, and whether what it holds is too, if it is a container; `null` when it goes
   * away. Its data are asked for from then on (ADR 0459).
   */
  readonly onSight?: ((id: string, drawn: boolean | null) => void) | undefined;
  /** Only in the page editor. */
  readonly editing?: CellEditing | undefined;
  /** It goes inside a panel that already is its card (the home, ADR 0306). */
  readonly inPanel?: boolean | undefined;
}

/**
 * The background of the cell and the surface it declares to its charts, together: a chart is drawn
 * on a canvas and does not see the class, so it has to be told on which background it goes (ADR
 * 0194). If the cell changes background, both change; `widget-cell.test.tsx` checks that they say
 * the same.
 */
export const CELL_SURFACE = "card" satisfies ChartSurface;
/** Widgets inherit `break-words`: a long figure without spaces breaks and does not overflow. */
export const CELL_CLASS =
  "flex min-w-0 flex-col gap-3 break-words rounded-theme-large border bg-card p-card text-card-foreground";

/**
 * The cell without a card (ADR 0292): that of a control, which goes in the filter row under the
 * title, as tall as what it has and over the sheet. Its title still names the region for the screen
 * reader; by sight the control's chip says it.
 */
export const BARE_CELL_CLASS = "flex min-w-0 flex-col gap-1 break-words";
export const BARE_CELL_SURFACE = "page" satisfies ChartSurface;

/**
 * A container's cell (ADR 0296): no card, its title still in sight. It paints nothing, so its charts
 * go on whatever it is over: the page or, inside a panel, that panel (ADR 0390).
 */
export const PLAIN_CELL_CLASS = "flex min-w-0 flex-col gap-3 break-words";

/**
 * Inside a panel: the padding of a card without its line, and room for a chart or a few rows. Its
 * padding is that of the header of the panel, so both start on the same line.
 */
export const PANEL_CELL_CLASS =
  "flex min-h-92 min-w-0 flex-col gap-3 break-words p-card [--mx-card-padding:--spacing(4)]";

/** What is only a sentence (ADR 0311) has no card either, and measures what it says. */
const FRAMES = {
  panel: { className: PANEL_CELL_CLASS, surface: CELL_SURFACE },
  card: { className: CELL_CLASS, surface: CELL_SURFACE },
  plain: { className: PLAIN_CELL_CLASS, surface: null },
  text: { className: PLAIN_CELL_CLASS, surface: null },
  bare: { className: BARE_CELL_CLASS, surface: BARE_CELL_SURFACE },
} as const;

/**
 * The title of a cell. If the widget puts something before it (whose list it is, for example), that
 * is what is read first, and the title goes to the end of the line as what it is about.
 */
export const TITLE_CLASS =
  "min-w-0 text-body-large font-strong peer-[:not(:empty)]:ml-auto peer-[:not(:empty)]:text-caption peer-[:not(:empty)]:font-regular peer-[:not(:empty)]:text-muted-foreground";

export function WidgetCell(props: WidgetCellProps) {
  const { widget, editing, onSight, loader } = props;
  const ref = useRef<HTMLElement>(null);
  const heading = useId();
  const near = useNearViewport(ref);
  const container = widget.areas !== null;
  // Nothing in its place is also said with `null`, as with everything that is drawn.
  const instead = editing?.instead ?? null;
  const draws = widget.status === "ready" && instead === null;
  // A container does not wait to be near: it weighs little, and until it is drawn nobody knows what it
  // holds is seen. Each one of those waits on its own.
  const component = useWidgetComponent(loader, widget.type, draws && (near || container));
  const drawn = !container || !draws || component.loaded.kind !== "loading";
  useEffect(() => {
    onSight?.(widget.id, drawn);
    return () => onSight?.(widget.id, null);
  }, [onSight, widget.id, drawn]);
  const behind = useContext(ChartSurfaceContext);
  // The places of the title line that the widget may fill (ADR 0311 and 0424).
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  const [aside, setAside] = useState<HTMLElement | null>(null);
  const title = widget.frame === "bare" ? null : widget.title;
  const head = useMemo(
    () => (title === null ? null : { title, lead, beside, aside }),
    [title, lead, beside, aside],
  );
  const bare = widget.frame === "bare";
  // Anything that does not say otherwise is a card.
  const panel = props.inPanel && widget.frame !== "plain" && widget.frame !== "text" && !bare;
  const frame = panel ? FRAMES.panel : (FRAMES[widget.frame] ?? FRAMES.card);
  return (
    <section
      ref={ref}
      data-mx-cell={widget.id}
      data-mx-frame={widget.frame}
      // Nothing between the header of the panel and the piece: a table goes up to its line.
      data-mx-under-header={props.inPanel && widget.title === null ? "" : undefined}
      aria-labelledby={widget.title === null ? undefined : heading}
      className={editing ? `${frame.className} ${editing.className}` : frame.className}
    >
      {editing?.control}
      {widget.title === null ? null : bare ? (
        <h2 id={heading} className="sr-only">
          {widget.title}
        </h2>
      ) : (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <div
            ref={setLead}
            className="peer flex min-w-0 items-center gap-2 self-center empty:hidden"
          />
          <h2 id={heading} className={TITLE_CLASS}>
            {widget.title}
          </h2>
          <div ref={setBeside} className="flex min-w-0 items-baseline empty:hidden" />
          <div
            ref={setAside}
            className="ml-auto flex min-w-0 items-center gap-2 self-center empty:hidden"
          />
        </div>
      )}
      <CellHeadProvider value={head}>
        <ChartSurfaceProvider surface={frame.surface ?? behind}>
          {instead ?? <WidgetBody {...props} {...component} cell={ref} />}
        </ChartSurfaceProvider>
      </CellHeadProvider>
    </section>
  );
}

function WidgetBody({
  widget,
  data,
  loaded,
  retry,
  format,
  onRetryData,
  variables,
  onEmit,
  areas,
  orphans,
  imageSource,
  period,
  cell,
}: WidgetCellProps &
  ReturnType<typeof useWidgetComponent> & { cell: RefObject<HTMLElement | null> }) {
  const t = useTranslations("viewer");
  const states = useTranslations("dataStates");
  const locale = useLocale();
  const memory = useEntranceMemory();
  const available = widget.status === "ready";
  const view = widget.hasData ? dataView(data) : null;
  const drawable = available && (view === null || view.instead === null);
  const result = view?.data?.main ?? null;
  const interactions = useMemo<WidgetInteractions>(
    () => ({
      ...widgetInteractionView(widget.interactions, variables),
      emit: (event, detail = {}) => onEmit(widget, event, detail, result),
    }),
    [widget, variables, onEmit, result],
  );
  // Other data or other options may well be drawn, even if the previous ones could not.
  const drawnData = view?.data ?? null;
  const attempt = useMemo(
    () => ({ drawnData, options: widget.options }),
    [drawnData, widget.options],
  );
  const images = useMemo<WidgetImages | undefined>(
    () =>
      imageSource === undefined
        ? undefined
        : { src: (image, row) => imageSource(widget.id, image, row) },
    [imageSource, widget.id],
  );
  // The state takes up the cell the grid gives it, not its own height (ADR 0182). With the children
  // of a broken container below, the cell grows with them and the state asks for its height again.
  // In a cell without a card (a control, ADR 0292) the grid gives it no height: a state that is not
  // «cargando» asks for its own and goes in a card, with the control name in view, so that it is
  // read which filter it is about and its button can be touched.
  const bare = widget.frame === "bare";
  const fill = orphans === null && !bare;
  // While loading, a control takes up the height of its chip: the page does not go down to go back
  // up when the data arrive (ADR 0182). A narrow filter cannot show the sentence: its shape, and
  // the words for screen readers. The shape takes a width of its own: in the filter bar a cell is
  // as wide as what it holds.
  // A sentence holds its line, and two on a phone: the grid gives it no height either (ADR 0311).
  const loading =
    widget.frame === "text" ? (
      <div role="status" aria-busy className="flex h-[2lh] items-center text-body sm:h-[1lh]">
        <span className="sr-only">{states("loading.title")}</span>
        <Skeleton className="max-w-96" />
      </div>
    ) : bare ? (
      <div role="status" aria-busy className="flex h-control min-w-24">
        <span className="sr-only">{states("loading.title")}</span>
        <Skeleton shape="chip" />
      </div>
    ) : (
      <AppDataState kind="loading" fill={fill} />
    );
  const framed = (state: ReactNode) =>
    bare ? (
      <div className={CELL_CLASS}>
        {widget.title === null ? null : (
          // The title is already read by the screen reader in the region header.
          <p aria-hidden="true" className="m-0 text-body font-strong">
            {widget.title}
          </p>
        )}
        {state}
      </div>
    ) : (
      state
    );

  // What fails of the widget itself is not a failure of its data: it does not carry that title.
  const broken = (body: string, onRetry?: () => void) => (
    <AppDataState
      kind="error"
      fill={fill}
      title={t("brokenTitle")}
      body={body}
      {...(onRetry ? { onRetry } : {})}
    />
  );

  // What a figure has in particular (ADR 0246 and 0274) is said next to it. Of those left empty, which ones,
  // as the widget calls them: one that it does not draw is not a name for whoever looks.
  const empty = calledIn(data?.kind === "ready" ? data.data : null, view?.emptyFigures ?? []);
  const saidOf = (code: (typeof DATA_NOTICES)[number]): string => {
    if (code === "photo_date" && view?.photos?.length) {
      return t("photoOf", { dates: writtenDates(view.photos, format) });
    }
    return code === "empty_operands" && empty !== ""
      ? t("emptyFigures", { names: empty })
      : t(`notices.${code}`);
  };
  const said = DATA_NOTICES.filter((code) => view?.notices?.includes(code)).map(
    (code): [string, string] => [code, saidOf(code)],
  );
  if (view?.emptyVariables?.length) {
    const names = view.emptyVariables
      .map((name) => variables.find((one) => one.name === name)?.label ?? name)
      .join(", ");
    said.push(["empty_variable", t("emptyVariables", { names })]);
  }
  const beside = [
    ...(view?.beside.map((kind) => <AppDataState key={kind} kind={kind} />) ?? []),
    // One after the other: a line for each would take the room of what it speaks of.
    ...(said.length === 0
      ? []
      : [
          <div
            key="said"
            className="flex flex-wrap gap-x-4 gap-y-0.5 text-caption text-muted-foreground"
          >
            {said.map(([code, text]) => (
              <p key={code} role="note" className="m-0">
                {text}
              </p>
            ))}
          </div>,
        ]),
  ];

  // A container that cannot be drawn does not take its children with it.
  const withOrphans = (state: ReactNode) => (
    <>
      {framed(state)}
      {orphans}
    </>
  );

  if (!available) {
    return withOrphans(broken(t("unavailable")));
  }
  if (view?.instead === "error" && data?.kind === "error") {
    const stale = data.reason === "stale_page";
    // Asking for the same again would give the same: changing what was asked is offered, not
    // retrying.
    const tooMuch =
      data.reason === "too_much_data" ||
      data.reason === "missing_field" ||
      data.reason === "period_split" ||
      data.reason === "detail_not_available" ||
      data.reason === "model_cannot_answer" ||
      // What changed while it was being read may well come out right next time.
      (data.reason !== "source_changed" &&
        DATA_SHAPE_CAUSES.some((cause) => cause === data.reason));
    return withOrphans(
      <AppDataState
        kind="error"
        fill={fill}
        body={
          data.sourceClass
            ? t(`sourceErrors.${data.sourceClass}`)
            : data.field !== undefined
              ? t("missingField", { name: data.field })
              : data.period !== undefined
                ? t("periodSplit", { period: data.period })
                : t(`dataErrors.${data.reason}`)
        }
        action={
          tooMuch ? undefined : (
            <button
              type="button"
              className={buttonSecondary}
              onClick={() => (stale ? window.location.reload() : onRetryData(widget.id))}
            >
              {stale ? t("reload") : t("retry")}
            </button>
          )
        }
      />,
    );
  }
  if (view?.instead === "loading" && (bare || widget.frame === "text")) {
    // The data have not arrived yet: it takes up the height it will have, as on loading its code.
    return (
      <>
        {beside}
        {loading}
        {orphans}
      </>
    );
  }
  if (view?.instead && view.instead !== "error") {
    return withOrphans(
      <>
        {beside}
        <AppDataState kind={view.instead} fill={fill} />
      </>,
    );
  }
  if (loaded.kind === "failed") {
    return withOrphans(broken(t("loadFailed"), retry));
  }
  if (!drawable || loaded.kind === "loading") {
    return loading;
  }
  const Drawn = loaded.component;
  const drawn = (
    <Drawn
      id={widget.id}
      type={widget.type}
      options={widget.options}
      data={view?.data ?? null}
      locale={locale}
      format={format}
      areas={areas}
      interactions={interactions}
      images={images}
      period={period}
    />
  );
  return (
    <>
      {beside}
      <WidgetBoundary
        resetKey={attempt}
        fallback={(again) => withOrphans(broken(t("crashed"), again))}
      >
        {/* A component that suspends (a load of its own, a piece of data it waits for) stays loading
            in its cell: without this boundary, React looks for that of the route and the whole page
            goes back to loading. */}
        <Suspense fallback={loading}>
          {widget.hasData && !bare ? (
            <EntranceStage cell={cell} memory={memory}>
              {drawn}
            </EntranceStage>
          ) : (
            drawn
          )}
        </Suspense>
      </WidgetBoundary>
      {view?.formulas?.length ? <WidgetFormulas formulas={view.formulas} /> : null}
    </>
  );
}

/** The widget formulas, closed until someone wants to read them (ADR 0274). */
export function WidgetFormulas({ formulas }: { readonly formulas: readonly WidgetFormula[] }) {
  const t = useTranslations("viewer");
  return (
    <details className="text-caption text-muted-foreground">
      <summary className="cursor-pointer">{t("formulas")}</summary>
      <dl className="mt-1 flex flex-col gap-2">
        {formulas.map(({ field, text }) => (
          <div key={`${field} ${text}`}>
            <dt className="font-emphasis">{field}</dt>
            <dd>
              <code className="whitespace-pre-wrap break-words">{text}</code>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
