/**
 * The line of a calculated column and its rows, seen as server HTML. What is done with them (touch, write, add,
 * take out) is in the browser walk (`calculated-column.spec.ts`).
 */
import { type DatasetColumn, plainColumn } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RunResponseDto } from "@/lib/dataset-api";
import en from "../../../../messages/en.json";
import es from "../../../../messages/es.json";
import { type GridMaking, ResultsGrid } from "../results-grid";
import { MakingStrip, useMakingName } from "./making-strip";
import { useMaking } from "./use-making";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/" }));

const calculated = (name: string, text: string): DatasetColumn => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return { ...plainColumn(name, "decimal"), formula: parsed.formula };
};
const QUERIED = [
  plainColumn("huerto", "text"),
  { ...plainColumn("lluvia", "decimal"), label: "Lluvia" },
  plainColumn("riego", "decimal"),
];
const READ = {
  columns: QUERIED.map(({ name, type }) => ({ name, type })),
  rows: [
    ["Norte", "12.5", "4"],
    ["Sur", "3", "8"],
  ],
  truncated: false,
} as unknown as RunResponseDto;
const ENVIRONMENT = { locale: "es-CL", timeZone: "Etc/UTC", currency: "CLP" };

function Desk({ columns, opens }: { columns: readonly DatasetColumn[]; opens: string | null }) {
  const desk = useMaking({
    read: READ,
    drafted: columns,
    environment: ENVIRONMENT,
    opens,
    onChange: () => {},
  });
  const nameOf = useMakingName();
  if (desk.table === null) return null;
  const named = desk.making === null ? null : nameOf(desk.making, desk.shown, "es-CL");
  const making: GridMaking | null =
    named === null
      ? null
      : {
          name: desk.name,
          label: named.name,
          stale: false,
          fresh: false,
          uses: desk.uses,
          serves: desk.serves,
          onTouch: null,
          only: null,
        };
  return (
    <>
      {named === null ? null : (
        <MakingStrip
          desk={desk}
          environment={ENVIRONMENT}
          name={named.name}
          proposed={named.proposed}
          slug="huerta"
          datasetId="d1"
          model={null}
          access={null}
          onAccess={() => {}}
          onAdd={() => {}}
          onRemove={() => {}}
        />
      )}
      <ResultsGrid
        table={desk.table}
        shown={desk.all}
        environment={ENVIRONMENT}
        onSelect={() => {}}
        making={making}
        onAdd={() => {}}
      />
    </>
  );
}
const render = (
  columns: readonly DatasetColumn[],
  opens: string | null = null,
  locale: "es" | "en" = "es",
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <Desk columns={columns} opens={opens} />
    </NextIntlClientProvider>,
  );
/** The texts between the tags of what was drawn. */
const textsIn = (html: string) =>
  Array.from(`>${html}<`.matchAll(/>([^<>]+)</g), ([, text = ""]) => text);
/** The text of each cell, row by row. */
const cellsIn = (html: string) =>
  [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(([, inside = ""]) => textsIn(inside).join(""));
const textOf = (html: string) => textsIn(html).join(" ").replace(/\s+/g, " ");

describe("una columna calculada en su tabla", () => {
  const agua = calculated("agua", "[lluvia] - [riego]");

  it("ofrece agregar una después de la última, en los dos idiomas", () => {
    expect(render(QUERIED)).toContain("Agregar una columna");
    expect(render(QUERIED, null, "en")).toContain(en.datasets.grid.add);
  });

  it("se ve con sus valores junto a los que trajo la consulta", () => {
    const cells = cellsIn(render([...QUERIED, agua]));
    expect(cells).toEqual(expect.arrayContaining(["8,5", "-5"]));
  });

  it("abierta, se lee como una frase, marca las que usa y no ofrece agregar otra", () => {
    const html = render([...QUERIED, agua], "agua");
    expect(html).toContain('aria-label="De la que partes: Lluvia"');
    expect(html).toContain('aria-label="La otra: riego"');
    expect(html).toContain("= [Lluvia] - [riego]");
    expect(html.split("data-used=").length - 1).toBe(2);
    expect(html).not.toContain("Agregar una columna");
  });

  // Whoever arrives by its address gets it drawn by the server, and the content policy blocks a style that comes so.
  it.each([
    ["lo que se pone si está vacía", "IFEMPTY([lluvia], 12.5)", "12,5"],
    ["los tramos", 'CASE([lluvia] < 5, "Poca", [lluvia] >= 5, "Mucha")', "Poca"],
    ["lo que va entre dos textos", '[huerto] & " · " & [huerto]', " · "],
  ])("con un campo para %s, lo que manda el servidor no trae estilos", (_, formula, written) => {
    const html = render([...QUERIED, calculated("otra", formula)], "otra");
    const strip = html.slice(0, html.indexOf("</section>"));
    expect(strip).toMatch(new RegExp(`<input[^>]*size="[0-9]+"[^>]*value="${written}"`));
    expect(strip).not.toContain("style=");
  });

  it("si otra sale de ella, quitarla pregunta antes", () => {
    const html = render([...QUERIED, agua, calculated("doble", "[agua] * 2")], "agua");
    expect(html).toMatch(/aria-haspopup="[a-z]+"[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Quitar/);
  });

  it("si ya no está una de las que usa, dice cuál falta y no inventa valores", () => {
    const text = textOf(render([...QUERIED, calculated("sed", "[lluvia] - [nieve]")], "sed"));
    expect(text).toContain("No hay una columna «nieve»");
    expect(text).toContain("No se puede calcular");
  });
});
