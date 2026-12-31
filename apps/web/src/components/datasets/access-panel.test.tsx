/**
 * The screen of column classes, seen as server HTML in both languages. What is done with it (mark,
 * confirm, save, unmark) is covered by the e2e walkthrough (`columnas-sensibles.spec.ts`), and its
 * counts, `data-access-form.test.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DatasetAccessDto } from "@/lib/data-access-api";
import { createDataAccessClient } from "@/lib/data-access-client";
import { type AccessDraft, EMPTY_ACCESS_DRAFT, type KnownColumn } from "@/lib/data-access-form";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { AccessForm, AccessPanel } from "./access-panel";

function render(node: ReactNode, locale: "es" | "en" = "es") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

/** It is never called: server HTML runs no effects or clicks. */
const client = createDataAccessClient("huerto", (() => {
  throw new Error("no se esperaba una petición");
}) as typeof fetch);

const col = (name: string, label: string | null = null): KnownColumn => ({
  name,
  type: "text",
  label,
});

function sheetOf(
  change: Partial<DatasetAccessDto> & { governed?: boolean } = {},
): DatasetAccessDto {
  const { governed, ...rest } = change;
  return {
    revision: "huella",
    columns: [],
    rowPolicies: 0,
    published: {
      number: 3,
      columns: [
        col("id"),
        { name: "monto", type: "decimal", label: "Monto vendido" },
        col("documento"),
      ],
    },
    connection: {
      id: "c1",
      name: "Tienda",
      governed: governed ?? false,
      open: { total: 0, datasets: [], next: null },
    },
    viewer: { seesSensitive: true },
    ...rest,
  };
}

/** The record already read, with whatever whoever shows the panel has chosen without saving. */
const form = (
  sheet: DatasetAccessDto,
  draftColumns: readonly KnownColumn[] = [],
  pending: Partial<Pick<AccessDraft, "added" | "choices" | "saving">> = {},
) => (
  <AccessForm
    slug="huerto"
    client={client}
    datasetId="d1"
    sheet={sheet}
    draftColumns={draftColumns}
    added={pending.added ?? []}
    choices={pending.choices ?? new Map()}
    saving={pending.saving ?? false}
    onDraft={() => {}}
    onReload={() => {}}
  />
);

