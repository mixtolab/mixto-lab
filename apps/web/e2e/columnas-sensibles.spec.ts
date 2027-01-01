import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { DATA } from "./data-place";
import { resetInstallation } from "./db";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";
import { chooseColumn, openAccess, openPanel, showQuery } from "./table";

/**
 * Marking and unmarking a column as sensitive from the screen (ADR 0273), against the walkthroughs'
 * Postgres. Ana administers access and does everything in the browser; Beto is an editor and asks
 * for the published version through the API, as a page asks for it. The sales and documents are
 * made up.
 */
const FUENTE = { nombre: "recorrido_clases", clave: "clave-inventada-de-clases-5521" };
const ESQUEMA = FUENTE.nombre;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select * from (values
      (1, 'norte', 100, 'DOC-9001'),
      (2, 'sur', 200, 'DOC-9002'),
      (3, 'centro', 300, 'DOC-9003')
    ) as v(id, region, total, documento)`,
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
const COLUMNAS = [
  plainColumn("id", "integer"),
  plainColumn("region", "text"),
  plainColumn("total", "integer"),
  plainColumn("documento", "text"),
];

interface Respuesta {
  columns: { name: string; type: string; masked?: boolean }[];
  rows: unknown[][];
}

/** Creates a dataset through the API and publishes its first version, with its columns saved. */
async function publicarDataset(
  quien: APIRequestContext,
  conexion: string,
  nombre: string,
): Promise<string> {
  const creado = await quien.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await quien.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: CONSULTA,
      definition: { parameters: [], columns: COLUMNAS, references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(borrador.status()).toBe(200);
  const version = await quien.post(`${API}/datasets/${id}/versions`, { data: { publish: true } });
  expect(version.status()).toBe(201);
  return id;
}

test("quien administra el acceso marca una columna como sensible y la desmarca", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await publicarDataset(page.request, conexion, "Resumen de ventas");

  // Beto signs in as editor: does not administer access or see sensitive data.
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const deBeto = await browser.newContext({ locale: "es-ES" });
  const paginaDeBeto = await deBeto.newPage();
  await aceptarInvitacion(paginaDeBeto, enlace, INVITADO);
  const beto = paginaDeBeto.request;
  const publicada = async (quien: APIRequestContext) => {
    const respuesta = await quien.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source: "published" },
    });
    expect(respuesta.status()).toBe(200);
    return (await respuesta.json()) as Respuesta;
  };
  // By name and not by place: a hidden column shifts those that come after.
  const documentos = (respuesta: Respuesta) => {
    const lugar = respuesta.columns.findIndex((columna) => columna.name === "documento");
    expect(lugar).toBeGreaterThanOrEqual(0);
    return respuesta.rows.map((fila) => fila[lugar]);
  };

  // Before anything is marked, Beto receives the documents.
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // Ana opens the table and, from one of its columns, goes to who sees each one.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const panel = await openAccess(page, "documento");
  const clases = panel.getByRole("list", { name: "Columnas y quién las ve" });
  await expect(clases.getByRole("listitem")).toHaveCount(4);
  const guardar = panel.getByRole("button", { name: "Guardar quién la ve" });
  await expect(guardar).toBeDisabled();

  // Marks the documents column as sensitive. It is the first protection of the connection: the
  // screen warns of it, with the other dataset that stays open, before saving anything.
  await panel.getByLabel("Quién ve documento").selectOption({ label: "Quien tiene permiso" });
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();
  await guardar.click();
  const aviso = panel.getByRole("alertdialog", { name: "Antes de guardar" });
  await expect(aviso).toContainText(
    "Esta es la primera protección de la conexión «Ventas con clases»",
  );
  await expect(aviso).toContainText("Tú tienes el permiso de ver datos sensibles");
  await expect(aviso).toContainText("Otra tabla publicada de esta conexión sigue sin protección");
  await expect(aviso.getByRole("link", { name: "Resumen de ventas" })).toBeVisible();
  // Nothing has been saved yet.
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);
  await aviso.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(panel.getByLabel("Quién ve documento")).toHaveValue("sensitive");
  await expect(
    panel.getByText("La conexión «Ventas con clases» tiene datos protegidos"),
  ).toBeVisible();

  // From the next query on, the column reaches Beto empty and marked; Ana, with values.
  const paraBeto = await publicada(beto);
  expect(paraBeto.columns[3]).toMatchObject({ name: "documento", masked: true });
  expect(documentos(paraBeto)).toEqual([null, null, null]);
  expect(paraBeto.rows.map((fila) => fila[0])).toEqual([1, 2, 3]);
  expect(JSON.stringify(paraBeto)).not.toContain("DOC-900");
  expect(documentos(await publicada(page.request))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // Beto does not see who sees each column and cannot read or change it through the route.
  await paginaDeBeto.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const suya = await chooseColumn(paginaDeBeto, "documento");
  await expect(suya.getByRole("button", { name: /^Se ve como/ })).toBeVisible();
  await expect(suya.getByRole("button", { name: /^La ve/ })).toHaveCount(0);
  expect((await beto.get(`${API}/datasets/${dataset}/access`)).status()).toBe(403);
  const ficha = (await (await page.request.get(`${API}/datasets/${dataset}/access`)).json()) as {
    revision: string;
  };
  const intento = await beto.patch(`${API}/datasets/${dataset}/access`, {
    data: { expectedRevision: ficha.revision, columns: [] },
  });
  expect(intento.status()).toBe(403);

  // On reload, the screen shows what is saved.
  await page.reload();
  await openAccess(page, "documento");
  await expect(panel.getByLabel("Quién ve documento")).toHaveValue("sensitive");

  // Another person changes the access while Ana has the screen open (here, Ana herself through the
  // API): her save does not get in or overwrite that change, and the screen asks her to load what
  // is saved.
  const porFuera = await page.request.patch(`${API}/datasets/${dataset}/access`, {
    data: {
      expectedRevision: ficha.revision,
      columns: [
        { column: "documento", class: "sensitive" },
        { column: "total", class: "hidden" },
      ],
    },
  });
  expect(porFuera.status()).toBe(200);
  await panel.getByLabel("Quién ve documento").selectOption({ label: "Todos" });
  await guardar.click();
  await expect(panel.getByText("Otra persona cambió el acceso de esta tabla")).toBeVisible();
  // What the other person saved applies: the documents stay empty and the total no longer arrives.
  const conLoDeAfuera = await publicada(beto);
  expect(documentos(conLoDeAfuera)).toEqual([null, null, null]);
  expect(conLoDeAfuera.columns.map((columna) => columna.name)).toEqual([
    "id",
    "region",
    "documento",
  ]);
  await panel.getByRole("button", { name: "Cargar lo guardado" }).click();
  await expect(panel.getByLabel("Quién ve total")).toHaveValue("hidden");
  // What Ana had chosen is still on screen, over what the other person saved.
  await expect(panel.getByLabel("Quién ve documento")).toHaveValue("normal");

  // Unmarks both and saves: there is nothing to confirm, and Beto receives the documents again.
  await panel.getByLabel("Quién ve total").selectOption({ label: "Todos" });
  await guardar.click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(panel.getByRole("alertdialog")).toHaveCount(0);
  await expect(panel.getByText("tiene datos protegidos")).toHaveCount(0);
  const alFinal = await publicada(beto);
  expect(documentos(alFinal)).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);
  expect(alFinal.columns.some((columna) => columna.masked)).toBe(false);
  expect(alFinal.columns.map((columna) => columna.name)).toEqual([
    "id",
    "region",
    "total",
    "documento",
  ]);

  // A column added by its name that the published version does not bring: warns of what it would
  // cause, and one can go back without saving.
  await panel.getByLabel("Agregar una columna por su nombre").fill("  sueldo ");
  await panel.getByRole("button", { name: "Agregar", exact: true }).click();
  await panel.getByLabel("Quién ve sueldo").selectOption({ label: "Nadie" });
  await guardar.click();
  const otroAviso = panel.getByRole("alertdialog", { name: "Antes de guardar" });
  await expect(otroAviso).toContainText(
    "No se pudo confirmar que la versión publicada traiga la columna sueldo con ese nombre",
  );
  await otroAviso.getByRole("button", { name: "Volver" }).click();
  await expect(panel.getByRole("alertdialog")).toHaveCount(0);
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(panel.getByLabel("Quién ve sueldo")).toHaveCount(0);
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // The three changes that got in (marking, the outside one and unmarking) were left in the audit.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Política de acceso de una tabla cambiada$/ })).toHaveCount(
    3,
  );

  await deBeto.close();
});

test("a column known by its place is blocked when the query changes, until someone confirms it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  const publish = async (query: string) => {
    const draft = (await (await page.request.get(`${API}/datasets/${dataset}/draft`)).json()) as {
      revision: number;
    };
    const columns = [plainColumn("column_1", "text"), plainColumn("total", "integer")];
    const saved = await page.request.put(`${API}/datasets/${dataset}/draft`, {
      data: {
        query,
        definition: { parameters: [], columns, references: [], summaryOf: null },
        expectedRevision: draft.revision,
      },
    });
    expect(saved.status()).toBe(200);
    const version = await page.request.post(`${API}/datasets/${dataset}/versions`, {
      data: { publish: true },
    });
    expect(version.status()).toBe(201);
  };
  const read = () =>
    page.request.post(`${API}/queries/run`, { data: { datasetId: dataset, source: "published" } });
  const goTo = () => page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);

  await publish(`select documento as column_1, total from ${ESQUEMA}.ventas order by total`);
  await goTo();
  const panel = await openAccess(page, "column_1");
  const confirm = panel.getByRole("button", { name: "Es la misma columna" });
  await panel.getByLabel("Quién ve column_1").selectOption({ label: "Nadie" });
  await panel.getByRole("button", { name: "Guardar quién la ve" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect((await read()).status()).toBe(200);

  // Another query: in that place there could now be another column. Nothing comes out.
  await publish(`select region as column_1, total from ${ESQUEMA}.ventas order by total`);
  const refused = await read();
  expect(refused.status()).toBe(409);
  expect(await refused.text()).not.toContain("DOC-900");

  // The screen says it, and without rows there is still a way to put it right. What is chosen and not
  // saved stays when confirming.
  await goTo();
  await page.getByRole("button", { name: "Ver quién ve cada columna" }).click();
  await expect(panel.getByText("cambió después de proteger column_1")).toBeVisible();
  await panel.getByLabel("Quién ve total").selectOption({ label: "Quien tiene permiso" });
  await confirm.click();
  await expect(panel.getByText("Confirmado: la tabla vuelve a entregar datos.")).toBeVisible();
  await expect(panel.getByText("Guardado.")).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  await expect(panel.getByLabel("Quién ve total")).toHaveValue("sensitive");
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();
  await page.getByRole("button", { name: "Leer las filas" }).click();
  await expect(page.getByRole("columnheader").filter({ hasText: "total" })).toBeVisible();
  const again = (await (await read()).json()) as Respuesta;
  expect(again.columns.map((column) => column.name)).toEqual(["total"]);
});

test("quién ve una columna, elegido y sin guardar, sigue ahí al abrir otra cosa o leer las filas; la app lo dice y avisa antes de salir", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const estado = page.getByTestId("draft-state");
  const guardadas = async () => {
    const ficha = await page.request.get(`${API}/datasets/${dataset}/access`);
    return ((await ficha.json()) as { columns: unknown[] }).columns;
  };

  // Chooses who sees it and does not save: the bar says it, which is where what is left to save is
  // said, and so does the line of the column.
  const panel = await openAccess(page, "documento");
  const clase = panel.getByLabel("Quién ve documento");
  await expect(estado).toHaveText("Guardado");
  await clase.selectOption({ label: "Quien tiene permiso" });
  await expect(estado).toHaveText("Sin guardar en «Quién ve cada columna»");
  await expect(page.getByRole("button", { name: "La ve quien tiene permiso" })).toBeVisible();

  // Opens something else: the bar keeps saying it, and touching it goes back to what was chosen.
  await openPanel(page, "history");
  await expect(estado).toHaveText("Sin guardar en «Quién ve cada columna»");
  await estado.getByRole("button").click();
  await expect(clase).toHaveValue("sensitive");
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();

  // Reads the published rows again: nothing of what was chosen is lost, nor was it saved.
  await showQuery(page);
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Ejecutar", exact: true })).toBeEnabled();
  await expect(page.getByRole("cell", { name: "DOC-9001" })).toBeVisible();
  await expect(clase).toHaveValue("sensitive");
  expect(await guardadas()).toEqual([]);

  // A link of the app asks before leaving; if one says no, everything goes on.
  let pregunta = "";
  page.once("dialog", (dialogo) => {
    pregunta = dialogo.message();
    void dialogo.dismiss();
  });
  await page.getByRole("link", { name: es.nav.data, exact: true }).last().click();
  expect(pregunta).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(new RegExp(`/datasets/${dataset}$`));
  await expect(clase).toHaveValue("sensitive");

  // Discarding leaves it as saved: nothing is left to warn of.
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(clase).toHaveValue("normal");
  await expect(estado).toHaveText("Guardado");
  await clase.selectOption({ label: "Nadie" });
  await expect(estado).toHaveText("Sin guardar en «Quién ve cada columna»");

  // On reload, the browser asks; whoever accepts loses what was chosen, which was not saved.
  let aviso = "";
  page.once("dialog", (dialogo) => {
    aviso = dialogo.type();
    void dialogo.accept();
  });
  await page.reload();
  expect(aviso).toBe("beforeunload");
  await expect(estado).toHaveText("Guardado");
  await openAccess(page, "documento");
  await expect(clase).toHaveValue("normal");
  expect(await guardadas()).toEqual([]);

  // Saving removes the warning, and leaving does not ask.
  await clase.selectOption({ label: "Quien tiene permiso" });
  await panel.getByRole("button", { name: "Guardar quién la ve" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(estado).toHaveText("Guardado");
  expect(await guardadas()).toEqual([{ column: "documento", class: "sensitive" }]);
  let preguntas = 0;
  page.on("dialog", (dialogo) => {
    preguntas += 1;
    void dialogo.accept();
  });
  await page.getByRole("link", { name: es.nav.data, exact: true }).last().click();
  await page.waitForURL(`**${DATA}`);
  expect(preguntas).toBe(0);
});

test("un guardado que sigue en camino al cerrar quién ve cada columna termina igual, y una lectura anterior no lo pisa", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const estado = page.getByTestId("draft-state");
  const panel = await openAccess(page, "documento");
  const clase = panel.getByLabel("Quién ve documento");
  await clase.selectOption({ label: "Quien tiene permiso" });

  // From here the save and the reads are held. Each read is fetched from the server on being asked
  // and delivered on being released: that way a read made before the save can arrive after it.
  const guardados: (() => void)[] = [];
  const lecturas: (() => void)[] = [];
  await page.route(
    (url) => url.pathname === `${API}/datasets/${dataset}/access`,
    async (route) => {
      if (route.request().method() === "PATCH") {
        await new Promise<void>((resolver) => {
          guardados.push(resolver);
        });
        return route.continue();
      }
      const leida = await route.fetch();
      await new Promise<void>((resolver) => {
        lecturas.push(resolver);
      });
      await route.fulfill({ response: leida });
    },
  );

  await panel.getByRole("button", { name: "Guardar quién la ve" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect.poll(() => guardados.length).toBe(1);
  await expect(panel.getByRole("button", { name: "Guardando…" })).toBeDisabled();

  // Closes it with the save on its way and comes back: it is still saving, and reads it again.
  await panel.getByRole("button", { name: "Cerrar" }).click();
  await expect(estado).toHaveText("Sin guardar en «Quién ve cada columna»");
  await openAccess(page, "documento");
  await expect.poll(() => lecturas.length).toBe(1);
  await expect(panel.getByText("Cargando el acceso…")).toBeVisible();

  // The save finishes: nothing is left to warn of although what is read is still on its way.
  guardados.shift()?.();
  await expect(estado).toHaveText("Guardado");

  // The read arrives, which left the server before the save and says «normal». It does not
  // overwrite what was saved: the column is seen as protected and with nothing pending.
  lecturas.shift()?.();
  await expect(clase).toHaveValue("sensitive");
  await expect(clase).toBeEnabled();
  await expect(panel.getByText("sin guardar")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Guardar quién la ve" })).toBeDisabled();
  await page.unroute((url) => url.pathname === `${API}/datasets/${dataset}/access`);
  const ficha = await page.request.get(`${API}/datasets/${dataset}/access`);
  expect(((await ficha.json()) as { columns: unknown[] }).columns).toEqual([
    { column: "documento", class: "sensitive" },
  ]);
});
