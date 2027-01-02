/**
 * The background of the cell and that of its charts: a chart is drawn on a canvas and does not see
 * the cell's class, so the cell declares its surface to it (ADR 0194). With the page background,
 * the canvas looked like a rectangle of another color inside the card.
 */
import { type ChartSurface, chartTheme, resolveTheme } from "@mixto/core";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { ChartSurfaceProvider, ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ViewWidget } from "@/lib/viewer/model";
import type { DataErrorCause, DataShapeCause, SplitPeriod } from "@/lib/viewer/protocol";
import es from "../../../messages/es.json";
import {
  BARE_CELL_CLASS,
  BARE_CELL_SURFACE,
  CELL_CLASS,
  CELL_SURFACE,
  type CellEditing,
  PLAIN_CELL_CLASS,
  type ViewComponent,
  WidgetCell,
  WidgetFormulas,
} from "./widget-cell";

const box = { x: 0, y: 0, w: 4, h: 4 };
const widget: ViewWidget = {
  id: "w1",
  type: "inventado",
  title: "Ventas",
  layout: { phone: box, tablet: box, desktop: box },
  parent: null,
  areas: null,
  hasData: false,
  // Without drawing, the cell shows the same as what it carries below: the probe goes there.
  status: "unavailable",
  frame: "card",
  options: null,
  uses: [],
  interactions: [],
};
const loader = { load: (): Promise<ViewComponent> => new Promise(() => undefined) };

/** Leaves in `into` the background a chart would be drawn with there. */
function Probe({ into }: { into: string[] }) {
  into.push(useChartTheme().background);
  return null;
}

describe("el fondo de los gráficos de una celda", () => {
  it("es el de la celda, no el de la página", () => {
    const found: string[] = [];
    // From the factory the sheet and the cards go in white (ADR 0222): to see which one the
    // background is taken from, a theme that tells them apart is used.
    const tokens = resolveTheme({ light: { surface: "#f0f0f0" } });
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <ChartThemeProvider tokens={tokens}>
          <WidgetCell
            widget={widget}
            data={undefined}
            loader={loader}
            format={{
              environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
              reasonText: (reason) => reason,
            }}
            onRetryData={() => undefined}
            variables={[]}
            onEmit={() => undefined}
            areas={{}}
            orphans={<Probe into={found} />}
          />
        </ChartThemeProvider>
      </NextIntlClientProvider>,
    );
    expect(found).toEqual([chartTheme(tokens, "light", CELL_SURFACE).background]);
    expect(found[0]).not.toBe(chartTheme(tokens, "light").background);
    expect(html).toContain(`class="${CELL_CLASS}"`);
  });

  it("una celda sin tarjeta (un control) va sobre la hoja, sin borde, y su título no se ve", () => {
    const found: string[] = [];
    const tokens = resolveTheme({ light: { surface: "#f0f0f0" } });
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <ChartThemeProvider tokens={tokens}>
          <WidgetCell
            widget={{ ...widget, frame: "bare" }}
            data={undefined}
            loader={loader}
            format={{
              environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
              reasonText: (reason) => reason,
            }}
            onRetryData={() => undefined}
            variables={[]}
            onEmit={() => undefined}
            areas={{}}
            orphans={<Probe into={found} />}
          />
        </ChartThemeProvider>
      </NextIntlClientProvider>,
    );
    expect(found).toEqual([chartTheme(tokens, "light", BARE_CELL_SURFACE).background]);
    expect(html).toContain(`class="${BARE_CELL_CLASS}"`);
    expect(html).toContain('<h2 id="');
    expect(html).toContain('class="sr-only">Ventas</h2>');
    for (const framed of ["border", "p-card", "bg-card"]) {
      expect(BARE_CELL_CLASS.split(" ")).not.toContain(framed);
    }
  });

  it("una celda que no pinta nada va sobre lo que tiene detrás: la hoja o, en un panel, su color", () => {
    const tokens = resolveTheme({ light: { surface: "#f0f0f0" } });
    const over = (surface: ChartSurface | null) => {
      const found: string[] = [];
      const cell = (
        <WidgetCell
          widget={{ ...widget, frame: "plain" }}
          data={undefined}
          loader={loader}
          format={{
            environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
            reasonText: (reason) => reason,
          }}
          onRetryData={() => undefined}
          variables={[]}
          onEmit={() => undefined}
          areas={{}}
          orphans={<Probe into={found} />}
        />
      );
      renderToStaticMarkup(
        <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
          <ChartThemeProvider tokens={tokens}>
            {surface === null ? (
              cell
            ) : (
              <ChartSurfaceProvider surface={surface}>{cell}</ChartSurfaceProvider>
            )}
          </ChartThemeProvider>
        </NextIntlClientProvider>,
      );
      return found;
    };
    expect(over(null)).toEqual([chartTheme(tokens, "light", "page").background]);
    expect(over("card")).toEqual([chartTheme(tokens, "light", "card").background]);
  });

  it("la clase de la celda pinta la superficie que declara", () => {
    const classes = CELL_CLASS.split(" ");
    expect(classes).toContain(`bg-${CELL_SURFACE}`);
    expect(classes).toContain(`text-${CELL_SURFACE}-foreground`);
  });
});

