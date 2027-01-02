"use client";

/**
 * The viewer of a published page (ADR 0166): the grid, the containers and, for each widget, its
 * data and its code. It asks for the data of all the widgets in sight in a single request, and for
 * those of a closed tab when it is opened (ADR 0459). When the address variables change, the server
 * builds the page again and here only the widgets whose data depend on what changed are asked for
 * (ADR 0178).
 */
import type { WidgetEventDetail, WidgetFormatEnvironment, WidgetResult } from "@mixto/widgets";
import { BesideControlsProvider } from "@mixto/widgets-kit/beside-controls";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppDataState } from "@/components/states/app-data-state";
import { FOOT_LOOK, InFoot } from "@/components/workbench/foot";
import { createComponentLoader } from "@/lib/component-loader";
import { useWidgetFormat } from "@/lib/use-widget-format";
import {
  createDataController,
  type DataController,
  type DataControllerOptions,
} from "@/lib/viewer/data-controller";
import { httpDataSource } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";
import { imageSourceOf } from "@/lib/viewer/image-source";
import { allDrawn, NO_SIGHTS, widgetsInSight, withSight } from "@/lib/viewer/in-sight";
import { resolveEvent } from "@/lib/viewer/interactions";
import type { ViewMaxWidth, ViewPage, ViewWidget } from "@/lib/viewer/model";
import { inReadingOrder } from "@/lib/viewer/reading-order";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { PageBar } from "./page-bar";
import { PreviewNotes } from "./preview-notes";
import { usePageOpen } from "./use-page-open";
import { usePageStatus } from "./use-page-status";
import { ResetValues, useVariableUrl, VariableNotices } from "./variable-bar";
import { type CellEditing, type ViewComponent, WidgetCell } from "./widget-cell";

/** The maximum width of the page: a theme size, never a measurement. */
const MAX_WIDTH: Readonly<Record<ViewMaxWidth, string>> = {
  narrow: "max-w-3xl",
  medium: "max-w-5xl",
  wide: "max-w-7xl",
  full: "max-w-none",
};

/** How many containers can go one inside another before drawing stops. */
const MAX_NESTING = 10;

const loader = createComponentLoader<ViewComponent>(WIDGET_LOADERS);

/** What the page editor adds to the page it is drawing (ADR 0329). */
export interface ViewerEditing {
  /**
   * The data controller of the editor: what is drawn may not be saved, and a widget keeps what it
   * shows while its new data arrive. It is the same function always.
   */
  readonly controller: (options: Omit<DataControllerOptions, "source">) => DataController;
  /** What goes on the cell of each widget: its mark and the way to choose it. */
  readonly cell: (widget: ViewWidget) => CellEditing;
}

const WithoutBeside = ({ children }: { children: ReactNode }) => (
  <BesideControlsProvider value={null}>{children}</BesideControlsProvider>
);

