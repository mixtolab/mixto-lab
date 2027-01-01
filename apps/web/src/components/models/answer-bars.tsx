"use client";

/**
 * An answer drawn with a chart of the pages (ADR 0360): what is tried here is seen just as a page
 * will show it.
 */
import type { WidgetFormat } from "@mixto/widgets";
import { ChartSurfaceProvider } from "@mixto/widgets-kit/chart-tokens";
import { useMemo } from "react";
import { type ViewComponent, WidgetCell } from "@/components/viewer/widget-cell";
import { createComponentLoader } from "@/lib/component-loader";
import type { DataModelPreviewDto } from "@/lib/data-model-api";
import type { WidgetDataState } from "@/lib/viewer/data-state";
import type { ViewBox, ViewWidget } from "@/lib/viewer/model";
import { WIDGET_LOADERS } from "@/widgets-generated/client";

const loader = createComponentLoader<ViewComponent>(WIDGET_LOADERS);
const nothing = () => {};
const BOX: ViewBox = { x: 0, y: 0, w: 12, h: 4 };
const WIDGET: Omit<ViewWidget, "type" | "options"> = {
  id: "test",
  title: null,
  layout: { phone: BOX, tablet: BOX, desktop: BOX },
  parent: null,
  areas: null,
  hasData: true,
  status: "ready",
  // Without a card: it is already in its place.
  frame: "plain",
  uses: [],
  interactions: [],
};

/** The look of each chart an answer is drawn with. */
const LOOKS = {
  "bar-chart": { rest: "muted", showLegend: false },
  // Small, under the figure and the dates it is of: the line says how it goes, and pointing at it,
  // when and how much.
  "line-chart": {
    area: "filled",
    showCategories: false,
    figures: "none",
    headline: "none",
    showLegend: false,
    endValues: false,
  },
} as const;

interface AnswerProps {
  answer: DataModelPreviewDto;
  measure: string;
  /** What the measure is called: the answer comes without names, so that writing one asks nothing. */
  title: string;
  /** Its points are dates: they were asked from the last one back. */
  dated: boolean;
  /** How each date is said, if its first day is not what it stands for. */
  sayDate?: ((key: string) => string) | null;
  format: WidgetFormat;
}

function AnswerChart({
  type,
  answer,
  measure,
  title,
  dated,
  sayDate = null,
  format,
}: AnswerProps & { type: keyof typeof LOOKS }) {
  const data = useMemo<WidgetDataState>(() => {
    const { columns, restRow, rowsBeforeLimit } = answer;
    const axis = columns.filter((one) => one.name !== measure).map((one) => one.name);
    const ordered = dated ? [...answer.rows].reverse() : answer.rows;
    const rows =
      sayDate === null
        ? ordered
        : ordered.map((row) =>
            row.map((value, at) =>
              columns[at]?.name !== measure && typeof value === "string" ? sayDate(value) : value,
            ),
          );
    return {
      kind: "ready",
      stale: false,
      data: {
        main: {
          columns: columns.map(({ role, ...column }) =>
            column.name === measure
              ? { ...column, label: title, role: role ?? "measure" }
              : {
                  ...column,
                  ...(sayDate === null ? {} : { type: "text" as const }),
                  role: role ?? "dimension",
                },
          ),
          rows,
          slots: { axis, values: [measure] },
          restRow: dated ? null : restRow,
          rowsBeforeLimit,
          truncated: false,
        },
        extra: {},
      },
    };
  }, [answer, measure, title, dated, sayDate]);
  const widget = useMemo<ViewWidget>(() => ({ ...WIDGET, type, options: LOOKS[type] }), [type]);
  return (
    <WidgetCell
      widget={widget}
      data={data}
      loader={loader}
      format={format}
      onRetryData={nothing}
      variables={[]}
      onEmit={nothing}
      areas={{}}
      orphans={null}
    />
  );
}

export const AnswerBars = (props: AnswerProps) => (
  // The columns come in from the side: they do not widen a phone while they do.
  <div className="grid min-h-57 min-w-0 overflow-x-clip">
    <AnswerChart type="bar-chart" {...props} />
  </div>
);

/** How it goes over time, in the room it has inside a card. */
export const AnswerLine = (props: Omit<AnswerProps, "dated">) => (
  <div className="grid h-full min-w-0 overflow-x-clip">
    <ChartSurfaceProvider surface="card">
      <AnswerChart type="line-chart" dated {...props} />
    </ChartSurfaceProvider>
  </div>
);
