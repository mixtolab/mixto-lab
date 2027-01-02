/**
 * What is common to the table widget walkthroughs (task 13 of F2, ADR 0191): a page with the table,
 * the ranking list and a 100,000-row table, over the sales dataset of the KPIs. The data route is
 * replaced by the browser, as in `indicadores.ts`: that response sets the numbers and they are all
 * made up.
 */
import { expect, type Page } from "./fixtures";

/** How many rows the big table has: what the plan asks to go through without hitches. */
export const FILAS_GRANDE = 100_000;

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h: number): Caja => ({ x, y, w, h });
const suma = (name: string, field: string) => ({ name, agg: "sum", field }) as const;

const widget = (
  id: string,
  type: string,
  title: string,
  options: object,
  data: object,
  escritorio: Caja,
  telefono: Caja,
) => ({
  id,
  type,
  typeVersion: 1,
  title,
  layout: { phone: telefono, tablet: escritorio, desktop: escritorio },
  options,
  data: { dataset: "ventas", params: {}, ...data },
});

const POR_DIA = {
  shape: {
    groupBy: ["dia"],
    measures: [suma("venta", "venta"), suma("tickets", "tickets"), suma("anterior", "venta_antes")],
  },
  slots: { columns: ["dia", "venta", "tickets"], against: ["anterior"] },
};

const COLUMNAS = [
  { label: "Día" },
  { label: "Venta", display: "bar" },
  { label: "Tickets", against: 0, display: "change" },
];

/** The table with totals, the ranking list and the big table, with their recommended sizes. */
export const WIDGETS_TABLAS = [
  widget(
    "tabla",
    "table",
    "Ventas por día",
    { columns: COLUMNAS },
    {
      ...POR_DIA,
      extra: {
        totals: {
          shape: { measures: [suma("venta", "venta")] },
          slots: { values: ["venta"] },
        },
      },
    },
    caja(0, 0, 8, 5),
    caja(0, 0, 12, 5),
  ),
  widget(
    "ranking",
    "ranking-list",
    "Los mejores días",
    { limit: 5 },
    {
      shape: {
        groupBy: ["dia"],
        measures: [suma("venta", "venta"), suma("anterior", "venta_antes")],
        sort: [{ field: "venta", direction: "desc" }],
      },
      slots: { label: ["dia"], value: ["venta"], against: ["anterior"] },
    },
    caja(8, 0, 4, 4),
    caja(0, 5, 12, 4),
  ),
  widget(
    "grande",
    "table",
    "Cien mil filas",
    { columns: [{ label: "Día" }, { label: "Venta" }, { label: "Tickets" }], chooseColumns: false },
    { ...POR_DIA, slots: { columns: ["dia", "venta", "tickets"] } },
    caja(0, 5, 12, 5),
    caja(0, 9, 12, 5),
  ),
];

/**
 * The big table with the first column fixed on a phone (`phone: "pinned"`, ADR 0191 point 3): the
 * one that scrolls inside its zone also at 390 px.
 */
export const WIDGET_GRANDE_FIJA = widget(
  "grande_fija",
  "table",
  "Cien mil filas, primera fija",
  {
    columns: [{ label: "Día" }, { label: "Venta" }, { label: "Tickets" }],
    chooseColumns: false,
    phone: "pinned",
  },
  { ...POR_DIA, slots: { columns: ["dia", "venta", "tickets"] } },
  caja(0, 10, 12, 5),
  caja(0, 14, 12, 5),
);

/** A table that compares with another period, with amounts that do not fit in a phone card. */
export const COMPARED_TABLE = {
  ...widget(
    "compared",
    "table",
    "Venta comparada",
    { columns: [{ label: "Día" }, { label: "Venta", format: "currency" }], bars: true },
    {
      shape: { groupBy: ["dia"], measures: [suma("venta", "venta")] },
      slots: { columns: ["dia", "venta"] },
    },
    caja(0, 0, 12, 5),
    caja(0, 0, 12, 5),
  ),
  // The bar of a compared measure is an option of the latest version.
  typeVersion: 5,
};

