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
 * El acceso a datos por fila y columna, de punta a punta por la API (tarea 25 de F1, ADR 0032),
 * contra el Postgres de los recorridos y con el conector de Postgres de verdad. Dos personas
 * piden lo mismo y cada una recibe lo suyo. Las ventas y los documentos son inventados.
 *
 * Los atributos y la política se escriben directo en la base: sus rutas y sus pantallas llegan
 * en F4 (tarea 17). Todo lo demás va por la API, como lo haría la pantalla.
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
    // Tipos que no se comparan bien: texto de largo fijo, un entero que no cabe en un número,
    // un decimal con ceros de más, un real, y textos que solo difieren en mayúsculas o espacios.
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

  // Ana crea el dataset, escribe la consulta y la publica.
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

  // Beto entra como editor.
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

  // Sin política, todo es como antes: quien edita consultas ve todo, por los tres caminos.
  expect(await ids(await publicada(beto))).toEqual([1, 2, 3, 4]);
  expect(await ids(await suelta(beto))).toEqual([1, 2, 3, 4]);
  expect((await beto.get(`${API}/datasets/${dataset}/draft`)).status()).toBe(200);
  expect(await ids(await delBorrador(beto))).toEqual([1, 2, 3, 4]);

  // Se define el acceso: un atributo "region", Beto con el norte y Ana con el comodín; el
  // dataset filtra por región y su columna de documentos es sensible.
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

  // La versión publicada: Beto recibe el norte, con el documento vacío y marcado.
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

  // Ana, con el comodín y el permiso de su rol, recibe todo.
  const paraAna = await publicada(ana);
  const loDeAna = (await paraAna.json()) as Respuesta;
  expect(loDeAna.rows).toEqual([
    [1, "norte", 100, "DOC-9001"],
    [2, "sur", 200, "DOC-9002"],
    [3, "norte", 300, "DOC-9003"],
    [4, null, 400, "DOC-9004"],
  ]);
  expect(loDeAna.columns.some((columna) => columna.masked)).toBe(false);

  // El SQL libre ya no corre para Beto: ni una consulta suelta ni su borrador.
  for (const intento of [await suelta(beto), await delBorrador(beto)]) {
    expect(intento.status()).toBe(403);
    const falla = (await intento.json()) as Falla;
    expect(falla.error.details.reason).toBe("data_access_restricted");
    expect(JSON.stringify(falla)).not.toContain("DOC-900");
  }
  // Tampoco puede publicar otra consulta sobre la misma conexión para leer por ahí.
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
  // Ana sí corre SQL libre.
  expect(await ids(await suelta(ana))).toEqual([1, 2, 3, 4]);

  // El historial anota lo que recibió cada quien, y los rechazos. Las huellas de Ana y de Beto
  // sobre el mismo dataset son distintas: no compartirían un resultado guardado.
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
 * Lo que sumó la revisión: los casos que solo se ven con una fuente de verdad. Tipos que no se
 * comparan bien (texto de largo fijo, enteros que no caben en un número, decimales con ceros,
 * reales), nombres con mayúsculas y acentos, columnas repetidas, parámetros y bloques
 * opcionales, y un error de la fuente que repite un valor de una fila ajena. En cada caso la
 * comparación acierta o el dataset no entrega nada: nunca entrega de más.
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

  // Los atributos: Beto tiene el norte, una cuenta y una cuota; Ana, el comodín en todo.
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
  /** Ana crea un dataset, lo publica y le pone su política. Todavía sin política, corre libre. */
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

  // Texto de largo fijo: la fuente lo entrega relleno con espacios, y "norte" no es "norte   ".
  // Beto no recibe nada; no recibe de más. Ana, con el comodín, recibe todo.
  const fijo = await publicar("Zona de largo fijo", fichas("id, zona_fija"), {
    columna: "zona_fija",
    atributo: "region",
  });
  expect(await filas(beto, fijo)).toEqual([]);
  expect(await filas(ana, fijo)).toHaveLength(3);

  // Un entero que no cabe en un número viaja como texto y se compara exacto: la cuenta de al
  // lado, que solo difiere en la última cifra, no pasa.
  const cuenta = await publicar("Cuentas grandes", fichas("id, cuenta"), {
    columna: "cuenta",
    atributo: "cuentas",
  });
  expect(await filas(beto, cuenta)).toEqual([[1, "9007199254740993"]]);

  // Un decimal se compara por su valor: 10.5 es 10.50.
  const cuota = await publicar("Cuotas", fichas("id, cuota"), {
    columna: "cuota",
    atributo: "cuotas",
  });
  expect(await filas(beto, cuota)).toEqual([
    [1, "10.50"],
    [3, "10.50"],
  ]);

  // Un real no se compara con un atributo: el dataset no entrega nada, a nadie.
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

  // Un nombre con mayúscula y acento se busca tal cual, y el texto se compara exacto: ni
  // "Norte" ni "norte " son "norte".
  const conAlias = fichas('id, etiqueta as "Región"');
  const exacto = await publicar("Etiquetas", conAlias, { columna: "Región", atributo: "region" });
  expect(await filas(beto, exacto)).toEqual([[2, "norte"]]);
  // La política escrita con otro nombre no encuentra su columna: no entrega nada, a nadie.
  const otroNombre = await publicar("Etiquetas mal nombradas", conAlias, {
    columna: "region",
    atributo: "region",
  });
  for (const quien of [beto, ana]) {
    expect(await rechazo(quien, otroNombre)).toMatchObject({ problem: "column_missing" });
  }

  // Dos columnas con el mismo nombre: la fila tiene que pasar en las dos.
  const repetida = await publicar(
    "Región repetida",
    `select id, region, case when id = 3 then 'sur' else region end as region
       from ${ESQUEMA}.ventas order by id`,
    { columna: "region", atributo: "region" },
  );
  expect(await filas(beto, repetida)).toEqual([[1, "norte", "norte"]]);

  // Un parámetro o un bloque opcional no ensanchan el alcance, tampoco con comillas adentro.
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

  // Un error de la fuente que repite un valor de una fila: convertir el documento a número.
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
  // Ana, que ve toda la conexión, sí lee el mensaje de la fuente en su respuesta.
  const paraAna = await pedir(ana, rota);
  expect(paraAna.status()).toBe(424);
  expect(JSON.stringify(await paraAna.json())).toContain("DOC-900");
  // Y el SQL libre de Ana sobre esta conexión, que ya tiene políticas, tampoco lo deja guardado.
  const suelta = await ana.post(`${API}/queries/run`, {
    data: { connectionId: conexion, text: `select documento::int from ${ESQUEMA}.ventas` },
  });
  expect(suelta.status()).toBe(424);
  expect(JSON.stringify(await suelta.json())).toContain("DOC-900");
  // En el historial no queda el mensaje de la fuente para ninguna de las tres.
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