describe("pantalla de las clases de columna", () => {
  it("mientras lee la ficha lo dice, con el título y para qué sirve", () => {
    const html = render(
      <AccessPanel
        slug="huerto"
        client={client}
        datasetId="d1"
        publishedId="v1"
        draftColumns={[]}
        draft={EMPTY_ACCESS_DRAFT}
        onDraft={() => {}}
      />,
    );
    expect(html).toContain("Quién recibe cada columna");
    expect(html).toContain("Cargando el acceso…");
    const english = render(
      <AccessPanel
        slug="huerto"
        client={client}
        datasetId="d1"
        publishedId="v1"
        draftColumns={[]}
        draft={EMPTY_ACCESS_DRAFT}
        onDraft={() => {}}
      />,
      "en",
    );
    expect(english).toContain("Who receives each column");
    expect(english).toContain("Loading access…");
  });

  it("al volver a la pestaña espera la ficha de ahora, aunque ya tenga una leída y algo elegido", () => {
    const html = render(
      <AccessPanel
        slug="huerto"
        client={client}
        datasetId="d1"
        publishedId="v1"
        draftColumns={[]}
        draft={{
          sheet: sheetOf(),
          added: [],
          choices: new Map([["documento", "sensitive"]]),
          saving: false,
        }}
        onDraft={() => {}}
      />,
    );
    expect(html).toContain("Cargando el acceso…");
    expect(html).not.toContain("<select");
  });

  it("lo elegido sin guardar llega de quien muestra el panel y se ve pendiente", () => {
    const html = render(
      form(sheetOf({ governed: true }), [], {
        added: ["sueldo"],
        choices: new Map([
          ["documento", "sensitive"],
          ["sueldo", "hidden"],
        ]),
      }),
    );
    expect(html).toMatch(
      /aria-label="Clase de documento"[^>]*>.*?<option value="sensitive" selected="">Sensible/s,
    );
    expect(html).toMatch(
      /aria-label="Clase de sueldo"[^>]*>.*?<option value="hidden" selected="">Oculta/s,
    );
    expect(html).toContain("agregada por nombre");
    expect(count(html, ">sin guardar<")).toBe(2);
    expect(html).toContain("2 cambios sin guardar");
    expect(html).toMatch(/<button type="submit" class="[^"]*">Guardar clases/);
    expect(html).toContain("Descartar cambios");
  });

  it("con un guardado en camino lo dice y no deja elegir, agregar ni guardar otra vez", () => {
    const html = render(
      form(sheetOf({ governed: true }), [], {
        choices: new Map([["documento", "sensitive"]]),
        saving: true,
      }),
    );
    expect(count(html, "<select")).toBe(3);
    expect(count(html, '<select aria-label="Clase de')).toBe(3);
    expect(html.match(/<select[^>]*>/g)?.every((tag) => tag.includes('disabled=""'))).toBe(true);
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*>Guardando…/);
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Agregar</);
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Descartar cambios/);
    // What was chosen stays in view meanwhile.
    expect(html).toContain("Un cambio sin guardar");
  });

  it("lista cada columna publicada con su etiqueta, su tipo y un selector con las tres clases", () => {
    const html = render(
      form(sheetOf({ columns: [{ column: "documento", class: "sensitive" }], governed: true })),
    );
    expect(html).toContain("Estas son las columnas de la versión 3, la publicada.");
    expect(count(html, "<select")).toBe(3);
    expect(html).toContain('aria-label="Clase de documento"');
    expect(html).toContain("Monto vendido");
    expect(html).toContain(">decimal<");
    // The saved one comes out chosen in its selector.
    expect(html).toMatch(
      /aria-label="Clase de documento"[^>]*>.*?<option value="sensitive" selected="">Sensible/s,
    );
    expect(html).toMatch(
      /aria-label="Clase de monto"[^>]*>.*?<option value="normal" selected="">Normal/s,
    );
    // It explains the three classes.
    expect(html).toContain("La recibe todo el que puede leer el dataset.");
    expect(html).toContain("Llega vacía y marcada como protegida");
    expect(html).toContain("No le llega a nadie que lea el dataset");
    // Without changes there is nothing to save.
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*>Guardar clases/);
    expect(html).not.toContain("alertdialog");
  });

  it("en inglés dice lo mismo", () => {
    const html = render(
      form(sheetOf({ columns: [{ column: "documento", class: "hidden" }], governed: true })),
      "en",
    );
    expect(html).toContain("These are the columns of version 3, the published one.");
    expect(html).toContain('aria-label="Class of documento"');
    expect(html).toMatch(/<option value="hidden" selected="">Hidden/);
    expect(html).toContain("Save classes");
    expect(html).toContain("The connection “Tienda” has protected data");
  });

  it("marca las columnas que solo están en el borrador y las que tienen clase y ya no están", () => {
    const html = render(
      form(sheetOf({ columns: [{ column: "sueldo", class: "hidden" }], governed: true }), [
        col("id"),
        col("region"),
      ]),
    );
    expect(html).toContain("solo en tu borrador");
    expect(html).toContain("no está en la versión publicada");
    // And it warns what that causes today.
    expect(html).toContain(
      "La versión publicada no trae la columna sueldo, que está marcada. Mientras siga marcada, esa versión no le entrega datos a nadie.",
    );
    expect(html).toMatch(/role="alert"[^>]*>La versión publicada no trae/);
  });

  it("says when a name is repeated or is recognized by its place", () => {
    const html = render(
      form(
        sheetOf({
          published: { number: 1, columns: [col("total"), col("total"), col("column_3")] },
        }),
      ),
    );
    expect(count(html, "<select")).toBe(2);
    expect(html).toContain("aparece 2 veces: la clase vale para todas");
    expect(html).toContain("se reconoce por su lugar en el resultado");
    expect(html).not.toContain("Es la misma columna");
  });

  it("asks to confirm a place after the query changed, or says what is missing to be able to", () => {
    const marked = {
      columns: [{ column: "column_1", class: "hidden" as const }],
      unconfirmed: ["column_1"],
      governed: true,
    };
    const html = render(
      form(sheetOf({ ...marked, published: { number: 2, columns: [col("column_1")] } })),
    );
    expect(html).toContain("cambió después de proteger column_1");
    expect(html).toContain("el dataset no entrega datos");
    expect(html).toContain("Es la misma columna");

    const unknown = render(form(sheetOf({ ...marked, published: { number: 2, columns: null } })));
    expect(unknown).toContain("La versión publicada no guardó sus columnas");
    expect(unknown).not.toContain("Es la misma columna");
  });

  it("sin versión publicada, o sin conocer sus columnas, lo dice y ofrece las del borrador", () => {
    const none = render(form(sheetOf({ published: null }), [col("monto")]));
    expect(none).toContain("todavía no tiene una versión publicada");
    expect(none).toContain('aria-label="Clase de monto"');
    const unknown = render(form(sheetOf({ published: { number: 4, columns: null } })));
    expect(unknown).toContain("La versión 4, la publicada, se guardó sin ejecutar la consulta");
    expect(unknown).toContain("Todavía no se conoce ninguna columna.");
    expect(unknown).toContain("Agregar una columna por su nombre");
  });

  it("con la conexión protegida dice qué cambia y nombra los datasets que siguen abiertos", () => {
    const html = render(
      form(
        sheetOf({
          governed: true,
          rowPolicies: 2,
          connection: {
            id: "c1",
            name: "Tienda",
            governed: true,
            open: {
              total: 3,
              datasets: [
                { id: "d2", name: "Resumen de ventas" },
                { id: "d3", name: "Ventas por vendedora" },
              ],
              next: "sigue",
            },
          },
        }),
      ),
    );
    expect(html).toContain("La conexión «Tienda» tiene datos protegidos");
    expect(html).toContain("Otros 3 datasets publicados de esta conexión siguen sin protección");
    expect(html).toContain('href="/w/huerto/datasets/d2"');
    expect(html).toContain("Ventas por vendedora");
    expect(html).toContain("Mostrar el que falta");
    expect(html).toContain(
      "Este dataset tiene además 2 políticas de fila, que aquí no se cambian.",
    );
  });

  it("si la conexión no protege nada y no se eligió nada, no habla de los demás datasets", () => {
    const html = render(
      form(
        sheetOf({
          connection: {
            id: "c1",
            name: "Tienda",
            governed: false,
            open: { total: 1, datasets: [{ id: "d2", name: "Resumen de ventas" }], next: null },
          },
        }),
      ),
    );
    expect(html).not.toContain("Resumen de ventas");
    expect(html).not.toContain("tiene datos protegidos");
  });
});
