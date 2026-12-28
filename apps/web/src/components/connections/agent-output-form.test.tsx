/**
 * El selector de lo que reciben los agentes (ADR 0271), visto como HTML del servidor. Lo que pasa al
 * guardar lo cubren el recorrido y la prueba del servicio.
 */
import type { AgentOutputLevel } from "@mixto/core";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { AgentOutputForm } from "./agent-output-form";

const render = (
  initial: AgentOutputLevel | null,
  installation: AgentOutputLevel,
  locale: "es" | "en" = "es",
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en}>
      <AgentOutputForm
        slug="espacio"
        connectionId="c1"
        initial={{ level: initial, minRows: 7, extremes: "none" }}
        installation={installation}
      />
    </NextIntlClientProvider>,
  );

describe("lo que reciben los agentes de una conexión", () => {
  it("sin elegir, dice cuál es el nivel de la instalación y qué significa", () => {
    const html = render(null, "aggregates");
    expect(html).toContain('<option value="inherit" selected="">');
    expect(html).toContain(`(${es.connections.agentOutput.levels.aggregates})`);
    expect(html).toContain(es.connections.agentOutput.hints.aggregates);
  });

  it("con solo cifras resumidas ofrece el mínimo de filas y el menor y mayor, con lo guardado", () => {
    const html = render("aggregates", "rows");
    expect(html).toContain(es.connections.agentOutput.minRows);
    expect(html).toMatch(/<input[^>]*id="agent-min-rows"[^>]*value="7"/);
    expect(html).toContain('<option value="none" selected="">');
    expect(render("rows", "aggregates")).not.toContain("agent-min-rows");
  });

  it("ofrece los tres niveles, muestra el elegido y está en inglés", () => {
    const html = render("structure", "rows", "en");
    expect(html).toContain('<option value="structure" selected="">');
    expect(html).toContain(en.connections.agentOutput.hints.structure);
    for (const level of Object.values(en.connections.agentOutput.levels)) {
      expect(html).toContain(level);
    }
  });
});
