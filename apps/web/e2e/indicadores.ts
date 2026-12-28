/**
 * Lo común de los recorridos de los widgets de indicadores (tarea 12 de F2, ADR 0173): un dataset
 * de ventas inventado, dos páginas publicadas (los indicadores con sus datos, y los mismos en cada
 * estado) y una fuente de datos de prueba. La ruta de datos es de la tarea 8, que todavía no está
 * en main: el navegador la reemplaza y responde lo que el motor de forma entregará. Los números
 * los pone esa respuesta, no el dataset, y son todos inventados.
 */
import { plainColumn } from "@mixto/core";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "indicadores_prueba", clave: "clave-inventada-de-indicadores-1" };

/** Las columnas del dataset de ventas: lo que cada widget agrega. */
const COLUMNAS = [
  ["dia", "date"],
  ["venta", "integer"],
  ["venta_antes", "integer"],
  ["tickets", "integer"],
  ["tickets_antes", "integer"],
  ["meta", "integer"],
] as const;

/** La instalación y un dataset publicado de ventas por día. */
export async function prepararVentas(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    ventas:
      "select date '2026-03-01' + n as dia, 100 * n as venta, 80 * n as venta_antes, 10 * n as tickets, 12 * n as tickets_antes, 150 * n as meta from generate_series(1, 3) as n",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas de indicadores");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por día" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select dia, venta, venta_antes, tickets, tickets_antes, meta from ventas",
      definition: {
        parameters: [],
        columns: COLUMNAS.map(([nombre, tipo]) => plainColumn(nombre, tipo)),
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(borrador.status(), await borrador.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h = 2): Caja => ({ x, y, w, h });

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

const TENDENCIA = {
  shape: {
    groupBy: ["dia"],
    measures: [suma("total", "venta")],
    sort: [{ field: "dia", direction: "asc" }],
  },
  slots: { axis: ["dia"], values: ["total"] },
};

const datosTarjeta = (conMeta: boolean) => ({
  shape: {
    measures: [
      suma("total", "venta"),
      suma("anterior", "venta_antes"),
      ...(conMeta ? [suma("meta", "meta")] : []),
    ],
  },
  slots: { value: ["total"], against: ["anterior"], ...(conMeta ? { goal: ["meta"] } : {}) },
  extra: { trend: TENDENCIA },
});

const DATOS_FILA = {
  shape: {
    measures: [
      suma("venta", "venta"),
      suma("unidades", "tickets"),
      suma("conversion", "tickets"),
      suma("devoluciones", "tickets"),
      suma("venta_antes", "venta_antes"),
      suma("unidades_antes", "tickets_antes"),
      suma("conversion_antes", "tickets_antes"),
      suma("devoluciones_antes", "tickets_antes"),
    ],
  },
  slots: {
    values: ["venta", "unidades", "conversion", "devoluciones"],
    against: ["venta_antes", "unidades_antes", "conversion_antes", "devoluciones_antes"],
  },
};

const DATOS_MEDIDOR = {
  shape: { measures: [suma("avance", "venta"), suma("objetivo", "meta")] },
  slots: { value: ["avance"], goal: ["objetivo"] },
};

/** La viñeta con sus ranuras: el valor, la meta y tres límites de rangos (segunda tanda, ADR 0209). */
const DATOS_VINETA = {
  shape: {
    measures: [
      suma("avance", "venta"),
      suma("objetivo", "meta"),
      suma("malo", "venta_antes"),
      suma("regular", "tickets"),
      suma("bueno", "tickets_antes"),
    ],
  },
  slots: { value: ["avance"], goal: ["objetivo"], ranges: ["malo", "regular", "bueno"] },
};

const DATOS_DESTACADO = {
  shape: { measures: [suma("clientes", "tickets")] },
  slots: { value: ["clientes"] },
};

/** El texto del número destacado: lo escribe quien arma la página, con un salto de renglón. */
export const TEXTO_DESTACADO =
  "Clientes que compraron por primera vez esta semana.\nCasi la mitad llegó por la tienda en línea.";

/**
 * La página de indicadores, con los tamaños recomendados de cada tipo: cuatro tarjetas, la fila,
 * dos medidores, dos números destacados y dos viñetas. En escritorio, cuatro por renglón (las
 * viñetas, de a tres); en teléfono, las tarjetas y los medidores de a dos, y la fila, los
 * destacados y las viñetas a lo ancho.
 */
export const WIDGETS_INDICADORES = [
  widget("venta", "kpi-card", "Venta neta", {}, datosTarjeta(true), caja(0, 0, 3), caja(0, 0, 6)),
  widget("unidades", "kpi-card", "Unidades", {}, datosTarjeta(false), caja(3, 0, 3), caja(6, 0, 6)),
  widget(
    "conversion",
    "kpi-card",
    "Conversión",
    {},
    datosTarjeta(false),
    caja(6, 0, 3),
    caja(0, 2, 6),
  ),
  widget(
    "devoluciones",
    "kpi-card",
    "Devoluciones",
    { goodWhen: "down", accent: "chart2" },
    datosTarjeta(false),
    caja(9, 0, 3),
    caja(6, 2, 6),
  ),
  widget(
    "fila",
    "kpi-row",
    "Resumen de la semana",
    {
      indicators: [
        { label: "Venta neta" },
        { label: "Unidades" },
        { label: "Conversión" },
        { label: "Devoluciones", goodWhen: "down" },
      ],
    },
    DATOS_FILA,
    caja(0, 2, 12, 1),
    caja(0, 4, 12, 1),
  ),
  widget(
    "medidor",
    "goal-gauge",
    "Meta de la semana",
    {},
    DATOS_MEDIDOR,
    caja(0, 3, 3),
    caja(0, 5, 6),
  ),
  widget(
    "medidor_escrito",
    "goal-gauge",
    "Meta escrita a mano",
    { goal: 800 },
    { shape: { measures: [suma("avance", "tickets")] }, slots: { value: ["avance"] } },
    caja(3, 3, 3),
    caja(6, 5, 6),
  ),
  widget(
    "destacado",
    "highlight-number",
    "Clientes nuevos",
    { text: TEXTO_DESTACADO },
    DATOS_DESTACADO,
    caja(6, 3, 3),
    caja(0, 7, 12, 1),
  ),
  widget(
    "destacado_centrado",
    "highlight-number",
    "Pedidos a tiempo",
    { text: "De los pedidos del mes.", align: "center", format: "percent" },
    { shape: { measures: [suma("a_tiempo", "tickets")] }, slots: { value: ["a_tiempo"] } },
    caja(9, 3, 3),
    caja(0, 8, 12, 1),
  ),
  widget(
    "vineta",
    "bullet-chart",
    "Venta contra la meta",
    {},
    DATOS_VINETA,
    caja(0, 5, 4),
    caja(0, 9, 12),
  ),
  widget(
    "vineta_escrita",
    "bullet-chart",
    "Devoluciones del mes",
    { goal: 3, ranges: [2, 4, 6], goodWhen: "down", accent: "chart2" },
    { shape: { measures: [suma("devueltos", "tickets")] }, slots: { value: ["devueltos"] } },
    caja(4, 5, 4),
    caja(0, 11, 12),
  ),
];

/** Un nombre de indicador de 60 letras, el tope del esquema de la fila. */
export const NOMBRE_LARGO = "Venta neta acumulada del trimestre en las tiendas del centro";

/** La fila de la página de indicadores, con el primer nombre en su largo máximo. */
export const WIDGETS_NOMBRE_LARGO = [
  widget(
    "fila",
    "kpi-row",
    "Resumen de la semana",
    {
      indicators: [
        { label: NOMBRE_LARGO },
        { label: "Unidades" },
        { label: "Conversión" },
        { label: "Devoluciones", goodWhen: "down" },
      ],
    },
    DATOS_FILA,
    caja(0, 0, 12, 1),
    caja(0, 0, 12, 1),
  ),
];

/** Los estados que el recorrido provoca, y cómo se llama su celda. */
export const ESTADOS = ["cargando", "vacio", "falla"] as const;
const TIPOS = [
  ["kpi-card", "Tarjeta", datosTarjeta(true)],
  ["kpi-row", "Fila", DATOS_FILA],
  ["goal-gauge", "Medidor", DATOS_MEDIDOR],
  ["bullet-chart", "Viñeta", DATOS_VINETA],
  ["highlight-number", "Destacado", DATOS_DESTACADO],
] as const;

/** El nombre de la celda de cada tipo en la página de estados. */
export const NOMBRES_DE_ESTADO = TIPOS.map(([, nombre]) => nombre);

/** En escritorio, el renglón de cada tipo: la fila ocupa del 2 al 5 (va de a dos por renglón). */
const RENGLON_DE_ESTADO = [0, 2, 6, 8, 10];

export const tituloDeEstado = (tipo: string, estado: string) => `${tipo}: ${estado}`;

/** Los cinco tipos, cada uno cargando, sin datos y con error: quince celdas. */
export const WIDGETS_ESTADOS = TIPOS.flatMap(([type, nombre, data], fila) =>
  ESTADOS.map((estado, columna) =>
    widget(
      `${estado}_${fila}`,
      type,
      tituloDeEstado(nombre, estado),
      {},
      data,
      // La fila pide medio ancho: van de a dos por renglón; los demás, de a tres.
      type === "kpi-row"
        ? caja((columna % 2) * 6, 2 + Math.floor(columna / 2) * 2, 6)
        : caja(columna * 4, RENGLON_DE_ESTADO[fila] ?? 0, 4),
      caja(0, (fila * 3 + columna) * 2, 12),
    ),
  ),
);

/**
 * Reemplaza `fetch` solo para la ruta de datos y responde, por widget, lo que entregará el motor
 * de forma. Un widget «cargando» no recibe respuesta: la petición queda abierta a propósito.
 */
export async function fuenteDeIndicadores(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      const medida = (name: string, type = "decimal", ajuste: object = {}) => ({
        name,
        type,
        role: "measure",
        ...ajuste,
      });
      const tasa = (name: string) => medida(name, "decimal", { format: "percent", decimals: 1 });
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
      // Trece días, desordenados a propósito: el minigráfico los ordena por fecha.
      const tendencia = (valores: number[]) =>
        forma(
          [{ name: "dia", type: "date", role: "dimension" }, medida("total")],
          valores
            .map((valor, i) => [`2026-03-${String(i + 1).padStart(2, "0")}`, String(valor)])
            .reverse(),
          { axis: ["dia"], values: ["total"] },
        );
      const tarjeta = (
        id: string,
        columnas: object[],
        fila: unknown[],
        valores: number[],
        conMeta = false,
      ) =>
        ok(
          id,
          forma(columnas, [fila], {
            value: ["total"],
            against: ["anterior"],
            ...(conMeta ? { goal: ["meta"] } : {}),
          }),
          { trend: tendencia(valores) },
        );
      const vacia = forma([medida("total")], [], { value: ["total"] });
      const partes: Record<string, object> = {
        venta: tarjeta(
          "venta",
          [medida("total"), medida("anterior"), medida("meta")],
          ["48200000", "45400000", "47500000"],
          [41, 42, 40, 43, 44, 44, 46, 47, 45, 48, 50, 49, 52],
          true,
        ),
        unidades: tarjeta(
          "unidades",
          [medida("total", "integer"), medida("anterior", "integer")],
          [182430, 176940],
          [160, 165, 158, 166, 170, 168, 172, 175, 171, 176, 180, 178, 182],
        ),
        conversion: tarjeta(
          "conversion",
          [tasa("total"), tasa("anterior")],
          ["0.238", "0.244"],
          [25, 24.8, 24.9, 24.6, 24.7, 24.3, 24.4, 24.1, 24.2, 24, 23.9, 24.1, 23.8],
        ),
        devoluciones: tarjeta(
          "devoluciones",
          [tasa("total"), tasa("anterior")],
          ["0.029", "0.025"],
          [2.4, 2.5, 2.4, 2.6, 2.5, 2.6, 2.7, 2.6, 2.8, 2.7, 2.8, 2.9, 2.9],
        ),
        fila: ok(
          "fila",
          forma(
            [
              medida("venta"),
              medida("unidades", "integer"),
              tasa("conversion"),
              tasa("devoluciones"),
              medida("venta_antes"),
              medida("unidades_antes", "integer"),
              tasa("conversion_antes"),
              tasa("devoluciones_antes"),
            ],
            [["48200000", 182430, "0.238", "0.029", "45400000", 176940, "0.244", "0.025"]],
            {
              values: ["venta", "unidades", "conversion", "devoluciones"],
              against: ["venta_antes", "unidades_antes", "conversion_antes", "devoluciones_antes"],
            },
          ),
        ),
        medidor: ok(
          "medidor",
          forma([medida("avance"), medida("objetivo")], [["35600000", "47500000"]], {
            value: ["avance"],
            goal: ["objetivo"],
          }),
        ),
        medidor_escrito: ok(
          "medidor_escrito",
          forma([medida("avance", "integer")], [[600]], { value: ["avance"] }),
        ),
        destacado: ok(
          "destacado",
          forma([medida("clientes", "integer")], [[1284]], { value: ["clientes"] }),
        ),
        destacado_centrado: ok(
          "destacado_centrado",
          forma([medida("a_tiempo")], [["0.932"]], { value: ["a_tiempo"] }),
        ),
        // 35,6 M contra una meta de 47,5 M, con rangos hasta 20 M, 40 M y 50 M.
        vineta: ok(
          "vineta",
          forma(
            [
              medida("avance"),
              medida("objetivo"),
              medida("malo"),
              medida("regular"),
              medida("bueno"),
            ],
            [["35600000", "47500000", "20000000", "40000000", "50000000"]],
            {
              value: ["avance"],
              goal: ["objetivo"],
              ranges: ["malo", "regular", "bueno"],
            },
          ),
        ),
        vineta_escrita: ok(
          "vineta_escrita",
          forma([medida("devueltos", "integer")], [[5]], { value: ["devueltos"] }),
        ),
      };
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const id of pedido.widgets) {
            const parte = id.startsWith("vacio_")
              ? ok(id, vacia)
              : id.startsWith("falla_")
                ? { widget: id, status: "error", code: "source_error", sourceClass: "timeout" }
                : partes[id];
            if (parte) controller.enqueue(encoder.encode(`${JSON.stringify(parte)}\n`));
          }
          // Lo que no se respondió («cargando») queda esperando: la respuesta no se cierra.
          const pendiente = pedido.widgets.some((id) => id.startsWith("cargando_"));
          if (!pendiente) controller.close();
          init?.signal?.addEventListener("abort", () => controller.error(new Error("abortada")));
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };
  });
}