/** The same table in each look: a figure, its bar and its change, of every length, and their total. */
export const ALIGNED_TABLES = ["lines", "plain", "compact"].map((look, at) => ({
  ...COMPARED_TABLE,
  id: `aligned_${look}`,
  title: look,
  typeVersion: 9,
  layout: {
    desktop: caja(0, at * 6, 6, 6),
    tablet: caja(0, at * 6, 12, 6),
    phone: caja(0, at * 6, 12, 6),
  },
  options: {
    look,
    abbreviate: "never",
    columns: [{ label: "Día" }, { label: "Venta", display: "bar" }],
  },
}));

/**
 * The made-up sale of row `n` of the big table: spread out, without randomness, and different in each
 * row.
 */
export const ventaDe = (n: number) => ((n * 7919) % FILAS_GRANDE) + 1;

/** Replaces `fetch` only for the data route and responds what the shape engine will deliver. */
export async function fuenteDeTablas(page: Page): Promise<void> {
  await page.addInitScript((filas) => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      // The engine says where each measure comes from (ADR 0243): here they are sums.
      const medida = (name: string, type = "integer") => ({
        name,
        type,
        role: "measure",
        agg: "sum",
      });
      const dia = { name: "dia", type: "date", role: "dimension" };
      const forma = (columns: object[], rows: unknown[][], slots: Record<string, string[]>) => ({
        columns,
        rows,
        slots,
        restRow: null,
        rowsBeforeLimit: rows.length,
        truncated: false,
      });
      const ok = (widget: string, main: object, extra: object = {}) => ({
        widget,
        status: "ok",
        data: { main, extra },
      });
      const fecha = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
      // Thirty days: sales go up and down, the tickets against a fixed earlier sale.
      const dias = Array.from({ length: 30 }, (_, i) => {
        const n = i + 1;
        return [fecha(n), 1000 + ((n * 37) % 30) * 100, 40 + n, 50];
      });
      const columnas = [dia, medida("venta"), medida("tickets"), medida("anterior")];
      // Figures and changes of every length, one of them unknown, and the total of them all.
      const uneven = (id: string) => {
        const against = (values: unknown[][]) => ({
          against: { kind: "previous_period" },
          measures: ["venta"],
          values,
          periods: {
            current: { from: "2026-03-01", to: "2026-03-05" },
            comparison: { from: "2026-02-24", to: "2026-02-28" },
            inProgress: false,
          },
        });
        const sales = [1_234_567, 98_765, 4, 0, 52_000];
        const before = [1_230_000, 1_000, 5, 900, null];
        const rows = sales.map((sale, i) => [fecha(i + 1), sale]);
        const main = forma([dia, medida("venta")], rows, { columns: ["dia", "venta"] });
        const total = forma([medida("venta")], [[1_385_336]], { values: ["venta"] });
        return ok(
          id,
          { ...main, comparison: against(before.map((one) => [one])) },
          { totals: { ...total, comparison: against([[1_231_905]]) } },
        );
      };
      const partes: Record<string, () => object> = {
        tabla: () =>
          ok(
            "tabla",
            forma(columnas, dias, { columns: ["dia", "venta", "tickets"], against: ["anterior"] }),
            { totals: forma([medida("venta")], [[76500]], { values: ["venta"] }) },
          ),
        ranking: () =>
          ok(
            "ranking",
            forma(
              [dia, medida("venta"), medida("anterior")],
              [...dias]
                .sort((a, b) => Number(b[1]) - Number(a[1]))
                .slice(0, 8)
                .map((fila) => [fila[0], fila[1], 2000]),
              { label: ["dia"], value: ["venta"], against: ["anterior"] },
            ),
          ),
        compared: () =>
          ok("compared", {
            ...forma(
              [dia, medida("venta")],
              dias.slice(0, 5).map((fila, i) => [fila[0], 1_386_170_948 + i]),
              { columns: ["dia", "venta"] },
            ),
            comparison: {
              against: { kind: "previous_period" },
              measures: ["venta"],
              values: Array.from({ length: 5 }, () => [1_197_000_000]),
              periods: {
                current: { from: "2026-03-01", to: "2026-03-05" },
                comparison: { from: "2026-02-24", to: "2026-02-28" },
                inProgress: false,
              },
            },
          }),
        grande: () => ok("grande", grande()),
        grande_fija: () => ok("grande_fija", grande()),
      };
      function grande() {
        return forma(
          [{ name: "dia", type: "integer", role: "dimension" }, medida("venta"), medida("tickets")],
          Array.from({ length: filas }, (_, i) => [i + 1, (((i + 1) * 7919) % filas) + 1, i % 97]),
          { columns: ["dia", "venta", "tickets"] },
        );
      }
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const id of pedido.widgets) {
            const parte = id.startsWith("aligned_") ? uneven(id) : partes[id]?.();
            if (parte) controller.enqueue(encoder.encode(`${JSON.stringify(parte)}\n`));
          }
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };
  }, FILAS_GRANDE);
}

