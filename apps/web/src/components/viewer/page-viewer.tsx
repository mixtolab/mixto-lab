"use client";

/**
 * The viewer of a published page (ADR 0166): the grid, the containers and, for each widget, its
 * data and its code. It asks for the data of all the widgets in a single request. When the address
 * variables change, the server builds the page again and here only the widgets whose data depend on
 * what changed are asked for (ADR 0178).
 */
import type {
  WidgetEventDetail,
  WidgetFormat,
  WidgetFormatEnvironment,
  WidgetResult,
} from "@mixto/widgets";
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
import { PageHeader } from "@/components/page-header";
import { AppDataState } from "@/components/states/app-data-state";
import { createComponentLoader } from "@/lib/component-loader";
import { engineLocale } from "@/lib/engine-locale";
import {
  createDataController,
  type DataController,
  type DataControllerOptions,
} from "@/lib/viewer/data-controller";
import { httpDataSource } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";
import { imageSourceOf } from "@/lib/viewer/image-source";
import { resolveEvent } from "@/lib/viewer/interactions";
import type { ViewMaxWidth, ViewPage, ViewWidget } from "@/lib/viewer/model";
import { inReadingOrder } from "@/lib/viewer/reading-order";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { PreviewNotes } from "./preview-notes";
import { usePageStatus } from "./use-page-status";
import { ResetValues, useVariableUrl, VariableBar } from "./variable-bar";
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

export function PageViewer({
  page,
  dataUrl = "",
  editing,
  imagesUrl,
  stateUrl,
  environment,
  pagesPath,
  fallbackLocale,
  actions,
  bare = false,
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
  /** Only the editor preview: under which path to open the pages, in another tab. */
  pagesPath?: string | undefined;
  /** The workspace settings with which widgets write their values (ADR 0164). */
  environment: WidgetFormatEnvironment;
  /**
   * The workspace language: it is written with it if the browser does not bring the chosen format.
   */
  fallbackLocale: string;
  /** What can be done with the published page: it goes in its header. */
  actions?: ReactNode;
  /** Only the widgets, which change nothing outside: the drawing of the gallery (ADR 0373). */
  bare?: boolean | undefined;
}) {
  const previewNotes = useContext(PreviewNotes);
  const t = useTranslations("viewer");
  const reasons = useTranslations("format.reasons");
  const { locale, timeZone, currency, weekStart } = environment;
  // The same object while they do not change: a component does not prepare its shapes again.
  const format = useMemo<WidgetFormat>(
    () => ({
      environment: {
        locale: engineLocale(locale, fallbackLocale),
        timeZone,
        currency,
        weekStart,
        language: fallbackLocale,
      },
      reasonText: (reason) => reasons(reason),
    }),
    [locale, fallbackLocale, timeZone, currency, weekStart, reasons],
  );
  const [data, setData] = useState<PageDataState>({});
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
      page.widgets.filter((w) => w.hasData),
    );
  }, [variables, page.widgets]);

  const retry = useCallback((id: string) => controller.current?.request([id]), []);

  const status = usePageStatus(page, data, format);
  const subtitle =
    page.description === null && status === null ? null : (
      <>
        {page.description === null ? null : <span className="block">{page.description}</span>}
        {/* On a phone the line takes two, and both are held: the time arrives with the data. */}
        {status === null ? null : (
          <span className="block min-h-[2lh] sm:min-h-[1lh]">
            {status}
            <ResetValues page={page} url={url} />
          </span>
        )}
      </>
    );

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

  const grid = (widgets: readonly ViewWidget[], depth: number): ReactNode => (
    <div data-mx-grid="">
      {widgets.map((widget) => {
        const inside = depth < MAX_NESTING ? (children.get(widget.id) ?? []) : [];
        const byArea = new Map<string, ViewWidget[]>();
        for (const child of inside) {
          const area = child.parent?.area ?? "";
          byArea.set(area, [...(byArea.get(area) ?? []), child]);
        }
        const names = widget.areas ?? [...byArea.keys()];
        const areas = Object.fromEntries(
          names.map((name) => [name, grid(inReadingOrder(byArea.get(name) ?? []), depth + 1)]),
        );
        return (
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
            editing={editing?.cell(widget)}
            areas={areas}
            orphans={
              inside.length === 0
                ? null
                : Object.entries(areas).map(([n, g]) => <div key={n}>{g}</div>)
            }
          />
        );
      })}
    </div>
  );

  return (
    <article className={`mx-auto flex w-full flex-col gap-4 ${MAX_WIDTH[page.maxWidth]}`}>
      {bare ? null : pagesPath === undefined ? (
        <PageHeader title={page.title} subtitle={subtitle} actions={actions} />
      ) : (
        // Inside the editor, the screen title is its own: this is a second-level one.
        <header className="flex flex-col gap-1">
          <h2 className="text-subtitle font-strong">{page.title}</h2>
          {subtitle === null ? null : <p className="text-body text-muted-foreground">{subtitle}</p>}
        </header>
      )}
      {pagesPath === undefined ? null : previewNotes?.(data, timeZone)}
      {bare ? null : <VariableBar page={page} url={url} withReset={status === null} />}
      {page.widgets.length === 0 ? (
        <AppDataState kind="empty" body={t("noWidgets")} />
      ) : (
        grid(children.get("") ?? [], 0)
      )}
    </article>
  );
}
