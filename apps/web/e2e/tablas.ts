/**
 * Lo común de los recorridos de los widgets de tablas (tarea 13 de F2, ADR 0191): una página con
 * la tabla, la lista de ranking y una tabla de 100.000 filas, sobre el dataset de ventas de los
 * indicadores. La ruta de datos la reemplaza el navegador, como en `indicadores.ts`: los números
 * los pone esa respuesta y son todos inventados.
 */
import { expect, type Page } from "./fixtures";

/** Cuántas filas tiene la tabla grande: lo que el plan pide recorrer sin trabas. */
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

/** La tabla con totales, la lista de ranking y la tabla grande, con sus tamaños recomendados. */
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
 * La tabla grande con la primera columna fija en teléfono (`phone: "pinned"`, ADR 0191 punto 3):
 * la que se desplaza dentro de su zona también a 390 px.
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

/** La venta inventada de la fila `n` de la tabla grande: repartida, sin azar, y distinta en cada fila. */
export const ventaDe = (n: number) => ((n * 7919) % FILAS_GRANDE) + 1;

/** Reemplaza `fetch` solo para la ruta de datos y responde lo que entregará el motor de forma. */
export async function fuenteDeTablas(page: Page): Promise<void> {
  await page.addInitScript((filas) => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      // El motor dice de dónde sale cada medida (ADR 0243): aquí son sumas.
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
      // Treinta días: la venta sube y baja, los tickets contra una venta anterior fija.
      const dias = Array.from({ length: 30 }, (_, i) => {
        const n = i + 1;
        return [fecha(n), 1000 + ((n * 37) % 30) * 100, 40 + n, 50];
      });
      const columnas = [dia, medida("venta"), medida("tickets"), medida("anterior")];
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
            const parte = partes[id]?.();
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

/** La zona con desplazamiento de la tabla de una celda. */
export const zona = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true }).locator("section[data-virtual]");

/**
 * Lo que mide la ventana de filas de la zona: el alto de fila del tema (el dibujo de prueba), el
 * alto de cada fila dibujada, cuántas hay y dónde queda la fila `n` (1 es la primera de datos)
 * respecto del borde de abajo del encabezado fijo.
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
  // Lo que el espaciador de arriba mide de más que sus filas: la media línea del borde que lo une a
  // la primera fila dibujada (bordes unidos), o 0 si no hay espaciador arriba.
  const arriba = medida.primeraDibujada > 1 ? medida.huecos[0] : undefined;
  const sobraArriba = arriba ? arriba.alto - arriba.filas * medida.tema : 0;
  return { ...medida, sobraArriba };
}

/**
 * Tope de cada espera dentro del navegador: tantos cuadros, unos diez segundos a 60 por segundo.
 * Lo corta el bucle mismo, que devuelve `null` si lo esperado no llegó; el recorrido da rojo.
 */
const TOPE_DE_CUADROS = 600;

/**
 * Cuánto tarda, en milisegundos, desde una acción (un clic o desplazar la zona) hasta el cuadro en que lo esperado está dibujado: el elemento `buscar` (dentro de la celda)
 * con el texto `texto`, o la fila `fila` justo bajo el encabezado (a menos de un píxel: el espaciador
 * de arriba suma, una vez, la media línea del borde; ver `sobraArriba`). Solo mide: no compara contra un
 * plazo. `null` si en `TOPE_DE_CUADROS` cuadros no llegó.
 */
export async function tiempoHasta(
  destino: ReturnType<Page["locator"]>,
  accion: { clic: true } | { desplazar: number },
  espera: { buscar: string; texto: string } | { fila: number },
): Promise<number | null> {
  return destino.evaluate(
    (elemento, { accion, espera, tope }) =>
      new Promise<number | null>((listo) => {
        // La celda del visor (una sección sin `data-virtual`): lo esperado se busca ahí y no en
        // toda la página, que tiene otras tablas. No la zona: al ordenar, la tabla arma una zona
        // nueva y la de antes queda fuera de la página.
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
 * Desplaza la zona `paso` píxeles por cuadro durante `cuadros` cuadros, como un dedo o una rueda
 * que no paran, y devuelve lo que duró cada cuadro (ms, de menor a mayor) y cuántas veces la
 * fila que tocaba no estaba bajo el encabezado. Solo mide: no compara contra un plazo.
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
            // Lo que se desplazó en el cuadro anterior ya está dibujado: la fila que toca está
            // justo bajo el encabezado, a menos de un píxel (el desplazamiento cae siempre en el
            // borde de una fila; el espaciador de arriba suma, una vez, la media línea del borde).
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

/** La mediana y el peor de una lista ordenada, redondeados a décimas. */
export const resumen = (ordenadas: readonly number[]) => {
  const decimas = (n: number) => Math.round(n * 10) / 10;
  return {
    mediana: decimas(ordenadas[Math.floor(ordenadas.length / 2)] ?? -1),
    peor: decimas(ordenadas[ordenadas.length - 1] ?? -1),
  };
};