export function PageViewer({
  page,
  dataUrl = "",
  editing,
  imagesUrl,
  stateUrl,
  openUrl,
  environment,
  pagesPath,
  fallbackLocale,
  mark,
  actions,
  bare = false,
  children: after,
}: {
  page: ViewPage;
  /** Where the data of a published page are asked for. */
  dataUrl?: string | undefined;
  /** Only in the editor. */
  editing?: ViewerEditing | undefined;
  /** The route of the page images (ADR 0212). Without it, widgets show no images. */
  imagesUrl?: string | undefined;
  /** Where the preference of whoever looks is saved; `null` in the editor preview. */
  stateUrl: string | null;
  /** Where its opening is noted (ADR 0401). Only the published page on its own screen has one. */
  openUrl?: string | undefined;
  /** Only the editor preview: under which path to open the pages, in another tab. */
  pagesPath?: string | undefined;
  /** The workspace settings with which widgets write their values (ADR 0164). */
  environment: WidgetFormatEnvironment;
  /**
   * The workspace language: it is written with it if the browser does not bring the chosen format.
   */
  fallbackLocale: string;
  /** What goes beside the name of the published page, in its bar. */
  mark?: ReactNode;
  /** What can be done with the published page: it goes in its bar. */
  actions?: ReactNode;
  /** Only the widgets, which change nothing outside: the drawing of the gallery (ADR 0373). */
  bare?: boolean | undefined;
  /** What follows the page, with its same width: what the analyst says of it. */
  children?: ReactNode;
}) {
  const previewNotes = useContext(PreviewNotes);
  const t = useTranslations("viewer");
  const format = useWidgetFormat(environment, fallbackLocale);
  const [data, setData] = useState<PageDataState>({});
  const [sights, setSights] = useState(NO_SIGHTS);
  const see = useCallback(
    (id: string, drawn: boolean | null) => setSights((now) => withSight(now, id, drawn)),
    [],
  );
  const inSight = useMemo(() => widgetsInSight(page.widgets, sights), [page.widgets, sights]);
  const drawn = allDrawn(page.widgets, sights);
  const controller = useRef<DataController | null>(null);
  const variables = useMemo(
    () => Object.fromEntries(page.variables.map((v) => [v.name, v.value])),
    [page.variables],
  );
  const url = useVariableUrl(page, stateUrl, pagesPath);
  const imageSource = useMemo(
    () =>
      imagesUrl === undefined ? undefined : imageSourceOf(imagesUrl, page.versionId, variables),
    [imagesUrl, page.versionId, variables],
  );

  // In the editor the page changes with each thing that is written, and it is still the same one: its
  // widgets keep their data and ask again only if they ask for something else.
  const edited = editing?.controller;
  const versionId = edited === undefined ? page.versionId : page.id;
  useEffect(() => {
    const options = { versionId, variables: {}, onChange: setData };
    const next = edited
      ? edited(options)
      : createDataController({ ...options, source: httpDataSource(dataUrl) });
    controller.current = next;
    return () => next.stop();
  }, [edited, dataUrl, versionId]);

  // It goes after the effect that creates the controller: React runs them in this order. That
  // effect only repeats if the page changes, and then `page.widgets` changes too.
  useEffect(() => {
    controller.current?.update(
      variables,
      inSight.filter((w) => w.hasData),
    );
  }, [variables, inSight]);

  const retry = useCallback((id: string) => controller.current?.request([id]), []);

  usePageOpen(openUrl, inSight, drawn, data);
  const status = usePageStatus(page, drawn ? inSight : null, data, format);
  const reset = <ResetValues page={page} url={url} />;

  // What an event does is said by the document, not by the widget (ADR 0195). If it opens another
  // page, it only navigates there, with the values as they would be: two navigations in a row would
  // depend on their order. Over the last thing chosen, not over what is seen: a second event before
  // the page of the first arrives is built on it (`pending-values.ts`).
  const { apply, open, latest } = url;
  const emit = useCallback(
    (widget: ViewWidget, event: string, detail: WidgetEventDetail, result: WidgetResult | null) => {
      if (bare) return;
      const outcome = resolveEvent({
        interactions: widget.interactions,
        event,
        detail,
        result,
        variables: latest(),
      });
      if (outcome.open) open(outcome.open.slug, outcome.open.pass);
      else if (outcome.missingTarget) open(null, new Map());
      else apply(outcome.changes, outcome.reset);
    },
    [bare, latest, apply, open],
  );

  const children = useMemo(() => {
    const out = new Map<string, ViewWidget[]>();
    for (const widget of page.widgets) {
      const key = widget.parent?.widget ?? "";
      const list = out.get(key);
      if (list) list.push(widget);
      else out.set(key, [widget]);
    }
    return out;
  }, [page.widgets]);

  const lent = useMemo(
    () => new Set(page.widgets.flatMap((widget) => widget.beside ?? [])),
    [page.widgets],
  );

  const grid = (widgets: readonly ViewWidget[], depth: number, area?: string): ReactNode => (
    <div data-mx-grid="" data-mx-area={area}>
      {widgets.filter((widget) => !lent.has(widget.id)).map((w) => cell(w, depth))}
    </div>
  );

  const cell = (widget: ViewWidget, depth: number): ReactNode => {
    const inside = depth < MAX_NESTING ? (children.get(widget.id) ?? []) : [];
    const byArea = new Map<string, ViewWidget[]>();
    for (const child of inside) {
      const area = child.parent?.area ?? "";
      byArea.set(area, [...(byArea.get(area) ?? []), child]);
    }
    const names = widget.areas ?? [...byArea.keys()];
    const areas = Object.fromEntries(
      names.map((name) => {
        const held = grid(inReadingOrder(byArea.get(name) ?? []), depth + 1, name);
        // What a container was lent is for its own bar, not for those of what it holds.
        return [name, widget.beside ? <WithoutBeside key={name}>{held}</WithoutBeside> : held];
      }),
    );
    // The controls it was lent are drawn here, where the page is known, and it says where they go.
    const controls = (widget.beside ?? []).flatMap(
      (id) => page.widgets.find((one) => one.id === id) ?? [],
    );
    const own = (
      <WidgetCell
        key={widget.id}
        widget={widget}
        data={data[widget.id]}
        loader={loader}
        format={format}
        onRetryData={retry}
        variables={page.variables}
        onEmit={emit}
        imageSource={imageSource}
        period={page.period ?? null}
        onSight={see}
        editing={editing?.cell(widget)}
        areas={areas}
        orphans={
          inside.length === 0 ? null : Object.entries(areas).map(([n, g]) => <div key={n}>{g}</div>)
        }
      />
    );
    if (controls.length === 0) return own;
    return (
      <BesideControlsProvider
        key={widget.id}
        value={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {controls.map((control) => cell(control, depth))}
          </div>
        }
      >
        {own}
      </BesideControlsProvider>
    );
  };

  const published = !bare && pagesPath === undefined;
  const inEditor = editing !== undefined;
  const notices = bare ? null : <VariableNotices page={page} url={url} withReset={inEditor} />;
  const content = (
    <>
      {bare ? null : published ? (
        page.description === null ? null : (
          <p className="text-body text-muted-foreground">{page.description}</p>
        )
      ) : (
        // Inside the editor, the screen title is its own: this is a second-level one. The bar of the
        // editor already says it, with how it stands, so there it is only heard.
        <header
          className={`flex flex-wrap items-baseline gap-x-2 ${inEditor && page.description === null ? "sr-only" : ""}`}
        >
          <h2 className={inEditor ? "sr-only" : "text-body-large font-strong"}>{page.title}</h2>
          {page.description === null ? null : (
            <p className="text-body text-muted-foreground">{page.description}</p>
          )}
          {inEditor || status === null ? null : (
            <p className="numeric flex min-h-[1lh] flex-wrap gap-x-2 text-caption text-muted-foreground">
              {status}
              {reset}
            </p>
          )}
        </header>
      )}
      {inEditor ? (
        <InFoot>
          {notices}
          {bare ? null : previewNotes?.(data, environment.timeZone)}
        </InFoot>
      ) : null}
      {page.widgets.length === 0 ? (
        <AppDataState kind="empty" body={t("noWidgets")} />
      ) : (
        grid(children.get("") ?? [], 0)
      )}
    </>
  );
  const width = `mx-auto flex w-full flex-col gap-4 ${MAX_WIDTH[page.maxWidth]}`;
  if (!published) return <article className={width}>{content}</article>;
  return (
    // It brings its own bar, and takes the whole width the frame has (`AppShell`).
    <article
      data-full
      data-own-bar
      className={`flex flex-col md:[--mx-sticky-top:calc(var(--spacing)*11)] ${
        status === null
          ? "[--mx-sticky-top:calc(var(--spacing)*12)]"
          : "[--mx-sticky-top:calc(var(--spacing)*18)]"
      }`}
    >
      <PageBar title={page.title} mark={mark} status={status} reset={reset} actions={actions} />
      {/* The bar that carries the controls goes right under that of the page, as one more line of it. */}
      <div
        className={`${width} px-4 pb-5 md:px-5 ${lent.size > 0 && page.description === null ? "pt-1" : "pt-3"}`}
      >
        {content}
        {after}
      </div>
      <div className={FOOT_LOOK}>{notices}</div>
    </article>
  );
}
