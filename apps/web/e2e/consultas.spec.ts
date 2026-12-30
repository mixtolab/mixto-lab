import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_QUERY_MAX_ROWS } from "./env";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A loose query end to end through the API (task 9 of F1), against the walkthroughs' Postgres and
 * with the real Postgres connector. The sales and the account are made up.
 */
const FUENTE = { nombre: "recorrido_consultas", clave: "clave-inventada-de-consultas-5120" };
const ESQUEMA = FUENTE.nombre;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas:
      "select n as id, 'cliente ' || n as cliente, n * 10 as total from generate_series(1, 300) as n",
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;

interface Respuesta {
  runId: string;
  columns: { name: string; type: string }[];
  rows: unknown[][];
  truncated: boolean;
  truncatedBy: string | null;
  origin: string;
  durationMs: number;
}

interface Falla {
  error: { code: string; details: Record<string, unknown> };
}

const TOPE = {
  name: "tope",
  label: null,
  required: true,
  type: "number",
  default: null,
  validation: { min: 1, max: null, integer: true },
};

test("una consulta suelta corre de punta a punta por la API, con los límites aplicados", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas para consultas");
  const correr = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post(`${API}/queries/run`, { data: { connectionId: conexion, ...data } });

  // With a parameter and a requested row cap: those of the cap arrive, marked as truncated.
  const pedida = await correr(page.request, {
    text: `select id, cliente, total from ${ESQUEMA}.ventas where id <= {{tope}} order by id`,
    parameters: [TOPE],
    params: { tope: 250 },
    limits: { maxRows: 5 },
  });
  expect(pedida.status()).toBe(200);
  const cinco = (await pedida.json()) as Respuesta;
  expect(cinco.columns).toEqual([
    { name: "id", type: "integer" },
    { name: "cliente", type: "text" },
    { name: "total", type: "integer" },
  ]);
  expect(cinco.rows).toEqual([1, 2, 3, 4, 5].map((n) => [n, `cliente ${n}`, n * 10]));
  expect(cinco).toMatchObject({ truncated: true, truncatedBy: "rows", origin: "source" });

  // Asking for more than the installation ceiling does not raise it.
  const mucho = await correr(page.request, {
    text: `select id from ${ESQUEMA}.ventas order by id`,
    limits: { maxRows: 100_000 },
  });
  const techo = (await mucho.json()) as Respuesta;
  expect(techo.rows).toHaveLength(FLOWS_QUERY_MAX_ROWS);
  expect(techo.truncatedBy).toBe("rows");

  // Time cuts the query and responds with the error class.
  const antes = Date.now();
  const lenta = await correr(page.request, {
    text: "select pg_sleep(10)::text as espera",
    limits: { timeoutMs: 500 },
  });
  expect(lenta.status()).toBe(424);
  expect(((await lenta.json()) as Falla).error.details.errorClass).toBe("timeout");
  expect(Date.now() - antes).toBeLessThan(8000);

  // The result size also cuts, and it is reported.
  const grande = await correr(page.request, {
    text: `select cliente from ${ESQUEMA}.ventas order by id`,
    limits: { maxResultBytes: 200 },
  });
  expect(((await grande.json()) as Respuesta).truncatedBy).toBe("result_size");

  // What writes does not reach the source.
  const borrar = await correr(page.request, { text: `delete from ${ESQUEMA}.ventas` });
  expect(borrar.status()).toBe(400);
  expect(((await borrar.json()) as Falla).error.details.reason).toBe("not_read_only");

  // A source error: whoever edits the query sees the original message.
  const mala = await correr(page.request, { text: "select * from tabla_que_no_existe" });
  expect(mala.status()).toBe(424);
  const falla = ((await mala.json()) as Falla).error.details;
  expect(falla.errorClass).toBe("syntax");
  expect(JSON.stringify(falla.sourceError)).toContain("tabla_que_no_existe");

  // Each run was left in the history, without the values.
  const historial = await withDatabase(async (db) => {
    const result = await db.execute<{
      status: string;
      row_count: number | null;
      truncated_by: string | null;
      error_class: string | null;
      params_hash: string | null;
    }>(
      sql`select status, row_count, truncated_by, error_class, params_hash from query_run order by created_at, id`,
    );
    return result.rows;
  });
  expect(historial.map((row) => [row.status, row.truncated_by, row.error_class])).toEqual([
    ["succeeded", "rows", null],
    ["succeeded", "rows", null],
    ["failed", null, "timeout"],
    ["succeeded", "result_size", null],
    ["failed", null, null],
    ["failed", null, "syntax"],
  ]);
  expect(historial[0]?.row_count).toBe(5);
  expect(historial[0]?.params_hash).toMatch(/^[0-9a-f]{64}$/);
});

const numero = (name: string, integer: boolean) => ({
  name,
  label: null,
  required: true,
  type: "number",
  default: null,
  validation: { min: null, max: null, integer },
});

test("un parámetro es del tipo que se declaró, sin escribir la conversión en la consulta", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con parámetros");
  const correr = (data: Record<string, unknown>) =>
    page.request.post(`${API}/queries/run`, { data: { connectionId: conexion, ...data } });

  // Two parameters without a column beside them: they are compared as numbers. Before one had to
  // write `{{desde}}::int`, because the database took them for texts and "9" is not less than "10".
  const comparar = async (desde: number, hasta: number) => {
    const response = await correr({
      text: `select id from ${ESQUEMA}.ventas where {{desde}} < {{hasta}} order by id`,
      parameters: [numero("desde", false), numero("hasta", false)],
      params: { desde, hasta },
      limits: { maxRows: 3 },
    });
    expect(response.status()).toBe(200);
    return ((await response.json()) as Respuesta).rows;
  };
  expect(await comparar(9, 10)).toEqual([[1], [2], [3]]);
  expect(await comparar(10, 9)).toEqual([]);

  // A parameter alone, without anything that gives it a type, comes back as the number it is.
  const solo = await correr({
    text: "select {{n}} as n",
    parameters: [numero("n", true)],
    params: { n: 7 },
  });
  expect(solo.status()).toBe(200);
  const uno = (await solo.json()) as Respuesta;
  expect(uno.columns).toEqual([{ name: "n", type: "integer" }]);
  expect(uno.rows).toEqual([[7]]);

  // A number against a text column no longer runs: the error says with what type the parameter
  // travelled, to know what to declare, and never its value.
  const contraTexto = await correr({
    text: `select id from ${ESQUEMA}.ventas where cliente = {{codigo}}`,
    parameters: [numero("codigo", false)],
    params: { codigo: 987654 },
  });
  expect(contraTexto.status()).toBe(424);
  const falla = ((await contraTexto.json()) as Falla).error.details;
  expect(falla.errorClass).toBe("syntax");
  expect(falla.typedParameters).toEqual([{ parameter: "codigo", type: "decimal" }]);
  expect(JSON.stringify(falla.sourceError)).toContain("operator does not exist");
  expect(JSON.stringify(falla)).not.toContain("987654");

  // A list goes without a type, as always: next to an integer column and next to a text one.
  const lista = {
    name: "ids",
    label: null,
    required: true,
    type: "list",
    itemType: "number",
    default: null,
    validation: { maxItems: null },
  };
  for (const columna of ["id", "id::text"]) {
    const response = await correr({
      text: `select id from ${ESQUEMA}.ventas where ${columna} in ({{ids}}) order by id`,
      parameters: [lista],
      params: { ids: [7, 8, 250] },
    });
    expect(response.status(), columna).toBe(200);
    expect(((await response.json()) as Respuesta).rows).toEqual([[7], [8], [250]]);
  }
});