describe("un widget cuyos datos fallan", () => {
  const failed = (
    reason: DataShapeCause | DataErrorCause | "internal",
    frame: ViewWidget["frame"] = "card",
    field?: string,
    editing?: CellEditing,
    period?: SplitPeriod,
  ) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <WidgetCell
          widget={{ ...widget, hasData: true, status: "ready", frame }}
          data={{
            kind: "error",
            reason,
            sourceClass: null,
            ...(field === undefined ? {} : { field }),
            ...(period === undefined ? {} : { period }),
          }}
          editing={editing}
          loader={loader}
          format={{
            environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
            reasonText: (text) => text,
          }}
          onRetryData={() => undefined}
          variables={[]}
          onEmit={() => undefined}
          areas={{}}
          orphans={null}
        />
      </NextIntlClientProvider>,
    );

  it("en un control sin tarjeta, el error pide su alto y va en tarjeta, con el nombre del control", () => {
    const html = failed("internal", "bare");
    // Without a height given by the grid, a state that fills the cell was cut and its button,
    // covered.
    expect(html).not.toContain("absolute inset-0");
    expect(html).toContain(
      `<div class="${CELL_CLASS}"><p aria-hidden="true" class="m-0 text-body font-strong">Ventas</p>`,
    );
    expect(html).toContain(es.viewer.dataErrors.internal);
    expect(html).toContain(es.viewer.retry);
    // With a card, the state still takes the cell the grid gives.
    expect(failed("internal")).toContain("absolute inset-0");
  });

  const waiting = (frame: ViewWidget["frame"]) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <WidgetCell
          widget={{ ...widget, hasData: true, status: "ready", frame }}
          data={undefined}
          loader={loader}
          format={{
            environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
            reasonText: (text) => text,
          }}
          onRetryData={() => undefined}
          variables={[]}
          onEmit={() => undefined}
          areas={{}}
          orphans={null}
        />
      </NextIntlClientProvider>,
    );

  it("a sentence over the page holds its line while its data load, and nothing below moves", () => {
    const html = waiting("text");
    expect(html).toContain("h-[2lh]");
    expect(html).toContain("sm:h-[1lh]");
    expect(html).toContain(`<span class="sr-only">${es.dataStates.loading.title}</span>`);
    // The state of a card takes the place its cell gives it, and this cell gives none.
    expect(html).not.toContain("absolute inset-0");
  });

  it("en un control sin tarjeta, mientras cargan los datos ocupa el alto de su ficha y no va en tarjeta", () => {
    const html = waiting("bare");
    // If on loading it asked for its own height, the page would go down only to go up again with
    // the data.
    expect(html).toContain('<div role="status" aria-busy="true" class="flex h-control min-w-24">');
    // A narrow filter has no room for a sentence: a chip-sized shape, and the words for readers.
    expect(html).toContain(`<span class="sr-only">${es.dataStates.loading.title}</span>`);
    expect(html).toContain("h-control w-full max-w-48");
    expect(html).not.toContain(`<div class="${CELL_CLASS}">`);
  });

  it("ofrece reintentar cuando volver a pedir puede servir", () => {
    const html = failed("internal");
    expect(html).toContain(es.viewer.dataErrors.internal);
    expect(html).toContain(es.viewer.retry);
  });

  it("no lo ofrece cuando la tabla no cabe y la fuente no la resume", () => {
    const html = failed("source_cannot_group");
    expect(html).toContain("todavía no sabe resumirlas");
    expect(html).not.toContain(es.viewer.retry);
  });

  it("si la base no conserva el orden pedido, dice qué cambiar y no ofrece reintentar", () => {
    const html = failed("query_order_not_kept");
    expect(html).toContain("Quita el ORDER BY");
    expect(html).not.toContain(es.viewer.retry);
  });

  it("con una fórmula que la base no calcula o que ya no calza, dice cuál es el problema", () => {
    for (const reason of ["formula_not_in_source", "invalid_formula"] as const) {
      const html = failed(reason);
      expect(html).toContain("fórmula");
      expect(html).not.toContain(es.viewer.retry);
    }
  });

  it("what the editor puts in its place is seen alone, under the title", () => {
    const html = failed("internal", "card", undefined, {
      className: "",
      control: null,
      instead: <p>It is drawn when chosen</p>,
    });
    expect(html).toContain("Ventas</h2>");
    expect(html).toContain("It is drawn when chosen");
    expect(html).not.toContain(es.viewer.dataErrors.internal);
    expect(html).not.toContain(es.viewer.retry);
  });

  it("a widget whose field left says so and does not ask to try again", () => {
    const html = failed("missing_field");
    expect(html).toContain(es.viewer.dataErrors.missing_field);
    expect(html).not.toContain(es.viewer.retry);
    // Whoever edits the page also reads which one it is.
    const named = failed("missing_field", "card", "Warmth");
    expect(named).toContain(es.viewer.missingField.replace("{name}", "Warmth"));
    expect(named).not.toContain(es.viewer.retry);
  });

  it("says why a model does not answer, and does not ask to try again: it would say the same", () => {
    const half = failed("period_split", "card", undefined, undefined, "month");
    expect(half).toContain("Estos datos vienen por mes y el período elegido deja uno a medias");
    expect(half).toContain("Elige meses completos.");
    expect(half).not.toContain(es.viewer.retry);
    for (const cause of ["period_split", "detail_not_available", "model_cannot_answer"] as const) {
      const html = failed(cause);
      expect(html).toContain(es.viewer.dataErrors[cause]);
      expect(html).not.toContain(es.viewer.retry);
    }
  });

  it("si los datos cambiaron mientras se leían, ofrece reintentar", () => {
    const html = failed("source_changed");
    expect(html).toContain(es.viewer.dataErrors.source_changed);
    expect(html).toContain(es.viewer.retry);
  });
});

