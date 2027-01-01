import { uuidv7 } from "@mixto/core";
import type { Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import {
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  INVITADO,
  invitar,
  PROPIETARIO,
} from "./helpers";
import { showQuery } from "./table";

/**
 * Two screens of task 31 of F1 (ADR 0111), with the built app and the real Postgres connector. The
 * tables and sales are made up.
 *
 * - The dataset editor completes tables and columns with what the connection catalog saved.
 * - The connection sets its default cache policy on screen, and a dataset that did not choose its
 *   own inherits it: the second run comes from the cache.
 */
const FUENTE = { nombre: "recorrido_catalogo_editor", clave: "clave-inventada-de-editor-4417" };
const ESQUEMA = FUENTE.nombre;
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    pedidos:
      "select n as id, n * 10 as monto_total, 'x' as cliente from generate_series(1, 5) as n",
    clientes: "select n as id, 'c' || n as nombre from generate_series(1, 5) as n",
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });

async function nuevoDataset(page: Page, conexion: string, nombre: string): Promise<string> {
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  const { id } = (await creado.json()) as { id: string };
  return id;
}

test("el editor completa las tablas y las columnas con el catálogo de la conexión", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente del editor");
  const dataset = await nuevoDataset(page, conexion, "Con catálogo");

  // Without having read the catalog there is nothing to offer, and the editor keeps working.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await consulta(page).click();
  await page.keyboard.insertText("select * from ped");
  await expect(page.getByRole("option", { name: /pedidos/ })).toHaveCount(0);

  // The catalog is read (whoever administers the connection does it) and the editor now offers the
  // names.
  const leido = await page.request.post(`${API}/connections/${conexion}/catalog/refresh`);
  expect(leido.ok()).toBe(true);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("select * from ");
  await expect(
    page.getByRole("option", { name: new RegExp(`${ESQUEMA}\\.pedidos`) }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: new RegExp(`${ESQUEMA}\\.clientes`) }),
  ).toBeVisible();

  // Typing narrows the list, and choosing one writes its path.
  await page.keyboard.insertText("recorrido_catalogo_editor.ped");
  await expect(page.getByRole("option", { name: /clientes/ })).toHaveCount(0);
  await page.getByRole("option", { name: new RegExp(`${ESQUEMA}\\.pedidos`) }).click();
  await expect(consulta(page)).toContainText(`select * from ${ESQUEMA}.pedidos`);

  // With the table already named, the columns come from it, with its alias and all.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(`select  from ${ESQUEMA}.pedidos p`);
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < "select ".length; i += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("p.mon");
  await expect(page.getByRole("option", { name: /monto_total/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /cliente/ })).toHaveCount(0);
});

test("la conexión fija su política de caché por defecto y el dataset sin política la hereda", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente con caché");
  const dataset = await nuevoDataset(page, conexion, "Hereda de su conexión");
  await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: `select id, monto_total from ${ESQUEMA}.pedidos order by id`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  const publicada = await page.request.post(`${API}/datasets/${dataset}/versions`, {
    data: { publish: true },
  });
  expect(publicada.status()).toBe(201);
  const correr = async () => {
    const respuesta = await page.request.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source: "published" },
    });
    expect(respuesta.status()).toBe(200);
    return (await respuesta.json()) as { origin: string };
  };

  // Without a policy anywhere, the installation saves nothing.
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await expect(page.getByText(/^Rige hoy: /)).toBeVisible();
  await expect(page.getByText("en vivo (lo dice la instalación)")).toBeVisible();
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("source");

  // It is set on screen: by duration, ten minutes.
  await page.getByLabel("Se lee de nuevo").selectOption("duration");
  await page.getByLabel("Cantidad").fill("10");
  await page.getByRole("button", { name: "Guardar cada cuánto" }).click();
  await expect(page.getByText("Guardado.", { exact: true })).toBeVisible();
  await expect(page.getByText("cada 10 minutos (lo dice esta conexión)")).toBeVisible();
  const guardada = await page.request.get(`${API}/connections/${conexion}/cache`);
  expect(await guardada.json()).toMatchObject({
    own: { kind: "duration", seconds: 600 },
    effective: { source: "connection" },
  });

  // The dataset, which did not choose its own, inherits it: the second run comes from the cache.
  const heredada = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await heredada.json()).toMatchObject({ effective: { source: "connection" } });
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("cache");

  // It is removed: the installation's applies again, and the screen tells it after reloading.
  await page.getByLabel("Se lee de nuevo").selectOption("inherit");
  await page.getByRole("button", { name: "Guardar cada cuánto" }).click();
  await expect(page.getByText("en vivo (lo dice la instalación)")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Se lee de nuevo")).toHaveValue("inherit");
});