/** The scrolling zone of a cell's table. */
export const zona = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true }).locator("section[data-virtual]");

/**
 * What the zone's row window measures: the theme row height (the test drawing), the height of each
 * drawn row, how many there are and where row `n` (1 is the first data row) is with respect to the
 * bottom edge of the fixed header.
 */
export async function medirZona(page: Page, titulo: string, n: number) {
  const medida = await zona(page, titulo).evaluate((section, fila) => {
    const alto = (e: Element | null) => e?.getBoundingClientRect().height ?? -1;
    const filas = [...section.querySelectorAll("tbody tr[data-row]")];
    const cabeza = section.querySelector("thead")?.getBoundingClientRect().bottom ?? 0;
    const buscada = section.querySelector(`tbody tr[aria-rowindex="${fila + 1}"]`);
    const huecos = [...section.querySelectorAll("tbody tr[data-spacer]")];
    return {
      tema: section.querySelector("svg")?.getBoundingClientRect().width ?? -1,
      altos: [...new Set(filas.map(alto))],
      dibujadas: filas.length,
      primeraDibujada: Number(filas[0]?.getAttribute("aria-rowindex") ?? 0) - 1,
      corrimiento: buscada ? buscada.getBoundingClientRect().top - cabeza : null,
      huecos: huecos.map((e) => ({ filas: Number(e.getAttribute("data-spacer")), alto: alto(e) })),
      total: section.scrollHeight,
    };
  }, n);
  expect(medida.tema, "el alto de fila del tema").toBeGreaterThan(0);
  // How much the upper spacer measures beyond its rows: the half line of the border that joins it
  // to the first drawn row (collapsed borders), or 0 if there is no spacer above.
  const arriba = medida.primeraDibujada > 1 ? medida.huecos[0] : undefined;
  const sobraArriba = arriba ? arriba.alto - arriba.filas * medida.tema : 0;
  return { ...medida, sobraArriba };
}

/**
 * Cap of each wait inside the browser: so many frames, some ten seconds at 60 per second. The loop
 * itself cuts it, returning `null` if what was expected did not arrive; the walkthrough goes red.
 */
const TOPE_DE_CUADROS = 600;

/**
 * How long it takes, in milliseconds, from an action (a click or scrolling the zone) until the frame in which
 * what was expected is drawn: the `buscar` element (inside the cell) with the text `texto`, or row `fila`
 * right under the header (less than a pixel away: the upper spacer adds, once, the half line of the border;
 * see `sobraArriba`). It only measures: it does not compare against a deadline. `null` if it did not arrive
 * within `TOPE_DE_CUADROS` frames.
 */