describe("lo que se dice de las fórmulas de un widget", () => {
  const inSpanish = (node: ReactNode) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        {node}
      </NextIntlClientProvider>,
    );

  it("se leen al abrirlas, cada una con su campo y su texto", () => {
    const html = inSpanish(
      <WidgetFormulas formulas={[{ field: "margen", text: 'IF([a] < 1, "x", "y")' }]} />,
    );
    expect(html).toContain(`<summary class="cursor-pointer">${es.viewer.formulas}</summary>`);
    expect(html).toContain("margen");
    expect(html).toContain("IF([a] &lt; 1, &quot;x&quot;, &quot;y&quot;)");
  });

  it("nombra por su etiqueta la variable sin elegir que deja cuentas vacías", () => {
    const empty = { columns: [], rows: [], slots: {}, restRow: null, rowsBeforeLimit: 0 };
    const html = inSpanish(
      <WidgetCell
        widget={{ ...widget, hasData: true, status: "ready" }}
        data={{
          kind: "ready",
          data: { main: { ...empty, truncated: false }, extra: {} },
          stale: false,
          emptyVariables: ["meta"],
        }}
        loader={loader}
        format={{
          environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
          reasonText: (text) => text,
        }}
        onRetryData={() => undefined}
        variables={[
          {
            name: "meta",
            label: "Meta del mes",
            type: "number",
            value: null,
            default: null,
            remember: false,
            itemType: null,
            choices: [],
          },
        ]}
        onEmit={() => undefined}
        areas={{}}
        orphans={null}
      />,
    );
    expect(html).toContain("Falta elegir: Meta del mes.");
  });
});

