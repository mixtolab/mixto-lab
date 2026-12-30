import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TestValue from "./component";

const result: WidgetResult = {
  columns: [
    { name: "monto", type: "decimal", role: "measure" },
    { name: "venta", type: "decimal", role: "measure", format: "currency", decimals: 2 },
    { name: "abierta", type: "datetime", role: "dimension" },
    { name: "tienda", type: "text", role: "dimension" },
  ],
  rows: [["1234567.5", "1500", "2026-03-05T23:30:00Z", null]],
  slots: {},
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};

/** The cells it draws, in a workspace in `es` looked at with the screen in `en`. */
function cells(timeZone: string): string[] {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "x-mixto-prueba-valor",
    options: {},
    data: { main: result, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "es", timeZone, currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  const markup = renderToStaticMarkup(createElement(TestValue, props));
  return [...markup.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((found) =>
    (found[1] ?? "").replace(/\s/g, " "),
  );
}

describe("el formato en el componente de un widget (ADR 0164 y 0166)", () => {
  it("escribe con el idioma, la zona y la moneda del espacio, y la forma de cada columna", () => {
    // The time is of another day in the workspace zone.
    expect(cells("Asia/Kolkata")).toEqual([
      "1.234.567,5",
      "1500,00 €",
      "6 mar 2026, 5:00",
      "(missing)",
    ]);
  });

  it("con una zona que el equipo no conoce sigue dibujando y no muestra la hora de otra", () => {
    expect(cells("Marte/Base")).toEqual([
      "1.234.567,5",
      "1500,00 €",
      "(no_time_zone)",
      "(missing)",
    ]);
  });
});
