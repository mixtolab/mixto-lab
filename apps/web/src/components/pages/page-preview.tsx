"use client";

/**
 * The page as it is written (ADR 0329). What is saved arrives drawn from the server; while there are
 * changes, each one is drawn by the server too, over the document that has not been saved. A chart is
 * chosen here by clicking on it, and what was written and cannot be drawn leaves the page as it was.
 */
import { breakpointScale, type PageBreakpoint } from "@mixto/core";
import type { WidgetFormatEnvironment } from "@mixto/widgets";
import { useSearchParams } from "next/navigation";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer, type ViewerEditing } from "@/components/viewer/page-viewer";
import { workspaceHref } from "@/lib/nav";
import type { Arrangement } from "@/lib/page-editor/arrange";
import type { PageClient } from "@/lib/page-editor/client";
import { editingController } from "@/lib/page-editor/editing-controller";
import {
  createLiveViewer,
  keepUnchanged,
  type LiveProblem,
  type LiveView,
  type LiveViewer,
} from "@/lib/page-editor/live-view";
import type { DocumentObject } from "@/lib/page-editor/model";
import { httpDataSource, type WidgetDataSource } from "@/lib/viewer/data-source";
import { gridCss, PREVIEW_BREAKPOINTS } from "@/lib/viewer/grid-css";
import type { ViewPage } from "@/lib/viewer/model";
import { type Arrange, cellEditing } from "./cell-editing";

/** The name of the container the preview decides its layout with. */
const PREVIEW_CONTAINER = "preview";

/** What does something of its own on being clicked: there the click does not choose the widget. */
const ACTS =
  "a,button,input,select,textarea,label,summary,[role=button],[role=combobox],[role=tab]";

/** The saved version, as the server drew it, and with what values are written. */
export interface SavedPreview {
  /** `null`: the saved version cannot be drawn. */
  readonly view: ViewPage | null;
  readonly versionId: string;
  readonly environment: WidgetFormatEnvironment;
  readonly fallbackLocale: string;
  readonly nonce: string | undefined;
}

/** What is drawn: a saved version, or what is written. */
type Shown = { readonly view: ViewPage; readonly document: DocumentObject | null };

export interface PagePreviewState {
  readonly shown: Shown | null;
  /** Why the last thing written is not drawn. */
  readonly problem: LiveProblem | null;
}

/**
 * Follows what is written. `live`: there is something the saved version does not have, so what is
 * drawn is the document; without it, the saved version.
 */
export function usePagePreview({
  client,
  pageId,
  saved,
  document,
  live,
}: {
  client: PageClient;
  pageId: string;
  saved: SavedPreview;
  document: DocumentObject | null;
  live: boolean;
}): PagePreviewState {
  const search = useSearchParams().toString();
  const [written, setWritten] = useState<LiveView | null>(null);
  const [problem, setProblem] = useState<LiveProblem | null>(null);
  const viewer = useRef<LiveViewer | null>(null);
  useEffect(() => {
    const next = createLiveViewer({
      draw: ({ document, search }, signal) => client.draw(pageId, document, search, signal),
      onView: (drawn) => {
        setWritten(drawn);
        setProblem(null);
      },
      onProblem: setProblem,
    });
    viewer.current = next;
    return () => next.cancel();
  }, [client, pageId]);

  useEffect(() => {
    if (live && document !== null) {
      viewer.current?.ask({ document, search });
      return;
    }
    viewer.current?.cancel();
    if (live) return;
    // What is saved is what is written: the next change starts from there.
    setWritten(null);
    setProblem(null);
  }, [live, document, search]);

  const last = useRef<ViewPage | null>(null);
  return useMemo(() => {
    const drawn = live && written !== null ? written : { view: saved.view, document: null };
    if (drawn.view === null) return { shown: null, problem };
    const view = last.current === null ? drawn.view : keepUnchanged(last.current, drawn.view);
    last.current = view;
    return { shown: { view, document: drawn.document }, problem };
  }, [live, written, saved.view, problem]);
}

export function PagePreview({
  slug,
  pageId,
  client,
  saved,
  shown,
  area,
  selected,
  onSelect,
  onArrange,
}: {
  slug: string;
  pageId: string;
  client: PageClient;
  saved: SavedPreview;
  shown: Shown;
  /** Where the page is: to bring one of its widgets into view. */
  area: RefObject<HTMLDivElement | null>;
  selected: string | null;
  onSelect: (widget: string) => void;
  /** Moves or resizes a widget on the screen being looked at. */
  onArrange: (widget: string, breakpoint: PageBreakpoint, asked: Arrangement) => void;
}) {
  const { view, document } = shown;
  // The data are asked for with what is drawn, and not with what was written since. Before the
  // effects of the viewer, which are the ones that ask.
  const from = useRef({ document, versionId: view.versionId });
  useLayoutEffect(() => {
    from.current = { document, versionId: view.versionId };
  }, [document, view.versionId]);
  const source = useMemo<WidgetDataSource>(
    () => ({
      load: (request, onPart, signal) => {
        const { document: written, versionId } = from.current;
        const saved = written === null;
        const { versionId: _versionId, ...rest } = request;
        return httpDataSource(client.dataUrl(pageId, saved ? versionId : null), {
          body: () => (saved ? { ...rest, versionId } : { ...rest, document: written }),
        }).load(request, onPart, signal);
      },
    }),
    [client, pageId],
  );
  const controller = useMemo(() => editingController(source), [source]);
  // The layout on screen is the one that changes. The preview goes from the phone one to the
  // computer one at this width (`PREVIEW_BREAKPOINTS`).
  const arrange = useCallback<Arrange>(
    (widget, asked) => {
      const wide = (area.current?.clientWidth ?? 0) >= breakpointScale.sm;
      onArrange(widget, wide ? "desktop" : "phone", asked);
    },
    [area, onArrange],
  );
  const editing = useMemo<ViewerEditing>(
    () => ({
      controller,
      cell: (widget) => cellEditing(widget, widget.id === selected, onSelect, arrange),
    }),
    [controller, selected, onSelect, arrange],
  );

  // The whole cell is clicked, and its button is there for the keyboard (`cell-editing.tsx`).
  const choose = useCallback(
    (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const cell = event.target.closest<HTMLElement>("[data-mx-cell]");
      const acts = event.target.closest(ACTS);
      if (!cell || (acts && cell.contains(acts))) return;
      onSelect(cell.dataset.mxCell ?? "");
    },
    [onSelect],
  );
  useEffect(() => {
    const element = area.current;
    element?.addEventListener("click", choose);
    return () => element?.removeEventListener("click", choose);
  }, [area, choose]);

  return (
    <div ref={area} className="@container/preview">
      <GridStyle
        css={gridCss(view.widgets, PREVIEW_CONTAINER, PREVIEW_BREAKPOINTS)}
        nonce={saved.nonce}
      />
      <PageViewer
        page={view}
        editing={editing}
        fallbackLocale={saved.fallbackLocale}
        environment={saved.environment}
        stateUrl={null}
        pagesPath={workspaceHref(slug, "/p/")}
      />
    </div>
  );
}