describe("what is said of the figures of a widget", () => {
  const withNotices = (said: {
    notices: readonly string[];
    photos?: readonly string[];
    emptyFigures?: readonly string[];
  }) => {
    const columns = [
      { name: "rate", type: "decimal", role: "measure", label: "Conversión" },
      { name: "goal", type: "decimal", role: "measure", label: "Contra la meta" },
    ] as const;
    const empty = { columns, rows: [], slots: {}, restRow: null, rowsBeforeLimit: 0 };
    return renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <WidgetCell
          widget={{ ...widget, hasData: true, status: "ready" }}
          data={{
            kind: "ready",
            data: { main: { ...empty, truncated: false }, extra: {} },
            stale: false,
            ...said,
          }}
          loader={loader}
          format={{
            environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
            reasonText: (text) => text,
          }}
          onRetryData={() => undefined}
          variables={[]}
          onEmit={() => undefined}
          areas={{}}
          orphans={null}
        />
      </NextIntlClientProvider>,
    );
  };

  it("says of which day the photo is, as the workspace writes it (ADR 0464)", () => {
    expect(withNotices({ notices: ["photo_date"], photos: ["2026-12-25"] })).toContain(
      "Foto del 25 dic 2026",
    );
    expect(withNotices({ notices: ["photo_date"] })).toContain("Cada fecha muestra su última foto");
  });

  it("says which figures were left empty, as the widget calls them", () => {
    const empty = (emptyFigures?: string[]) =>
      withNotices({ notices: ["empty_operands"], ...(emptyFigures ? { emptyFigures } : {}) });
    expect(empty(["rate", "goal"])).toContain(
      "Va vacío donde faltaba un dato: Conversión, Contra la meta.",
    );
    // One it does not draw has no name to say.
    expect(empty(["rate", "own_7"])).toContain("dato: Conversión.");
    expect(empty(["own_7"])).toContain("Algunas cuentas quedaron vacías");
    expect(empty()).toContain("Algunas cuentas quedaron vacías");
  });

  it("goes together, and not in a line for each one", () => {
    const html = withNotices({ notices: ["photo_date", "empty_operands"], photos: ["2026-12-25"] });
    expect(html).toMatch(/<div[^>]*flex-wrap[^>]*><p[^>]*>Foto[^<]*<\/p><p[^>]*>Algunas/);
  });
});

describe("the cell of a container", () => {
  const cell = (frame: ViewWidget["frame"]) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <WidgetCell
          widget={{ ...widget, status: "ready", areas: ["body"], frame }}
          data={undefined}
          loader={loader}
          format={{
            environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
            reasonText: (reason) => reason,
          }}
          onRetryData={() => undefined}
          variables={[]}
          onEmit={() => undefined}
          areas={{}}
          orphans={null}
        />
      </NextIntlClientProvider>,
    );

  it("has no card around its cards, and keeps its title in sight", () => {
    const html = cell("plain");
    expect(html).toContain(`class="${PLAIN_CELL_CLASS}"`);
    expect(PLAIN_CELL_CLASS).not.toMatch(/\bborder\b|bg-card|p-card/);
    expect(html).toMatch(/<h2[^>]*class="[^"]*text-body-large font-strong[^"]*">Ventas<\/h2>/);
  });
});
