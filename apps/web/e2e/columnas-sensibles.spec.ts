import { plainColumn } from "@mixto/core";
import { resetInstallation } from "./db";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

/**
 * Marcar y desmarcar una columna como sensible desde la pantalla (ADR 0273), contra el Postgres de
 * los recorridos. Ana administra el acceso y lo hace todo en el navegador; Beto es editor y pide
 * la versión publicada por la API, como la pide una página. Las ventas y los documentos son
 * inventados.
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

/** Crea un dataset por la API y publica su primera versión, con sus columnas guardadas. */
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

  // Beto entra como editor: no administra el acceso ni ve datos sensibles.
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
  // Por nombre y no por lugar: una columna oculta corre a las que vienen después.
  const documentos = (respuesta: Respuesta) => {
    const lugar = respuesta.columns.findIndex((columna) => columna.name === "documento");
    expect(lugar).toBeGreaterThanOrEqual(0);
    return respuesta.rows.map((fila) => fila[lugar]);
  };

  // Antes de marcar nada, Beto recibe los documentos.
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // Ana abre el dataset y va a la pestaña del acceso.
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

  // Marca la columna de documentos como sensible. Es la primera protección de la conexión: la
  // pantalla lo avisa, con el otro dataset que sigue abierto, antes de guardar nada.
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
  // Todavía no se guardó nada.
  expect(documentos(await publicada(beto))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);
  await aviso.getByRole("button", { name: "Guardar igual" }).click();
  await expect(panel.getByText("Guardado.")).toBeVisible();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("sensitive");
  await expect(
    panel.getByText("La conexión «Ventas con clases» tiene datos protegidos"),
  ).toBeVisible();

  // Desde la consulta siguiente, a Beto la columna le llega vacía y marcada; a Ana, con valores.
  const paraBeto = await publicada(beto);
  expect(paraBeto.columns[3]).toMatchObject({ name: "documento", masked: true });
  expect(documentos(paraBeto)).toEqual([null, null, null]);
  expect(paraBeto.rows.map((fila) => fila[0])).toEqual([1, 2, 3]);
  expect(JSON.stringify(paraBeto)).not.toContain("DOC-900");
  expect(documentos(await publicada(page.request))).toEqual(["DOC-9001", "DOC-9002", "DOC-9003"]);

  // Beto no ve la pestaña ni puede leer o cambiar las clases por la ruta.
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

  // Al recargar, la pantalla muestra lo guardado.
  await page.reload();
  await page.getByRole("tab", { name: "Acceso" }).click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("sensitive");

  // Otra persona cambia el acceso mientras Ana tiene la pantalla abierta (aquí, la misma Ana por
  // la API): su guardado no entra ni pisa ese cambio, y la pantalla le pide cargar lo guardado.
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
  // Rige lo que guardó la otra persona: los documentos siguen vacíos y el total ya no llega.
  const conLoDeAfuera = await publicada(beto);
  expect(documentos(conLoDeAfuera)).toEqual([null, null, null]);
  expect(conLoDeAfuera.columns.map((columna) => columna.name)).toEqual([
    "id",
    "region",
    "documento",
  ]);
  await panel.getByRole("button", { name: "Cargar lo guardado" }).click();
  await expect(panel.getByLabel("Clase de total")).toHaveValue("hidden");
  // Lo que Ana había elegido sigue en pantalla, sobre lo que guardó la otra persona.
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");

  // Desmarca las dos y guarda: no hay nada que confirmar, y Beto vuelve a recibir los documentos.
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

  // Una columna agregada por su nombre que la versión publicada no trae: avisa lo que causaría, y
  // se puede volver atrás sin guardar.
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

  // Los tres cambios que entraron (marcar, el de afuera y desmarcar) quedaron en la auditoría.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(
    filas.filter({ hasText: /^Política de acceso de un dataset cambiada$/ }),
  ).toHaveCount(3);

  await deBeto.close();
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

  // Desde «Acceso», sin elegir otra pestaña, ejecutar lleva a Resultados como desde cualquiera.
  await pestana("Acceso").click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");
  await ejecutar.click();
  await expect(page.getByRole("cell", { name: "DOC-9001" })).toBeVisible();
  await elegida("Resultados");

  // Las consultas que siguen se retienen: la persona elige pestaña con la consulta ya en camino, y
  // recién entonces se la suelta.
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

  // Con el ratón: va a «Acceso» mientras la consulta corre y ahí se queda, con su ficha.
  await ejecutar.click();
  await consultaEnCamino();
  await pestana("Acceso").click();
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");
  soltar();
  // El botón vuelve a «Ejecutar» cuando la ejecución terminó del todo.
  await expect(ejecutar).toBeEnabled();
  await elegida("Acceso");
  await expect(panel.getByLabel("Clase de documento")).toHaveValue("normal");

  // Con el teclado: desde Columnas, la flecha lleva a «Acceso», y también se respeta.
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

  // Elige una clase y no guarda. Lo dicen la pestaña y la cabecera, que es donde el editor dice
  // lo que falta guardar.
  const enCabecera = page.getByText("Clases de columna sin guardar");
  await acceso.click();
  await expect(acceso).not.toContainText("sin guardar");
  await expect(enCabecera).toHaveCount(0);
  await clase.selectOption({ label: "Sensible" });
  await expect(acceso).toContainText("sin guardar");
  await expect(enCabecera).toBeVisible();
  // El borrador de la consulta no cambió: su estado sigue diciendo lo suyo.
  await expect(page.getByTestId("draft-state")).toHaveText("Borrador guardado");

  // Se va a otra pestaña: «Acceso» sigue diciendo que hay algo sin guardar, y al volver está.
  await pestana("Columnas").click();
  await expect(acceso).toContainText("sin guardar");
  await expect(enCabecera).toBeVisible();
  await acceso.click();
  await expect(clase).toHaveValue("sensitive");
  await expect(panel.getByText("Un cambio sin guardar")).toBeVisible();

  // Ejecuta sin moverse de «Acceso»: el editor la lleva a Resultados y lo elegido no se pierde.
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(pestana("Resultados")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("cell", { name: "DOC-9001" })).toBeVisible();
  await expect(acceso).toContainText("sin guardar");
  await acceso.click();
  await expect(clase).toHaveValue("sensitive");
  // Nada de esto guardó algo.
  expect(await guardadas()).toEqual([]);

  // Un enlace de la app pregunta antes de salir, también desde otra pestaña; si se dice que no,
  // todo sigue.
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

  // Descartar lo deja como está guardado: la pestaña deja de avisar y salir ya no pregunta.
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(clase).toHaveValue("normal");
  await expect(acceso).not.toContainText("sin guardar");
  await expect(enCabecera).toHaveCount(0);
  await clase.selectOption({ label: "Oculta" });
  await expect(acceso).toContainText("sin guardar");

  // Al recargar, el navegador pregunta; quien acepta pierde lo elegido, que no estaba guardado.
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

  // Guardar quita el aviso de la pestaña, y salir no pregunta.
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

  // Desde aquí el guardado y las lecturas de la ficha se retienen. Cada lectura se trae del
  // servidor al pedirla y se entrega al soltarla: así una lectura hecha antes del guardado puede
  // llegar después de él.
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

  // Sale de la pestaña con el guardado en camino y vuelve: sigue guardando, y pide la ficha.
  await pestana("Columnas").click();
  await expect(acceso).toContainText("sin guardar");
  await acceso.click();
  await expect.poll(() => lecturas.length).toBe(1);
  await expect(panel.getByText("Cargando el acceso…")).toBeVisible();

  // El guardado termina: la pestaña deja de avisar aunque la pantalla siga esperando la ficha.
  guardados.shift()?.();
  await expect(acceso).not.toContainText("sin guardar");

  // Llega la lectura, que salió del servidor antes del guardado y dice «normal». No pisa lo
  // guardado: la pantalla muestra la columna como sensible y sin nada pendiente.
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
