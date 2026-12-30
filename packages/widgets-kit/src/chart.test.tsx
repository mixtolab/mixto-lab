import type { ChartPick, ChartValues } from "@mixto/charts";
import { chartTheme, factoryTheme } from "@mixto/core";
import type { WidgetFormat } from "@mixto/widgets";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type CanvasLatest,
  canvasSettings,
  chartLanguage,
  useChartValues,
  WIDGET_CHART,
  WidgetChart,
} from "./chart";
import { effectiveMode, useChartTheme } from "./chart-theme";
import { ChartSurfaceProvider, ChartThemeProvider } from "./chart-tokens";

const format: WidgetFormat = {
  environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 7 },
  reasonText: (reason) => `sin dato (${reason})`,
};
const option = { series: [{ type: "line" as const, data: [1, 2] }] };

/** Leaves in `into` what the hook delivers, to look at it outside the drawing. */
function ValuesProbe({
  environment,
  into,
}: {
  environment: WidgetFormat["environment"];
  into: ChartValues[];
}) {
  into.push(useChartValues(environment, format.reasonText));
  return null;
}

function ThemeProbe({ into }: { into: string[][] }) {
  into.push(useChartTheme().categorical);
  return null;
}

function BackgroundProbe({ into }: { into: string[] }) {
  into.push(useChartTheme().background);
  return null;
}

describe("el gráfico de un widget", () => {
  const html = renderToStaticMarkup(
    <ChartThemeProvider tokens={factoryTheme}>
      <WidgetChart option={option} label="Ventas por día" locale="en" format={format} />
    </ChartThemeProvider>,
  );

  it("lleva su nombre para quien no lo ve y ningún título a la vista", () => {
    expect(html).toContain(`<figure aria-label="Ventas por día"`);
    expect(html).not.toContain("figcaption");
    expect(html.replace(/<[^>]*>/g, "")).toBe("");
  });

  it("llena la celda sin pedirle alto: la caja del dibujo va con posición absoluta", () => {
    expect(html).toContain(`class="${WIDGET_CHART}"`);
    expect(WIDGET_CHART.split(" ")).toEqual(
      expect.arrayContaining(["relative", "flex-1", "min-w-0", "min-h-32"]),
    );
    expect(html).toContain(`<div data-chart="true" class="absolute inset-0"></div>`);
  });

  it("sin el tema del espacio dice qué falta, y no dibuja con colores propios", () => {
    expect(() =>
      renderToStaticMarkup(<WidgetChart option={option} label="x" locale="es" format={format} />),
    ).toThrow("useChartTheme needs a ChartThemeProvider");
  });
});

describe("con qué escribe un gráfico sus valores", () => {
  function read(environment: WidgetFormat["environment"]): ChartValues {
    const found: ChartValues[] = [];
    renderToStaticMarkup(<ValuesProbe environment={environment} into={found} />);
    const [values] = found;
    if (!values) throw new Error("el gancho no corrió");
    return values;
  }

  it("con el idioma, la zona y la moneda del espacio, y el día en que empieza su semana", () => {
    const values = read(format.environment);
    const money = values.format.of({ kind: "currency", decimals: 2, compact: false })(1234.5);
    // Between the figure and the currency goes a non-breaking space.
    expect(money.ok ? money.text.replace(/\s/g, " ") : "").toBe("1234,50 €");
    expect(values.format.timeZone).toBe("UTC");
    expect(values.weekStart).toBe(7);
  });

  it("lo que no se puede escribir dice la razón con el texto de la pantalla", () => {
    expect(read(format.environment).reasonText("missing")).toBe("sin dato (missing)");
  });
});

describe("el idioma en que la capa escribe lo suyo", () => {
  it("es el de la pantalla, sin su región; otro idioma cae en el primero", () => {
    expect(chartLanguage("en")).toBe("en");
    expect(chartLanguage("en-US")).toBe("en");
    expect(chartLanguage("es-CL")).toBe("es");
    expect(chartLanguage("pt-BR")).toBe("es");
  });
});

describe("el tema de un gráfico", () => {
  it("sale de los tokens que entrega el espacio", () => {
    const found: string[][] = [];
    renderToStaticMarkup(
      <ChartThemeProvider tokens={factoryTheme}>
        <ThemeProbe into={found} />
      </ChartThemeProvider>,
    );
    // On the server there is no document: the mode is light, and it only serves to hydrate.
    expect(found).toEqual([chartTheme(factoryTheme, "light").categorical]);
  });

  it("toma el fondo de la superficie que declara quien lo contiene; sin declarar, el de la página", () => {
    const found: string[] = [];
    renderToStaticMarkup(
      <ChartThemeProvider tokens={factoryTheme}>
        <BackgroundProbe into={found} />
        <ChartSurfaceProvider surface="card">
          <BackgroundProbe into={found} />
        </ChartSurfaceProvider>
      </ChartThemeProvider>,
    );
    expect(found).toEqual([
      chartTheme(factoryTheme, "light").background,
      chartTheme(factoryTheme, "light", "card").background,
    ]);
  });

  it("el modo es oscuro si la persona lo eligió o si sigue al sistema y el sistema lo está", () => {
    expect(effectiveMode("dark", false)).toBe("dark");
    expect(effectiveMode("system", true)).toBe("dark");
    expect(effectiveMode("system", false)).toBe("light");
    expect(effectiveMode("light", true)).toBe("light");
    expect(effectiveMode(null, true)).toBe("light");
  });
});

describe("el clic en un punto", () => {
  const values = { format: format.environment } as unknown as ChartValues;
  const fixed = { values, language: "es", motion: false } as const;
  const theme = chartTheme(factoryTheme, "light");

  it("llega a lo último que recibió el gráfico, sin armarlo de nuevo", () => {
    const first: ChartPick[] = [];
    const later: ChartPick[] = [];
    const latest: { current: CanvasLatest } = {
      current: { theme, option, onPick: (pick) => first.push(pick) },
    };
    const settings = canvasSettings(latest, fixed, true);
    expect(settings.option).toBe(option);
    settings.onPick?.({ row: 2, series: 0 });
    latest.current = { theme, option, onPick: (pick) => later.push(pick) };
    settings.onPick?.({ row: 5, series: null });
    latest.current = { theme, option, onPick: undefined };
    expect(() => settings.onPick?.({ row: 1, series: 0 })).not.toThrow();
    expect(first).toEqual([{ row: 2, series: 0 }]);
    expect(later).toEqual([{ row: 5, series: null }]);
  });

  it("sin quien lo escuche, la capa no escucha clics", () => {
    const latest: { current: CanvasLatest } = { current: { theme, option, onPick: undefined } };
    expect(canvasSettings(latest, fixed, false)).not.toHaveProperty("onPick");
  });

  it("un widget se lo pasa a su gráfico sin cambiar lo que dibuja", () => {
    const picked = renderToStaticMarkup(
      <ChartThemeProvider tokens={factoryTheme}>
        <WidgetChart
          option={option}
          label="Ventas por día"
          locale="en"
          format={format}
          onPick={() => {}}
        />
      </ChartThemeProvider>,
    );
    expect(picked).toBe(
      renderToStaticMarkup(
        <ChartThemeProvider tokens={factoryTheme}>
          <WidgetChart option={option} label="Ventas por día" locale="en" format={format} />
        </ChartThemeProvider>,
      ),
    );
  });
});
