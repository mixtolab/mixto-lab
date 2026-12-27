/**
 * El fondo de la celda y el de sus gráficos: un gráfico se dibuja en lienzo y no ve la clase de la
 * celda, así que la celda le declara su superficie (ADR 0194). Con el fondo de la página, el lienzo
 * se veía como un rectángulo de otro color dentro de la tarjeta.
 */
import { chartTheme, resolveTheme } from "@mixto/core";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ViewWidget } from "@/lib/viewer/model";
import es from "../../../messages/es.json";
import { CELL_CLASS, CELL_SURFACE, type ViewComponent, WidgetCell } from "./widget-cell";

const box = { x: 0, y: 0, w: 4, h: 4 };
const widget: ViewWidget = {
  id: "w1",
  type: "inventado",
  title: "Ventas",
  layout: { phone: box, tablet: box, desktop: box },
  parent: null,
  areas: null,
  hasData: false,
  // Sin dibujar, la celda muestra igual lo que lleva debajo: ahí va la sonda.
  status: "unavailable",
  options: null,
  uses: [],
  interactions: [],
};
const loader = { load: (): Promise<ViewComponent> => new Promise(() => undefined) };

/** Deja en `into` el fondo con que se dibujaría un gráfico ahí. */
function Probe({ into }: { into: string[] }) {
  into.push(useChartTheme().background);
  return null;
}

describe("el fondo de los gráficos de una celda", () => {
  it("es el de la celda, no el de la página", () => {
    const found: string[] = [];
    // De fábrica la hoja y las tarjetas van en blanco (ADR 0222): para ver de cuál toma el fondo se
    // usa un tema que las distingue.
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

  it("la clase de la celda pinta la superficie que declara", () => {
    const classes = CELL_CLASS.split(" ");
    expect(classes).toContain(`bg-${CELL_SURFACE}`);
    expect(classes).toContain(`text-${CELL_SURFACE}-foreground`);
  });
});

describe("un widget cuyos datos fallan", () => {
  const failed = (reason: "source_cannot_group" | "query_order_not_kept" | "internal") =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <WidgetCell
          widget={{ ...widget, hasData: true, status: "ready" }}
          data={{ kind: "error", reason, sourceClass: null }}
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
});