test("quien no ve toda la conexión no recibe ningún nombre del catálogo, ni por la ruta ni en el editor", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente con acceso");
  const dataset = await nuevoDataset(page, conexion, "Con política de acceso");
  await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: `select id, cliente from ${ESQUEMA}.pedidos`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(
    (
      await page.request.post(`${API}/datasets/${dataset}/versions`, { data: { publish: true } })
    ).status(),
  ).toBe(201);
  expect((await page.request.post(`${API}/connections/${conexion}/catalog/refresh`)).ok()).toBe(
    true,
  );

  // Beto signs in as editor and, without any rule, receives the names like anyone.
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const deBeto = await browser.newContext({ locale: "es-ES" });
  const paginaDeBeto = await deBeto.newPage();
  await aceptarInvitacion(paginaDeBeto, enlace, INVITADO);
  const hints = (quien: typeof page.request) =>
    quien.get(`${API}/connections/${conexion}/catalog/hints?q=pedidos`);
  const antes = await hints(paginaDeBeto.request);
  expect(antes.status()).toBe(200);
  expect(JSON.stringify(await antes.json())).toContain("pedidos");

  // A row rule is put on the connection: Beto sees only a part, Ana everything.
  await withDatabase(async (db) => {
    const uno = async (consulta: ReturnType<typeof sql>) => {
      const fila = (await db.execute<{ id: string }>(consulta)).rows[0];
      if (!fila) throw new Error("falta una fila de la instalación");
      return fila.id;
    };
    const espacio = await uno(sql`select id from workspace where slug = ${ESPACIO.direccion}`);
    const idDeAna = await uno(sql`select id from "user" where email = ${PROPIETARIO.correo}`);
    const idDeBeto = await uno(sql`select id from "user" where email = ${INVITADO.correo}`);
    const atributo = uuidv7();
    await db.execute(
      sql`insert into user_attribute (id, workspace_id, key, value_type) values (${atributo}, ${espacio}, 'cliente', 'text')`,
    );
    await db.execute(
      sql`insert into user_attribute_value (id, workspace_id, attribute_id, user_id, is_all, value) values
        (${uuidv7()}, ${espacio}, ${atributo}, ${idDeBeto}, false, 'x'),
        (${uuidv7()}, ${espacio}, ${atributo}, ${idDeAna}, true, null)`,
    );
    await db.execute(
      sql`insert into dataset_row_policy (id, workspace_id, dataset_id, column_name, attribute_id, operator) values (${uuidv7()}, ${espacio}, ${dataset}, 'cliente', ${atributo}, 'in')`,
    );
  });

  // Through the route: Beto is denied, and what he receives names no table or column.
  const negada = await hints(paginaDeBeto.request);
  expect(negada.status()).toBe(403);
  const cuerpo = await negada.text();
  expect(cuerpo).toContain("data_access_restricted");
  expect(cuerpo).not.toMatch(/pedidos|clientes|monto_total/);
  // Ana, who sees everything, is not.
  expect(JSON.stringify(await (await hints(page.request)).json())).toContain("pedidos");

  // In Beto's editor no name is offered; in Ana's, yes.
  await paginaDeBeto.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await showQuery(paginaDeBeto);
  await consulta(paginaDeBeto).click();
  await paginaDeBeto.keyboard.press("ControlOrMeta+a");
  await paginaDeBeto.keyboard.insertText("select * from ");
  await paginaDeBeto.waitForResponse(
    (r) => r.url().includes("/catalog/hints") && r.status() === 403,
  );
  await expect(paginaDeBeto.locator(".cm-tooltip-autocomplete [role=option]")).toHaveCount(0);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await showQuery(page);
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("select * from ");
  await expect(
    page.getByRole("option", { name: new RegExp(`${ESQUEMA}\\.pedidos`) }),
  ).toBeVisible();
  await deBeto.close();
});