export async function tiempoHasta(
  destino: ReturnType<Page["locator"]>,
  accion: { clic: true } | { desplazar: number },
  espera: { buscar: string; texto: string } | { fila: number },
): Promise<number | null> {
  return destino.evaluate(
    (elemento, { accion, espera, tope }) =>
      new Promise<number | null>((listo) => {
        // The viewer cell (a section without `data-virtual`): what is expected is looked for there
        // and not on the whole page, which has other tables. Not the zone: on sorting, the table
        // builds a new zone and the earlier one is left outside the page.
        const region = elemento.closest("section:not([data-virtual])") ?? document.body;
        const llego = () => {
          if ("texto" in espera) {
            return region.querySelector(espera.buscar)?.textContent?.trim() === espera.texto;
          }
          const fila = region.querySelector(`tbody tr[aria-rowindex="${espera.fila + 1}"]`);
          const cabeza = region.querySelector("thead")?.getBoundingClientRect().bottom;
          if (!fila || cabeza === undefined) return false;
          const corrimiento = fila.getBoundingClientRect().top - cabeza;
          return corrimiento >= 0 && corrimiento < 1;
        };
        const inicio = performance.now();
        if ("clic" in accion) (elemento as HTMLElement).click();
        else elemento.scrollTo(0, accion.desplazar);
        let cuadros = 0;
        const mirar = () => {
          cuadros += 1;
          if (llego()) listo(performance.now() - inicio);
          else if (cuadros > tope) listo(null);
          else requestAnimationFrame(mirar);
        };
        requestAnimationFrame(mirar);
      }),
    { accion, espera, tope: TOPE_DE_CUADROS },
  );
}

/**
 * Scrolls the zone `paso` pixels per frame for `cuadros` frames, like a finger or a wheel that do
 * not stop, and returns how long each frame lasted (ms, from smallest to largest) and how many
 * times the row that was due was not under the header. It only measures: it does not compare
 * against a deadline.
 */
export async function recorrerZona(
  page: Page,
  titulo: string,
  { cuadros, paso, alto }: { cuadros: number; paso: number; alto: number },
): Promise<{ duraciones: number[]; corridas: number }> {
  return zona(page, titulo).evaluate(
    (section, { cuadros, paso, alto }) =>
      new Promise<{ duraciones: number[]; corridas: number }>((listo) => {
        const duraciones: number[] = [];
        let corridas = 0;
        let antes = performance.now();
        let hechos = 0;
        const cuadro = () => {
          const ahora = performance.now();
          if (hechos > 0) {
            duraciones.push(ahora - antes);
            // What was scrolled in the previous frame is already drawn: the row that is due is
            // right under the header, less than a pixel away (the scroll always falls on the edge
            // of a row; the upper spacer adds, once, the half line of the border).
            const fila = Math.floor(section.scrollTop / alto) + 2;
            const buscada = section.querySelector(`tbody tr[aria-rowindex="${fila}"]`);
            const cabeza = section.querySelector("thead")?.getBoundingClientRect().bottom;
            const corrimiento =
              buscada && cabeza !== undefined ? buscada.getBoundingClientRect().top - cabeza : -1;
            if (corrimiento < 0 || corrimiento >= 1) corridas += 1;
          }
          antes = ahora;
          if (hechos >= cuadros) {
            listo({ duraciones: duraciones.sort((a, b) => a - b), corridas });
            return;
          }
          hechos += 1;
          section.scrollTop += paso;
          requestAnimationFrame(cuadro);
        };
        section.scrollTop = 0;
        requestAnimationFrame(cuadro);
      }),
    { cuadros, paso, alto },
  );
}

/** The median and the worst of a sorted list, rounded to tenths. */
export const resumen = (ordenadas: readonly number[]) => {
  const decimas = (n: number) => Math.round(n * 10) / 10;
  return {
    mediana: decimas(ordenadas[Math.floor(ordenadas.length / 2)] ?? -1),
    peor: decimas(ordenadas[ordenadas.length - 1] ?? -1),
  };
};
