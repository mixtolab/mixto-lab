"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ViewComponent, WidgetCell } from "@/components/viewer/widget-cell";
import { createComponentLoader } from "@/lib/component-loader";
import { createDataController, type DataController } from "@/lib/viewer/data-controller";
import { httpDataSource } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";
import { imageSourceOf } from "@/lib/viewer/image-source";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { type Drawing, useFiguresFormat } from "./figures";

const loader = createComponentLoader<ViewComponent>(WIDGET_LOADERS);
const nothing = () => {};

/**
 * The widget that shows a page in the home, drawn like in its page and with its own states (ADR
 * 0306): whatever its type is, here it is not named.
 */
export function LeadDrawing({
  slug,
  page,
  versionId,
  drawing: { widget, variables },
}: {
  slug: string;
  page: { readonly id: string; readonly name: string };
  versionId: string;
  drawing: Drawing;
}) {
  const format = useFiguresFormat();
  const [data, setData] = useState<PageDataState>({});
  const controller = useRef<DataController | null>(null);
  const base = `/api/w/${encodeURIComponent(slug)}/pages/${encodeURIComponent(page.id)}`;
  useEffect(() => {
    const next = createDataController({
      source: httpDataSource(`${base}/data`),
      versionId,
      variables: {},
      onChange: setData,
    });
    controller.current = next;
    next.request([widget.id]);
    return () => next.stop();
  }, [base, versionId, widget.id]);
  const retry = useCallback((id: string) => controller.current?.request([id]), []);
  const images = useMemo(() => imageSourceOf(`${base}/images`, versionId, {}), [base, versionId]);
  // The panel already carries the name of the page: the same one twice says nothing.
  const shown = widget.title === page.name ? { ...widget, title: null } : widget;
  if (format === null) return null;
  return (
    <WidgetCell
      widget={shown}
      data={data[widget.id]}
      loader={loader}
      format={format}
      onRetryData={retry}
      variables={variables}
      onEmit={nothing}
      imageSource={images}
      areas={{}}
      orphans={null}
      inPanel
    />
  );
}
