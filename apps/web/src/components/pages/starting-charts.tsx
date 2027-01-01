"use client";

/**
 * What a page that is still empty shows (ADR 0369): charts already drawn with the data beside it. They
 * are asked for the same way as a page that is being written, so what is seen is what stays in it.
 * Nobody asked for them: from a source that charges for each reading they only bring what is already
 * kept, and the rest wait to be chosen.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer, type ViewerEditing } from "@/components/viewer/page-viewer";
import { workspaceHref } from "@/lib/nav";
import type { PageClient } from "@/lib/page-editor/client";
import { editingController } from "@/lib/page-editor/editing-controller";
import type { DocumentObject } from "@/lib/page-editor/model";
import type { DataSource } from "@/lib/page-editor/place-field";
import {
  inPlace,
  leftOut,
  NOTHING_SEEN,
  type Seen,
  type StartingCatalog,
  type StartingChart,
  sawData,
  startingCharts,
  startingPage,
  stillStands,
} from "@/lib/page-editor/starting-charts";
import { httpDataSource, type WidgetDataSource } from "@/lib/viewer/data-source";
import { GRID_BREAKPOINTS, gridCss } from "@/lib/viewer/grid-css";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { choosingCell, useCellChoice } from "./cell-editing";
import { type SavedPreview, usePagePreview } from "./page-preview";
import { typeIcon } from "./type-look";

/** The name of the container that decides how many go side by side: that of its class. */
const CONTAINER = "starting";

/** How many charts are read at most to find the ones that say something. */
const MOST_READ = 18;

const NONE: ReadonlySet<string> = new Set();

interface Known {
  readonly of: string;
  readonly seen: Seen;
  /** The charts whose data nobody has read yet, and reading them has a cost. */
  readonly unread: ReadonlySet<string>;
}
const nothingKnown = (of: string): Known => ({ of, seen: NOTHING_SEEN, unread: NONE });

export type Starting = ReturnType<typeof useStartingCharts>;

/** The charts the data beside the page give; none if there is nothing to start with. */
export function useStartingCharts({
  client,
  pageId,
  preview,
  document,
  source,
  catalog,
}: {
  client: PageClient;
  pageId: string;
  preview: SavedPreview;
  /** The page they would start; `null` while nothing is proposed. */
  document: DocumentObject | null;
  /** What the list beside the page shows. */
  source: DataSource | null;
  catalog: StartingCatalog;
}) {
  const of =
    source === null
      ? ""
      : source.kind === "model"
        ? `m:${source.model.id}`
        : `t:${source.dataset.id}`;
  const [known, setKnown] = useState<Known>(() => nothingKnown(of));
  const { seen, unread } = known.of === of ? known : nothingKnown(of);
  const { types } = catalog;
  const wanted = document !== null;

  const shownBefore = useRef<{ of: string; charts: readonly StartingChart[]; read: Set<string> }>({
    of,
    charts: [],
    read: new Set(),
  });
  const charts = useMemo(() => {
    const last = shownBefore.current;
    const before = last.of === of ? last : { of, charts: [], read: new Set<string>() };
    const planned = source === null || !wanted ? [] : startingCharts(source, types, seen);
    const next = inPlace(before.charts, planned).filter(
      (one) => before.read.has(one.key) || before.read.size < MOST_READ,
    );
    for (const one of next) before.read.add(one.key);
    shownBefore.current = { ...before, charts: next };
    return next;
  }, [of, source, wanted, types, seen]);

  // Each chart keeps its name while it is proposed: what arrives for one is never drawn as another,
  // also between two models that have columns with the same name.
  const names = useRef(new Map<string, string>());
  // By its name, each one that was proposed: one that left goes on being drawn until the next drawing
  // arrives, and what is touched is what is seen.
  const proposed = useRef(new Map<string, StartingChart>());
  const idOf = useCallback(
    (chart: StartingChart) => {
      const own = names.current.get(`${of}|${chart.key}`) ?? `start_${names.current.size + 1}`;
      names.current.set(`${of}|${chart.key}`, own);
      proposed.current.set(own, chart);
      return own;
    },
    [of],
  );
  const page = useMemo(
    () =>
      document === null || charts.length === 0
        ? null
        : startingPage(document, charts, idOf, catalog),
    [document, charts, idOf, catalog],
  );
  const { shown, problem } = usePagePreview({
    client,
    pageId,
    saved: useMemo(() => ({ ...preview, view: null }), [preview]),
    document: page,
    live: true,
  });

  const now = useRef({ of, seen, unread, charts });
  useLayoutEffect(() => {
    now.current = { of, seen, unread, charts };
  }, [of, seen, unread, charts]);
  /** Whether what arrived is drawn: what says nothing leaves its place to another chart. */
  const arrived = useCallback((part: WidgetDataPart): boolean => {
    const { of: from, charts: asked } = now.current;
    const chart = asked.find((one) => names.current.get(`${from}|${one.key}`) === part.widget);
    if (chart === undefined) return false;
    const waits = part.status === "error" && part.cause === "nothing_kept";
    const next = waits
      ? now.current.seen
      : part.status === "ok"
        ? sawData(now.current.seen, chart, part.data.main)
        : leftOut(now.current.seen, chart);
    const left = waits ? new Set([...now.current.unread, part.widget]) : now.current.unread;
    if (next !== now.current.seen || left !== now.current.unread) {
      now.current = { ...now.current, seen: next, unread: left };
      setKnown({ of: now.current.of, seen: next, unread: left });
    }
    return waits || stillStands(chart, next);
  }, []);

  return {
    charts,
    /** Drawn; `null` while the first ones are on their way. */
    view: charts.length === 0 ? null : (shown?.view ?? null),
    document: shown?.document ?? null,
    // Not only those of the data beside the page now: right after choosing others, what is still
    // drawn goes on saying so. Names are never shared between the two.
    unread: known.unread,
    arrived,
    /** The one that is drawn with that name, also while another takes its place. */
    chartOf: (id: string) => proposed.current.get(id) ?? null,
    /** There is something to start with, or it is on its way. */
    any: wanted && charts.length > 0 && (shown !== null || problem === null),
  };
}

