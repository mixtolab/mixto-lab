import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import {
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  INVITADO,
  invitar,
  PROPIETARIO,
} from "./helpers";

/**
 * Data access by row and column, end to end through the API (task 25 of F1, ADR 0032), against the
 * walkthroughs' Postgres and with the real Postgres connector. Two people ask the same and each
 * receives their own. The sales and documents are made up.
 *
 * The attributes and the policy are written directly in the database: their routes and screens
 * arrive in F4 (task 17). Everything else goes through the API, as the screen would do it.
 */
const FUENTE = { nombre: "recorrido_acceso", clave: "clave-inventada-de-acceso-4417" };
const ESQUEMA = FUENTE.nombre;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select * from (values
      (1, 'norte', 100, 'DOC-9001'),
      (2, 'sur', 200, 'DOC-9002'),
      (3, 'norte', 300, 'DOC-9003'),
      (4, null, 400, 'DOC-9004')
    ) as v(id, region, total, documento)`,
    // Types that do not compare well: fixed-length text, an integer that does not fit in a number,
    // a decimal with extra zeros, a real, and texts that only differ in upper case or spaces.
    fichas: `select * from (values
      (1, 'norte'::char(8), 9007199254740993::bigint, 10.50::numeric(10,2), 1.5::float8, 'Norte'),
      (2, 'sur'::char(8), 9007199254740992::bigint, 20.00::numeric(10,2), 2.5::float8, 'norte'),
      (3, 'norte'::char(8), 7::bigint, 10.5::numeric(10,2), 3.5::float8, 'norte ')
    ) as v(id, zona_fija, cuenta, cuota, indice, etiqueta)`,
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;
const CONSULTA = `select id, region, total, documento from ${ESQUEMA}.ventas order by id`;

interface Respuesta {
  columns: { name: string; type: string; masked?: boolean }[];
  rows: unknown[][];
  truncated: boolean;
}

interface Falla {
  error: { code: string; details: Record<string, unknown> };
}

test("dos personas piden el mismo dataset y cada una recibe solo lo suyo, por cualquier camino", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con acceso");

  // Ana creates the dataset, writes the query and publishes it.
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por región" },
  });
  expect(creado.status()).toBe(201);
  const { id: dataset } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: CONSULTA,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(borrador.status()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${dataset}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);

  // Beto signs in as editor.
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const deBeto = await browser.newContext({ locale: "es-ES" });
  const paginaDeBeto = await deBeto.newPage();
  await aceptarInvitacion(paginaDeBeto, enlace, INVITADO);
  const ana = page.request;
  const beto = paginaDeBeto.request;

  const publicada = (quien: APIRequestContext) =>
    quien.post(`${API}/queries/run`, { data: { datasetId: dataset, source: "published" } });
  const suelta = (quien: APIRequestContext) =>
    quien.post(`${API}/queries/run`, { data: { connectionId: conexion, text: CONSULTA } });
  const delBorrador = (quien: APIRequestContext) =>
    quien.post(`${API}/queries/run`, { data: { datasetId: dataset, source: "draft" } });
  const ids = async (respuesta: Awaited<ReturnType<typeof publicada>>) => {
    expect(respuesta.status()).toBe(200);
    return ((await respuesta.json()) as Respuesta).rows.map((fila) => fila[0]);
  };

  // Without a policy, everything is as before: whoever edits queries sees everything, through the
  // three paths.
  expect(await ids(await publicada(beto))).toEqual([1, 2, 3, 4]);
  expect(await ids(await suelta(beto))).toEqual([1, 2, 3, 4]);
  expect((await beto.get(`${API}/datasets/${dataset}/draft`)).status()).toBe(200);
  expect(await ids(await delBorrador(beto))).toEqual([1, 2, 3, 4]);

  // Access is defined: a "region" attribute, Beto with the north and Ana with the wildcard; the
  // dataset filters by region and its documents column is sensitive.
  await withDatabase(async (db) => {
    const uno = async (consulta: ReturnType<typeof sql>) => {
      const resultado = await db.execute<{ id: string }>(consulta);
      const fila = resultado.rows[0];
      if (!fila) throw new Error("falta una fila de la instalación");
      return fila.id;
    };
    const espacio = await uno(sql`select id from workspace where slug = ${ESPACIO.direccion}`);
    const idDeAna = await uno(sql`select id from "user" where email = ${PROPIETARIO.correo}`);
    const idDeBeto = await uno(sql`select id from "user" where email = ${INVITADO.correo}`);
    const atributo = uuidv7();
    await db.execute(
      sql`insert into user_attribute (id, workspace_id, key, value_type) values (${atributo}, ${espacio}, 'region', 'text')`,
    );
    await db.execute(
      sql`insert into user_attribute_value (id, workspace_id, attribute_id, user_id, is_all, value) values
        (${uuidv7()}, ${espacio}, ${atributo}, ${idDeBeto}, false, 'norte'),
        (${uuidv7()}, ${espacio}, ${atributo}, ${idDeAna}, true, null)`,
    );
    await db.execute(
      sql`insert into dataset_row_policy (id, workspace_id, dataset_id, column_name, attribute_id, operator) values (${uuidv7()}, ${espacio}, ${dataset}, 'region', ${atributo}, 'in')`,
    );
    await db.execute(
      sql`insert into dataset_column_class (workspace_id, dataset_id, column_name, class) values (${espacio}, ${dataset}, 'documento', 'sensitive')`,
    );
  });

  // The published version: Beto receives the north, with the document empty and marked.
  const paraBeto = await publicada(beto);
  expect(paraBeto.status()).toBe(200);
  const loDeBeto = (await paraBeto.json()) as Respuesta;
  expect(loDeBeto.rows).toEqual([
    [1, "norte", 100, null],
    [3, "norte", 300, null],
  ]);
  expect(loDeBeto.truncated).toBe(false);
  expect(loDeBeto.columns).toEqual([
    { name: "id", type: "integer" },
    { name: "region", type: "text" },
    { name: "total", type: "integer" },
    { name: "documento", type: "text", masked: true },
  ]);
  expect(JSON.stringify(loDeBeto)).not.toContain("DOC-900");

  // Ana, with the wildcard and the permission of her role, receives everything.
  const paraAna = await publicada(ana);
  const loDeAna = (await paraAna.json()) as Respuesta;
  expect(loDeAna.rows).toEqual([
    [1, "norte", 100, "DOC-9001"],
    [2, "sur", 200, "DOC-9002"],
    [3, "norte", 300, "DOC-9003"],
    [4, null, 400, "DOC-9004"],
  ]);
  expect(loDeAna.columns.some((columna) => columna.masked)).toBe(false);

  // Free SQL no longer runs for Beto: neither a loose query nor their draft.
  for (const intento of [await suelta(beto), await delBorrador(beto)]) {
    expect(intento.status()).toBe(403);
    const falla = (await intento.json()) as Falla;
    expect(falla.error.details.reason).toBe("data_access_restricted");
    expect(JSON.stringify(falla)).not.toContain("DOC-900");
  }
  // Nor can they publish another query over the same connection to read through there.
  const otro = await beto.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Todas las ventas" },
  });
  const { id: rodeo } = (await otro.json()) as { id: string };
  await beto.put(`${API}/datasets/${rodeo}/draft`, {
    data: {
      query: CONSULTA,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  const publicar = await beto.post(`${API}/datasets/${rodeo}/versions`, {
    data: { publish: true },
  });
  expect(publicar.status()).toBe(403);
  expect(((await publicar.json()) as Falla).error.details.reason).toBe("data_access_restricted");
  // Ana does run free SQL.
  expect(await ids(await suelta(ana))).toEqual([1, 2, 3, 4]);

  // The history notes what each received, and the rejections. Ana's and Beto's fingerprints over
  // the same dataset are different: they would not share a saved result.
  const historial = await withDatabase(async (db) => {
    const resultado = await db.execute<{
      status: string;
      row_count: number | null;
      error_code: string | null;
      params_hash: string | null;
    }>(
      sql`select status, row_count, error_code, params_hash from query_run where dataset_id = ${dataset} order by created_at, id`,
    );
    return resultado.rows;
  });
  expect(historial.map((fila) => [fila.status, fila.row_count, fila.error_code])).toEqual([
    ["succeeded", 4, null],
    ["succeeded", 4, null],
    ["succeeded", 2, null],
    ["succeeded", 4, null],
    ["failed", null, "forbidden"],
  ]);
  expect(historial[2]?.params_hash).not.toBe(historial[3]?.params_hash);
  expect(historial[0]?.params_hash).not.toBe(historial[2]?.params_hash);

  await deBeto.close();
});

/**
 * What the review added: the cases that are only seen with a real source. Types that do not compare
 * well (fixed-length text, integers that do not fit in a number, decimals with zeros, reals), names
 * with upper case and accents, repeated columns, parameters and optional blocks, and a source error
 * that repeats a value of another's row. In each case the comparison is right or the dataset
 * delivers nothing: it never delivers too much.
 */
test("con tipos, nombres y errores de una fuente de verdad, nadie recibe de más", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fichas con acceso");
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const deBeto = await browser.newContext({ locale: "es-ES" });
  const paginaDeBeto = await deBeto.newPage();
  await aceptarInvitacion(paginaDeBeto, enlace, INVITADO);
  const ana = page.request;
  const beto = paginaDeBeto.request;

  // The attributes: Beto has the north, an account and a quota; Ana, the wildcard in everything.
  const acceso = await withDatabase(async (db) => {
    const uno = async (consulta: ReturnType<typeof sql>) => {
      const fila = (await db.execute<{ id: string }>(consulta)).rows[0];
      if (!fila) throw new Error("falta una fila de la instalación");
      return fila.id;
    };
    const espacio = await uno(sql`select id from workspace where slug = ${ESPACIO.direccion}`);
    const idDeAna = await uno(sql`select id from "user" where email = ${PROPIETARIO.correo}`);
    const idDeBeto = await uno(sql`select id from "user" where email = ${INVITADO.correo}`);
    const atributos = { region: uuidv7(), cuentas: uuidv7(), cuotas: uuidv7() };
    await db.execute(
      sql`insert into user_attribute (id, workspace_id, key, value_type) values
        (${atributos.region}, ${espacio}, 'region', 'text'),
        (${atributos.cuentas}, ${espacio}, 'cuentas', 'number'),
        (${atributos.cuotas}, ${espacio}, 'cuotas', 'number')`,
    );
    for (const [atributo, valor] of [
      [atributos.region, "norte"],
      [atributos.cuentas, "9007199254740993"],
      [atributos.cuotas, "10.5"],
    ] as const) {
      await db.execute(
        sql`insert into user_attribute_value (id, workspace_id, attribute_id, user_id, is_all, value) values
          (${uuidv7()}, ${espacio}, ${atributo}, ${idDeBeto}, false, ${valor}),
          (${uuidv7()}, ${espacio}, ${atributo}, ${idDeAna}, true, null)`,
      );
    }
    return { espacio, atributos };
  });

  type Parametro = Record<string, unknown>;
  /**
   * Ana creates a dataset, publishes it and sets its policy. Still without a policy, it runs free.
   */
  async function publicar(
    nombre: string,
    consulta: string,
    politica: { columna: string; atributo: keyof typeof acceso.atributos },
    parametros: Parametro[] = [],
    sensibles: string[] = [],
  ): Promise<string> {
    const creado = await ana.post(`${API}/datasets`, {
      data: { connectionId: conexion, name: nombre },
    });
    expect(creado.status()).toBe(201);
    const { id } = (await creado.json()) as { id: string };
    const borrador = await ana.put(`${API}/datasets/${id}/draft`, {
      data: {
        query: consulta,
        definition: { parameters: parametros, columns: [], references: [], summaryOf: null },
        expectedRevision: 1,
      },
    });
    expect(borrador.status()).toBe(200);
    const version = await ana.post(`${API}/datasets/${id}/versions`, { data: { publish: true } });
    expect(version.status()).toBe(201);
    await withDatabase(async (db) => {
      await db.execute(
        sql`insert into dataset_row_policy (id, workspace_id, dataset_id, column_name, attribute_id, operator)
          values (${uuidv7()}, ${acceso.espacio}, ${id}, ${politica.columna}, ${acceso.atributos[politica.atributo]}, 'in')`,
      );
      for (const columna of sensibles) {
        await db.execute(
          sql`insert into dataset_column_class (workspace_id, dataset_id, column_name, class)
            values (${acceso.espacio}, ${id}, ${columna}, 'sensitive')`,
        );
      }
    });
    return id;
  }
  const pedir = (quien: APIRequestContext, dataset: string, params: Parametro = {}) =>
    quien.post(`${API}/queries/run`, { data: { datasetId: dataset, source: "published", params } });
  const filas = async (quien: APIRequestContext, dataset: string, params: Parametro = {}) => {
    const respuesta = await pedir(quien, dataset, params);
    expect(respuesta.status()).toBe(200);
    return ((await respuesta.json()) as Respuesta).rows;
  };
  const rechazo = async (quien: APIRequestContext, dataset: string) => {
    const respuesta = await pedir(quien, dataset);
    expect(respuesta.status()).toBe(409);
    return ((await respuesta.json()) as Falla).error.details;
  };
  const fichas = (columnas: string) => `select ${columnas} from ${ESQUEMA}.fichas order by id`;

  // Fixed-length text: the source delivers it padded with spaces, and "norte" is not "norte ". Beto
  // receives nothing; they do not receive too much. Ana, with the wildcard, receives everything.
  const fijo = await publicar("Zona de largo fijo", fichas("id, zona_fija"), {
    columna: "zona_fija",
    atributo: "region",
  });
  expect(await filas(beto, fijo)).toEqual([]);
  expect(await filas(ana, fijo)).toHaveLength(3);

  // An integer that does not fit in a number travels as text and is compared exactly: the next-door
  // account, which only differs in the last digit, does not pass.
  const cuenta = await publicar("Cuentas grandes", fichas("id, cuenta"), {
    columna: "cuenta",
    atributo: "cuentas",
  });
  expect(await filas(beto, cuenta)).toEqual([[1, "9007199254740993"]]);

  // A decimal is compared by its value: 10.5 is 10.50.
  const cuota = await publicar("Cuotas", fichas("id, cuota"), {
    columna: "cuota",
    atributo: "cuotas",
  });
  expect(await filas(beto, cuota)).toEqual([
    [1, "10.50"],
    [3, "10.50"],
  ]);

  // A real is not compared with an attribute: the dataset delivers nothing, to anyone.
  const real = await publicar("Índices", fichas("id, indice"), {
    columna: "indice",
    atributo: "cuotas",
  });
  for (const quien of [beto, ana]) {
    expect(await rechazo(quien, real)).toMatchObject({
      reason: "access_policy_not_applicable",
      problem: "column_type",
    });
  }

  // A name with upper case and accent is looked up as is, and the text is compared exactly: neither
  // "Norte" nor "norte " is "norte".
  const conAlias = fichas('id, etiqueta as "Región"');
  const exacto = await publicar("Etiquetas", conAlias, { columna: "Región", atributo: "region" });
  expect(await filas(beto, exacto)).toEqual([[2, "norte"]]);
  // The policy written with another name does not find its column: it delivers nothing, to anyone.
  const otroNombre = await publicar("Etiquetas mal nombradas", conAlias, {
    columna: "region",
    atributo: "region",
  });
  for (const quien of [beto, ana]) {
    expect(await rechazo(quien, otroNombre)).toMatchObject({ problem: "column_missing" });
  }

  // Two columns with the same name: the row has to pass in both.
  const repetida = await publicar(
    "Región repetida",
    `select id, region, case when id = 3 then 'sur' else region end as region
       from ${ESQUEMA}.ventas order by id`,
    { columna: "region", atributo: "region" },
  );
  expect(await filas(beto, repetida)).toEqual([[1, "norte", "norte"]]);

  // A parameter or an optional block do not widen the scope, not even with quotes inside.
  const conFiltro = await publicar(
    "Ventas con filtro",
    `select id, region, total, documento from ${ESQUEMA}.ventas
      where true [[ and region = {{region}} ]] [[ and total >= {{minimo}} ]] order by id`,
    { columna: "region", atributo: "region" },
    [
      {
        name: "region",
        label: null,
        required: false,
        type: "text",
        default: null,
        validation: { minLength: null, maxLength: null },
      },
      {
        name: "minimo",
        label: null,
        required: false,
        type: "number",
        default: null,
        validation: { min: null, max: null, integer: true },
      },
    ],
    ["documento"],
  );
  const ids = async (params: Parametro) =>
    (await filas(beto, conFiltro, params)).map((fila) => fila[0]);
  expect(await ids({})).toEqual([1, 3]);
  expect(await ids({ minimo: 200 })).toEqual([3]);
  expect(await ids({ region: "sur" })).toEqual([]);
  expect(await ids({ region: "sur' or '1'='1" })).toEqual([]);
  expect(await ids({ region: "norte" })).toEqual([1, 3]);
  expect(JSON.stringify(await filas(beto, conFiltro))).not.toContain("DOC-900");

  // A source error that repeats a value of a row: converting the document to a number.
  const rota = await publicar(
    "Documentos como número",
    `select id, region, documento::int as numero from ${ESQUEMA}.ventas order by id`,
    { columna: "region", atributo: "region" },
  );
  const paraBeto = await pedir(beto, rota);
  expect(paraBeto.status()).toBe(424);
  const loDeBeto = JSON.stringify(await paraBeto.json());
  expect(loDeBeto).toContain("source_error");
  expect(loDeBeto).not.toContain("DOC-900");
  // Ana, who sees the whole connection, does read the source message in her response.
  const paraAna = await pedir(ana, rota);
  expect(paraAna.status()).toBe(424);
  expect(JSON.stringify(await paraAna.json())).toContain("DOC-900");
  // And Ana's free SQL over this connection, which already has policies, does not leave it saved
  // either.
  const suelta = await ana.post(`${API}/queries/run`, {
    data: { connectionId: conexion, text: `select documento::int from ${ESQUEMA}.ventas` },
  });
  expect(suelta.status()).toBe(424);
  expect(JSON.stringify(await suelta.json())).toContain("DOC-900");
  // The history does not keep the source message for any of the three.
  const guardado = await withDatabase(async (db) => {
    const resultado = await db.execute<{ error_class: string | null; error: unknown }>(
      sql`select error_class, error from query_run where status = 'failed' and error_code = 'source_error' order by created_at, id`,
    );
    return resultado.rows;
  });
  expect(guardado).toHaveLength(3);
  expect(JSON.stringify(guardado)).not.toContain("DOC-900");
  for (const fila of guardado) expect(fila.error).not.toHaveProperty("sourceMessage");

  await deBeto.close();
});
