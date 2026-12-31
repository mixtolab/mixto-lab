import { plainColumn } from "@mixto/core";
import { resetInstallation } from "./db";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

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

  // Ana opens the dataset and goes to the access tab.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await page.getByRole("tab", { name: "Acceso" }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("heading", { name: "Quién recibe cada columna" })).toBeVisible();
  await expect(
    panel.getByText("Estas son las columnas de la versión 1, la publicada."),
  ).toBeVisible();
  const clases = panel.getByRole("list", { name: "Columnas y su clase" });
  await expect(clases.getByRole("listitem")).toHaveCount(4);
  const guardar = panel.getByRole("button", { name: "Guardar clases" });
  await expect(guardar).toBeDisabled();

  // Marks the documents column as sensitive. It is the first protection of the connection: the
  // screen warns of it, with the other dataset that stays open, before saving anything.
  await panel.getByLabel("Clase de documento").selectOption({ label: "Sensible" });
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();
  await guardar.click();
  const aviso = panel.getByRole("alertdialog", { name: "Antes de guardar" });
  await expect(aviso).toContainText(
    "Esta es la primera protección de la conexión «Ventas con clases»",
  );
  await expect(aviso).toContainText("Tú tienes el permiso de ver datos sensibles");
  await expect(aviso).toContainText("Otro dataset publicado de esta conexión sigue sin protección");
  await expect(aviso.getByRole("link", { name: "Resumen de ventas" })).toBeVisible();
  // Nothing has been saved yet.
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);
  await aviso.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("sensitive");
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

  // Beto does not see the tab and cannot read or change the classes through the route.
  await paginaDeBeto.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await expect(paginaDeBeto.getByRole("tab", { name: "Columnas" })).toBeVisible();
  await expect(paginaDeBeto.getByRole("tab", { name: "Acceso" })).toHaveCount(0);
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
  await page.getByRole("tab", { name: "Acceso" }).click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("sensitive");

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
  await panel.getByLabel("Clase de documento").selectOption({ label: "Normal" });
  await guardar.click();
  await expect(panel.getByText("Otra persona cambió el acceso de este dataset")).toBeVisible();
  // What the other person saved applies: the documents stay empty and the total no longer arrives.
  const conLoDeAfuera = await publicada(beto);
  expect(documentos(conLoDeAfuera)).toEqual([null, null, null]);
  expect(conLoDeAfuera.columns.map((columna) => columna.name)).toEqual([
    "id",
    "region",
    "documento",
  ]);
  await panel.getByRole("button", { name: "Cargar lo guardado" }).click();
  await expect(panel.getByLabel("Clase de total")).toHaveValue("hidden");
  // What Ana had chosen is still on screen, over what the other person saved.
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");

  // Unmarks both and saves: there is nothing to confirm, and Beto receives the documents again.
  await panel.getByLabel("Clase de total").selectOption({ label: "Normal" });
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
  await panel.getByLabel("Clase de sueldo").selectOption({ label: "Oculta" });
  await guardar.click();
  const otroAviso = panel.getByRole("alertdialog", { name: "Antes de guardar" });
  await expect(otroAviso).toContainText(
    "No se pudo confirmar que la versión publicada traiga la columna sueldo con ese nombre",
  );
  await otroAviso.getByRole("button", { name: "Volver" }).click();
  await expect(panel.getByRole("alertdialog")).toHaveCount(0);
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(panel.getByLabel("Clase de sueldo")).toHaveCount(0);
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // The three changes that got in (marking, the outside one and unmarking) were left in the audit.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(
    filas.filter({ hasText: /^Política de acceso de un dataset cambiada$/ }),
  ).toHaveCount(3);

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
  const openAccess = async () => {
    await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
    await page.getByRole("tab", { name: "Acceso" }).click();
  };
  const panel = page.getByRole("tabpanel");
  const confirm = panel.getByRole("button", { name: "Es la misma columna" });

  await publish(`select documento as column_1, total from ${ESQUEMA}.ventas order by total`);
  await openAccess();
  await panel.getByLabel("Clase de column_1").selectOption({ label: "Oculta" });
  await panel.getByRole("button", { name: "Guardar clases" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect((await read()).status()).toBe(200);

  // Another query: in that place there could now be another column. Nothing comes out.
  await publish(`select region as column_1, total from ${ESQUEMA}.ventas order by total`);
  const refused = await read();
  expect(refused.status()).toBe(409);
  expect(await refused.text()).not.toContain("DOC-900");

  // The screen says it. What is chosen and not saved stays when confirming.
  await openAccess();
  await expect(panel.getByText("cambió después de proteger column_1")).toBeVisible();
  await panel.getByLabel("Clase de total").selectOption({ label: "Sensible" });
  await confirm.click();
  await expect(panel.getByText("Confirmado: el dataset vuelve a entregar datos.")).toBeVisible();
  await expect(panel.getByText("Guardado.")).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  await expect(panel.getByLabel("Clase de total")).toHaveValue("sensitive");
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();
  const again = (await (await read()).json()) as Respuesta;
  expect(again.columns.map((column) => column.name)).toEqual(["total"]);
});