export function StartingCharts({
  slug,
  pageId,
  client,
  preview,
  starting,
  onUse,
}: {
  slug: string;
  pageId: string;
  client: PageClient;
  preview: SavedPreview;
  starting: Starting;
  onUse: (chart: StartingChart) => void;
}) {
  const t = useTranslations("pages.starting");
  const { charts, view, document, unread, arrived, chartOf } = starting;
  const area = useRef<HTMLElement>(null);
  const from = useRef(document);
  useLayoutEffect(() => {
    from.current = document;
  }, [document]);
  const source = useMemo<WidgetDataSource>(
    () => ({
      load: (request, onPart, signal) => {
        const written = from.current;
        const { versionId: _versionId, ...rest } = request;
        return httpDataSource(client.dataUrl(pageId, null), {
          body: () => ({ ...rest, document: written, unasked: true }),
        }).load(request, (part) => (arrived(part) ? onPart(part) : undefined), signal);
      },
    }),
    [client, pageId, arrived],
  );
  const controller = useMemo(() => editingController(source), [source]);
  const use = (id: string) => {
    const chart = chartOf(id);
    if (chart !== null) onUse(chart);
  };
  const latest = useRef(use);
  useEffect(() => {
    latest.current = use;
  });
  const choose = useCallback((id: string) => latest.current(id), []);
  useCellChoice(area, choose);

  const editing: ViewerEditing = {
    controller,
    cell: (widget) => {
      const chart = chartOf(widget.id);
      const Icon = chart === null ? null : typeIcon(chart.type);
      const waits = Icon !== null && unread.has(widget.id);
      return choosingCell(
        widget.id,
        t("use", { name: widget.title ?? "" }),
        choose,
        waits ? (
          <p className="m-0 flex flex-1 flex-col items-center justify-center gap-2 text-center text-support text-muted-foreground">
            <Icon aria-hidden className="size-8" />
            {t("unread")}
          </p>
        ) : null,
      );
    },
  };
  return (
    <section ref={area} aria-label={t("label")} className="@container/starting">
      {view === null ? (
        <div aria-hidden className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {charts.map((one) => (
            <div key={one.key} className="h-83 rounded-theme-large border bg-surface" />
          ))}
        </div>
      ) : (
        <>
          <GridStyle
            css={gridCss(view.widgets, CONTAINER, GRID_BREAKPOINTS)}
            nonce={preview.nonce}
          />
          <PageViewer
            page={view}
            editing={editing}
            fallbackLocale={preview.fallbackLocale}
            environment={preview.environment}
            stateUrl={null}
            pagesPath={workspaceHref(slug, "/p/")}
          />
        </>
      )}
    </section>
  );
}
