/**
 * El formulario de límites de una conexión, visto como HTML del servidor: el umbral de aviso de
 * lectura (tarea 30, ADR 0090) con su valor guardado y sin él, en los dos idiomas. Lo que pasa al
 * guardar lo cubre el recorrido `e2e/umbral-de-lectura.spec.ts` y la prueba del servicio.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { QueryLimitsForm, type QueryLimitValues } from "./query-limits-form";

const NONE: QueryLimitValues = {
  maxRows: null,
  timeoutSeconds: null,
  maxResultMb: null,
  maxReadGb: null,
  maxConcurrent: null,
  confirmReadMb: null,
};

const render = (initial: QueryLimitValues, locale: "es" | "en" = "es") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en}>
      <QueryLimitsForm slug="espacio" connectionId="c1" initial={initial} />
    </NextIntlClientProvider>,
  );

describe("el umbral de aviso de lectura", () => {
  it("es un campo aparte, con su aviso de que no es un límite, y vacío dice que no avisa", () => {
    const html = render(NONE);
    expect(html).toContain('id="limit-confirmReadMb"');
    expect(html).toContain("Megabytes leídos desde los que se pide confirmar");
    expect(html).toContain("No es un límite: con la confirmación, corre");
    expect(html).toContain('placeholder="Sin aviso"');
    // Los límites de verdad siguen diciendo que vacío es el de la instalación.
    expect(html).toContain('placeholder="El de la instalación"');
  });

  it("muestra el valor guardado y está en inglés", () => {
    expect(render({ ...NONE, confirmReadMb: 250 })).toContain('value="250"');
    const html = render(NONE, "en");
    expect(html).toContain("Megabytes read above which to ask for confirmation");
    expect(html).toContain('placeholder="No warning"');
  });
});
