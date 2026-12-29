/**
 * The twelve charts in Vega-Lite. There is no color here: all arrive through the configuration
 * (`config.ts`), or are those of the library when it is not passed.
 */
import type { TopLevelSpec } from "vega-lite";
import type { ChartId } from "../charts";
import type { ChartContext } from "../context";
import type { SeriesRow } from "../data";
import { label } from "../i18n";

export interface VegaLongOptions {
  /**
   * Layer of invisible points to have a tooltip on the long series. The main figure goes without it.
   */
  nearestTooltip?: boolean;
}

type Layer = Record<string, unknown>;

const frame = { width: "container", height: "container" } as const;

/** Legend on top, which on clicking highlights a series. */
function legendSelection(name: string) {
  return {
    name,
    select: { type: "point", fields: ["name"] },
    bind: "legend",
  };
}

function named(rows: SeriesRow[], names: readonly string[]) {
  return rows.map((row) => ({ ...row, name: label(names, row.series) }));
}

export function vegaSpec(
  id: ChartId,
  context: ChartContext,
  long: VegaLongOptions = {},
): TopLevelSpec {
  const { data, messages, compact } = context;
  const fields = messages.fields;
  const seriesColor = {
    field: "name",
    type: "nominal",
    sort: null,
    legend: { orient: "top", title: null },
  };
  const highlight = { condition: { param: "pick", value: 1 }, value: 0.15 };

  /** Lines or areas with a vertical rule that gathers all the series in a single tooltip. */
  const lines = (rows: SeriesRow[], mark: object, stack: boolean, zoom: boolean) => {
    const values = named(rows, messages.series);
    const names = [...new Set(values.map((row) => row.name))];
    const x = { field: "period", type: "quantitative", title: null, scale: { nice: false } };
    const layers: Layer[] = [
      {
        params: [legendSelection("pick"), ...(zoom ? [zoomParam(["x"])] : [])],
        mark: { clip: true, ...mark },
        encoding: {
          x,
          y: { field: "value", type: "quantitative", title: null, stack: stack ? "zero" : null },
          color: seriesColor,
          opacity: highlight,
          // The stacking follows the order of the series, not the alphabetical one.
          ...(stack ? { order: { field: "series", type: "quantitative" } } : {}),
        },
      },
      {
        transform: [{ pivot: "name", value: "value", groupby: ["period"] }],
        params: [
          {
            name: "hover",
            select: {
              type: "point",
              fields: ["period"],
              nearest: true,
              on: "pointerover",
              clear: "pointerout",
            },
          },
        ],
        mark: "rule",
        encoding: {
          x,
          opacity: { condition: { param: "hover", empty: false, value: 0.7 }, value: 0 },
          tooltip: [
            { field: "period", type: "quantitative", title: fields.period },
            ...names.map((name) => ({ field: name, type: "quantitative" })),
          ],
        },
      },
    ];
    return { ...frame, data: { values }, layer: layers };
  };

  const spec = (): Record<string, unknown> => {
    switch (id) {
      case "line":
        return lines(data.line, { type: "line" }, false, true);
      case "area":
        return lines(data.area, { type: "area" }, true, false);
      case "dark":
        return lines(data.dark, { type: "line", interpolate: "monotone" }, false, false);
      case "grouped":
        return {
          ...frame,
          data: { values: named(data.grouped, messages.series) },
          params: [legendSelection("pick")],
          mark: { type: "bar", tooltip: true },
          encoding: {
            x: { field: "period", type: "ordinal", title: null, axis: { labelAngle: 0 } },
            xOffset: { field: "name", sort: null },
            y: { field: "value", type: "quantitative", title: null },
            color: seriesColor,
            opacity: highlight,
          },
        };
      case "ranking":
        return {
          ...frame,
          data: {
            values: data.ranking.map((row) => ({
              name: label(messages.items, row.item),
              value: row.value,
            })),
          },
          encoding: {
            y: { field: "name", type: "nominal", sort: "-x", title: null },
            x: { field: "value", type: "quantitative", title: null },
          },
          layer: [
            {
              params: [{ name: "pick", select: { type: "point", fields: ["name"] } }],
              mark: { type: "bar", tooltip: true, cursor: "pointer" },
              encoding: { opacity: highlight },
            },
            {
              mark: { type: "text", align: "left", dx: 4 },
              encoding: { text: { field: "value", type: "quantitative" } },
            },
          ],
        };
      case "combo":
        return {
          ...frame,
          data: {
            values: data.combo.map((row) => ({
              ...row,
              volumeName: fields.volume,
              rateName: fields.rate,
            })),
          },
          encoding: {
            x: { field: "period", type: "ordinal", title: null, axis: { labelAngle: 0 } },
            tooltip: [
              { field: "period", type: "ordinal", title: fields.period },
              { field: "volume", type: "quantitative", title: fields.volume },
              { field: "rate", type: "quantitative", title: fields.rate },
            ],
          },
          layer: [
            {
              mark: { type: "bar" },
              encoding: {
                y: {
                  field: "volume",
                  type: "quantitative",
                  title: compact ? null : fields.volume,
                },
                color: { datum: fields.volume, legend: { orient: "top", title: null } },
              },
            },
            {
              mark: { type: "line", point: true },
              encoding: {
                y: {
                  field: "rate",
                  type: "quantitative",
                  title: compact ? null : fields.rate,
                  axis: { grid: false },
                },
                color: { datum: fields.rate },
              },
            },
          ],
          resolve: { scale: { y: "independent" } },
        };
      case "donut": {
        const total = data.donut.reduce((sum, row) => sum + row.value, 0);
        return {
          ...frame,
          data: {
            values: data.donut.map((row) => ({
              name: label(messages.items, row.item),
              order: row.item,
              value: row.value,
              share: row.value / total,
            })),
          },
          encoding: {
            theta: { field: "value", type: "quantitative", stack: true },
            order: { field: "order", type: "quantitative" },
          },
          layer: [
            {
              params: [{ name: "pick", select: { type: "point", fields: ["name"] } }],
              mark: {
                type: "arc",
                innerRadius: { expr: "min(width, height) * 0.27" },
                outerRadius: { expr: "min(width, height) * 0.4" },
                strokeWidth: 2,
                tooltip: true,
              },
              encoding: {
                color: {
                  field: "name",
                  type: "nominal",
                  sort: null,
                  legend: { orient: "bottom", title: null, columns: compact ? 3 : 5 },
                },
                opacity: highlight,
              },
            },
            ...(compact
              ? []
              : [
                  {
                    mark: { type: "text", radius: { expr: "min(width, height) * 0.47" } },
                    encoding: { text: { field: "share", type: "quantitative", format: ".1%" } },
                  },
                ]),
          ],
          view: { stroke: null },
        };
      }
      case "scatter":
        return {
          ...frame,
          data: {
            values: named(
              data.scatter.map((row) => ({ period: row.x, value: row.y, series: row.series })),
              messages.series,
            ),
          },
          params: [
            zoomParam(["x", "y"]),
            {
              name: "brush",
              select: {
                type: "interval",
                on: "[pointerdown[event.shiftKey], window:pointerup] > window:pointermove!",
                translate: false,
                zoom: false,
              },
            },
          ],
          mark: { type: "point", filled: true, size: 14, tooltip: true, clip: true },
          encoding: {
            x: { field: "period", type: "quantitative", title: fields.x, scale: { zero: false } },
            y: { field: "value", type: "quantitative", title: fields.y, scale: { zero: false } },
            color: seriesColor,
            opacity: { condition: { param: "brush", value: 0.6 }, value: 0.08 },
          },
        };
      case "heatmap":
        return {
          ...frame,
          data: {
            values: data.heatmap.map((cell) => ({
              ...cell,
              dayName: label(messages.days, cell.day),
            })),
          },
          mark: { type: "rect", tooltip: true },
          encoding: {
            x: {
              field: "hour",
              type: "ordinal",
              title: null,
              axis: { labelAngle: 0, labelOverlap: true },
            },
            y: { field: "dayName", type: "ordinal", sort: null, title: null },
            color: {
              field: "value",
              type: "quantitative",
              legend: { orient: "bottom", title: null },
            },
          },
        };
      case "funnel": {
        const widest = Math.max(...data.funnel.map((row) => row.value));
        // There is no funnel in the grammar: they are centered bars from x to x2, one per stage.
        return {
          ...frame,
          data: {
            values: data.funnel.map((row) => ({
              name: label(messages.stages, row.item),
              value: row.value,
              text: `${label(messages.stages, row.item)}: ${row.value}`,
            })),
          },
          transform: [
            { calculate: "-datum.value / 2", as: "from" },
            { calculate: "datum.value / 2", as: "to" },
          ],
          encoding: {
            y: { field: "name", type: "nominal", sort: null, axis: null },
            tooltip: [
              { field: "name", type: "nominal", title: fields.stage },
              { field: "value", type: "quantitative", title: fields.value },
            ],
          },
          layer: [
            {
              mark: { type: "bar", cornerRadius: 0 },
              encoding: {
                // The room for the labels is reserved by lengthening the scale to the right.
                x: {
                  field: "from",
                  type: "quantitative",
                  axis: null,
                  scale: { domain: [-widest / 2, widest * (compact ? 1.5 : 1.1)], nice: false },
                },
                x2: { field: "to" },
                color: { field: "name", type: "nominal", sort: null, legend: null },
              },
            },
            {
              mark: { type: "text", baseline: "middle", align: "left", dx: 6 },
              encoding: {
                x: { field: "to", type: "quantitative" },
                text: { field: "text", type: "nominal" },
              },
            },
          ],
        };
      }
      case "sparkline": {
        // An area is born at zero: for the line to use the height, it is born at the minimum.
        const values = data.sparkline.map((row) => row.value);
        const domain = [Math.min(...values), Math.max(...values)];
        return {
          ...frame,
          padding: 2,
          data: { values: data.sparkline },
          mark: { type: "area", line: true, fillOpacity: 0.18, tooltip: true },
          encoding: {
            x: { field: "period", type: "quantitative", axis: null, scale: { nice: false } },
            y: {
              field: "value",
              type: "quantitative",
              axis: null,
              stack: null,
              scale: { domain, zero: false, nice: false },
            },
            y2: { datum: domain[0] },
            tooltip: [
              { field: "period", type: "quantitative", title: fields.period },
              { field: "value", type: "quantitative", title: fields.value },
            ],
          },
        };
      }
      case "long": {
        const x = { field: "time", type: "temporal", title: null, scale: { type: "utc" } };
        const y = { field: "value", type: "quantitative", title: null, scale: { zero: false } };
        const line = {
          params: [zoomParam(["x"])],
          mark: { type: "line", strokeWidth: 1, clip: true },
          encoding: { x, y },
        };
        const nearest = {
          mark: { type: "point", opacity: 0, clip: true },
          params: [
            {
              name: "hover",
              select: { type: "point", fields: ["time"], nearest: true, on: "pointerover" },
            },
          ],
          encoding: {
            x,
            y,
            tooltip: [
              { field: "time", type: "temporal", title: fields.time },
              { field: "value", type: "quantitative", title: fields.value },
            ],
          },
        };
        return {
          ...frame,
          // One copy per view: Vega writes its identifiers on the rows it receives.
          data: { values: data.long.map((row) => ({ ...row })) },
          layer: long.nearestTooltip ? [line, nearest] : [line],
        };
      }
    }
  };

  return {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    description: messages.charts[id],
    autosize: { type: "fit", contains: "padding" },
    ...spec(),
  } as unknown as TopLevelSpec;
}

/** Zoom with the wheel and move by dragging, tied to the scales. */
function zoomParam(encodings: string[]) {
  return {
    name: "zoom",
    select: {
      type: "interval",
      encodings,
      // With Shift one selects; without it, one moves.
      on: "[pointerdown[!event.shiftKey], window:pointerup] > window:pointermove!",
      translate: "[pointerdown[!event.shiftKey], window:pointerup] > window:pointermove!",
    },
    bind: "scales",
  };
}