test("quien va a «Acceso» mientras la consulta corre se queda ahí; quien ejecuta desde «Acceso» sin moverse pasa a Resultados", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const pestana = (nombre: string) => page.getByRole("tab", { name: nombre });
  const elegida = (nombre: string) =>
    expect(pestana(nombre)).toHaveAttribute("aria-selected", "true");
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  const panel = page.getByRole("tabpanel");

  // From «Acceso», without choosing another tab, running leads to Results as from any other.
  await pestana("Acceso").click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");
  await ejecutar.click();
  await expect(page.getByRole("cell", { name: "DOC-9001" })).toBeVisible();
  await elegida("Resultados");

  // The queries that follow are held: the person chooses a tab with the query already on its way,
  // and only then is it released.
  const retenidas: (() => void)[] = [];
  await page.route(
    (url) => url.pathname === `${API}/queries/run`,
    async (route) => {
      await new Promise<void>((resolver) => {
        retenidas.push(resolver);
      });
      await route.continue();
    },
  );
  const consultaEnCamino = () => expect.poll(() => retenidas.length).toBe(1);
  const soltar = () => retenidas.shift()?.();

  // With the mouse: goes to «Acceso» while the query runs and stays there, with its tab.
  await ejecutar.click();
  await consultaEnCamino();
  await pestana("Acceso").click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");
  soltar();
  // The button goes back to «Ejecutar» when the run has finished completely.
  await expect(ejecutar).toBeEnabled();
  await elegida("Acceso");
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");

  // With the keyboard: from Columns, the arrow leads to «Acceso», and that is respected too.
  await pestana("Columnas").click();
  await ejecutar.click();
  await consultaEnCamino();
  await pestana("Columnas").press("ArrowRight");
  await elegida("Acceso");
  soltar();
  await expect(ejecutar).toBeEnabled();
  await elegida("Acceso");
  await expect(panel.getByRole("heading", { name: "Quién recibe cada columna" })).toBeVisible();
});

