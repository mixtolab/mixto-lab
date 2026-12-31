"use client";

/**
 * The widget chosen in the gallery, drawn with its data before it is added (ADR 0373). It asks the
 * same routes as the preview of what is written (ADR 0329): nothing is saved.
 */
import type { PageBreakpoint } from "@mixto/core";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer, type ViewerEditing } from "@/components/viewer/page-viewer";
import { workspaceHref } from "@/lib/nav";
import type { PageClient } from "@/lib/page-editor/client";
import { editingController } from "@/lib/page-editor/editing-controller";
import {
  createLiveViewer,
  type LiveProblem,
  type LiveView,
  type LiveViewer,
} from "@/lib/page-editor/live-view";
import type { DocumentObject } from "@/lib/page-editor/model";
import { httpDataSource, type WidgetDataSource } from "@/lib/viewer/data-source";
import { gridCss } from "@/lib/viewer/grid-css";
import type { SavedPreview } from "./page-preview";

/** How long to wait without a change before drawing: a title is typed letter by letter. */
const DRAW_DELAY_MS = 400;

/** The column of the gallery is narrow: whatever the window, the phone layout fits it. */
const NEVER: Readonly<Record<Exclude<PageBreakpoint, "phone">, number>> = {
  tablet: 100_000,
  desktop: 100_000,
};

export function GalleryPreview({
  slug,
  pageId,
  client,
  saved,
  document,
  label,
}: {
  slug: string;
  pageId: string;
  client: PageClient;
  saved: SavedPreview;
  /** The page with only the widget that is going to be added. */
  document: DocumentObject;
  /** Drawn among others: what names this one, for whoever does not see which is which. */
  label?: string | undefined;
}) {
  const t = useTranslations("pages.gallery");
  const heading = useId();
  const search = useSearchParams().toString();
  // The document is built again on each render: what counts is what it says.
  const written = JSON.stringify(document);
  const [drawn, setDrawn] = useState<LiveView | null>(null);
  const [problem, setProblem] = useState<LiveProblem | null>(null);
  const viewer = useRef<LiveViewer | null>(null);
  useEffect(() => {
    const next = createLiveViewer({
      draw: ({ document, search }, signal) => client.draw(pageId, document, search, signal),
      onView: (view) => {
        setDrawn(view);
        setProblem(null);
      },
      onProblem: setProblem,
    });
    viewer.current = next;
    return () => next.cancel();
  }, [client, pageId]);
  useEffect(() => {
    const timer = setTimeout(
      () => viewer.current?.ask({ document: JSON.parse(written) as DocumentObject, search }),
      DRAW_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [written, search]);

  // The data are asked for with the document of what is drawn, not with what was chosen since.
  const from = useRef<DocumentObject | null>(null);
  useLayoutEffect(() => {
    from.current = drawn?.document ?? null;
  }, [drawn]);
  const editing = useMemo<ViewerEditing>(() => {
    const source: WidgetDataSource = {
      load: (request, onPart, signal) => {
        const { versionId: _versionId, ...rest } = request;
        return httpDataSource(client.dataUrl(pageId, null), {
          body: () => ({ ...rest, document: from.current }),
        }).load(request, onPart, signal);
      },
    };
    return {
      controller: editingController(source),
      cell: () => ({ className: "", control: null }),
    };
  }, [client, pageId]);

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <h4 id={heading} className={label === undefined ? "font-strong" : "sr-only"}>
        {label === undefined ? t("preview") : t("previewOf", { name: label })}
      </h4>
      {problem !== null ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t(problem === "invalid" ? "previewInvalid" : "previewFailed")}
        </p>
      ) : drawn === null ? null : (
        <div>
          <GridStyle css={gridCss(drawn.view.widgets, undefined, NEVER)} nonce={saved.nonce} />
          <PageViewer
            bare
            page={drawn.view}
            editing={editing}
            fallbackLocale={saved.fallbackLocale}
            environment={saved.environment}
            stateUrl={null}
            pagesPath={workspaceHref(slug, "/p/")}
          />
        </div>
      )}
    </section>
  );
}