test("lo elegido sin guardar en «Acceso» sigue ahí al cambiar de pestaña o ejecutar, se ve desde las demás y la app avisa antes de salir", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const pestana = (nombre: string) => page.getByRole("tab", { name: nombre });
  const acceso = pestana("Acceso");
  const panel = page.getByRole("tabpanel");
  const clase = panel.getByLabel("Clase de documento");
  const guardadas = async () => {
    const ficha = await page.request.get(`${API}/datasets/${dataset}/access`);
    return ((await ficha.json()) as { columns: unknown[] }).columns;
  };

  // Chooses a class and does not save. The tab and the header say so, which is where the editor
  // says what is left to save.
  const enCabecera = page.getByText("Clases de columna sin guardar");
  await acceso.click();
  await expect(acceso).not.toContainText("sin guardar");
  await expect(enCabecera).toHaveCount(0);
  await clase.selectOption({ label: "Sensible" });
  await expect(acceso).toContainText("sin guardar");
  await expect(enCabecera).toBeVisible();
  // The query draft did not change: its status keeps saying its own.
  await expect(page.getByTestId("draft-state")).toHaveText("Borrador guardado");

  // Goes to another tab: «Acceso» keeps saying there is something unsaved, and on coming back it is
  // there.
  await pestana("Columnas").click();
  await expect(acceso).toContainText("sin guardar");
  await expect(enCabecera).toBeVisible();
  await acceso.click();
  await expect(clase).toHaveValue("sensitive");
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();

  // Runs without moving from «Acceso»: the editor takes them to Results and what was chosen is not
  // lost.
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(pestana("Resultados")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("cell", { name: "DOC-9001" })).toBeVisible();
  await expect(acceso).toContainText("sin guardar");
  await acceso.click();
  await expect(clase).toHaveValue("sensitive");
  // None of this saved anything.
  expect(await guardadas()).toEqual([]);

  // A link of the app asks before leaving, also from another tab; if one says no, everything goes
  // on.
  await pestana("Resultados").click();
  let pregunta = "";
  page.once("dialog", (dialogo) => {
    pregunta = dialogo.message();
    void dialogo.dismiss();
  });
  await page.getByRole("link", { name: "Todos los datasets" }).click();
  expect(pregunta).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(new RegExp(`/datasets/${dataset}$`));
  await acceso.click();
  await expect(clase).toHaveValue("sensitive");

  // Discarding leaves it as saved: the tab stops warning and leaving no longer asks.
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(clase).toHaveValue("normal");
  await expect(acceso).not.toContainText("sin guardar");
  await expect(enCabecera).toHaveCount(0);
  await clase.selectOption({ label: "Oculta" });
  await expect(acceso).toContainText("sin guardar");

  // On reload, the browser asks; whoever accepts loses what was chosen, which was not saved.
  let aviso = "";
  page.once("dialog", (dialogo) => {
    aviso = dialogo.type();
    void dialogo.accept();
  });
  await page.reload();
  expect(aviso).toBe("beforeunload");
  await expect(acceso).not.toContainText("sin guardar");
  await acceso.click();
  await expect(clase).toHaveValue("normal");
  expect(await guardadas()).toEqual([]);

  // Saving removes the tab's warning, and leaving does not ask.
  await clase.selectOption({ label: "Sensible" });
  await panel.getByRole("button", { name: "Guardar clases" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(acceso).not.toContainText("sin guardar");
  await expect(enCabecera).toHaveCount(0);
  expect(await guardadas()).toEqual([{ column: "documento", class: "sensitive" }]);
  let preguntas = 0;
  page.on("dialog", (dialogo) => {
    preguntas += 1;
    void dialogo.accept();
  });
  await page.getByRole("link", { name: "Todos los datasets" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}/datasets`);
  expect(preguntas).toBe(0);
});

test("un guardado que sigue en camino al salir de «Acceso» termina igual, y una lectura anterior no lo pisa", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con clases");
  const dataset = await publicarDataset(page.request, conexion, "Ventas con documento");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const pestana = (nombre: string) => page.getByRole("tab", { name: nombre });
  const acceso = pestana("Acceso");
  const panel = page.getByRole("tabpanel");
  const clase = panel.getByLabel("Clase de documento");

  await acceso.click();
  await clase.selectOption({ label: "Sensible" });

  // From here the save and the tab's reads are held. Each read is fetched from the server on being
  // asked and delivered on being released: that way a read made before the save can arrive after
  // it.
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

  await panel.getByRole("button", { name: "Guardar clases" }).click();
  await panel.getByRole("button", { name: "Guardar igual" }).click();
  await expect.poll(() => guardados.length).toBe(1);
  await expect(panel.getByRole("button", { name: "Guardando…" })).toBeDisabled();

  // Leaves the tab with the save on its way and comes back: it is still saving, and asks for the
  // tab's content.
  await pestana("Columnas").click();
  await expect(acceso).toContainText("sin guardar");
  await acceso.click();
  await expect.poll(() => lecturas.length).toBe(1);
  await expect(panel.getByText("Cargando el acceso…")).toBeVisible();

  // The save finishes: the tab stops warning although the screen is still waiting for the content.
  guardados.shift()?.();
  await expect(acceso).not.toContainText("sin guardar");

  // The read arrives, which left the server before the save and says «normal». It does not
  // overwrite what was saved: the screen shows the column as sensitive and with nothing pending.
  lecturas.shift()?.();
  await expect(clase).toHaveValue("sensitive");
  await expect(clase).toBeEnabled();
  await expect(panel.getByText("sin guardar")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Guardar clases" })).toBeDisabled();
  await page.unroute((url) => url.pathname === `${API}/datasets/${dataset}/access`);
  const ficha = await page.request.get(`${API}/datasets/${dataset}/access`);
  expect(((await ficha.json()) as { columns: unknown[] }).columns).toEqual([
    { column: "documento", class: "sensitive" },
  ]);
});
