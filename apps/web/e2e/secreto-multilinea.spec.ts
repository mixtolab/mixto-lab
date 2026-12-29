import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A multi-line secret (a key, the file of a service account) in a connection form: it is not seen
 * while it is typed or afterwards, and it does not come back in any response, on creating or on
 * editing.
 *
 * It runs against the installation whose only connector is the test source of
 * `@mixto/connectors/testing` (`conectores-de-prueba.ts`): the Postgres connector has no multi-line
 * secret. That source repeats its secrets in everything it returns, so the connection test also
 * tries to get them out.
 */
test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url });

const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

// All made up: it opens nothing.
const CLAVE = "clave-de-una-linea-inventada-5307";
const LLAVE_DE_API = "llave-de-api-inventada-8812";
const LLAVE_UNO = [
  "-----BEGIN LLAVE DE PRUEBA-----",
  "UHJpbWVyYUxsYXZlSW52ZW50YWRhUGFyYUVsUmVjb3JyaWRvMDE",
  "UHJpbWVyYUxsYXZlSW52ZW50YWRhUGFyYUVsUmVjb3JyaWRvMDI",
  "-----END LLAVE DE PRUEBA-----",
];
const LLAVE_DOS = [
  "-----BEGIN OTRA LLAVE DE PRUEBA-----",
  "U2VndW5kYUxsYXZlSW52ZW50YWRhUGFyYUVsUmVjb3JyaWRvMDE",
  "U2VndW5kYUxsYXZlSW52ZW50YWRhUGFyYUVsUmVjb3JyaWRvMDI",
  "U2VndW5kYUxsYXZlSW52ZW50YWRhUGFyYUVsUmVjb3JyaWRvMDM",
  "-----END OTRA LLAVE DE PRUEBA-----",
];
const SECRETOS = [CLAVE, LLAVE_DE_API, ...LLAVE_UNO, ...LLAVE_DOS];
/** What is left of the second line when a message is cut in the middle of the key. */
const MEDIA_LINEA = (LLAVE_UNO[1] ?? "").slice(0, 24);
/** The length the server accepts for a secret when the connector declares no other. */
const TOPE_DEL_SECRETO = 10_000;
/** With this user, the test source rejects the credential and repeats the secrets on failing. */
const USUARIO_RECHAZADO = "rechazada";
const SERVIDOR_NUEVO = "otra.ejemplo.test";

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_TEST_CONNECTORS);
});

interface Respuesta {
  metodo: string;
  ruta: string;
  cuerpo: string;
}

/**
 * Saves each response the page received whole (documents, data and API), with its method and its
 * route. They are read once they finish arriving: one that was left halfway (a navigation cut it)
 * has no body to read, and waiting for it might never finish.
 */
function escucharRespuestas(page: Page): () => Promise<Respuesta[]> {
  const respuestas: Promise<Respuesta | null>[] = [];
  page.on("requestfinished", (pedido) => {
    respuestas.push(
      (async () => {
        const respuesta = await pedido.response();
        if (!respuesta) return null;
        // A redirect brings no body. The responses that matter are looked for at the end by their
        // route and have to bring it.
        const cuerpo = await respuesta.text().catch(() => "");
        return { metodo: pedido.method(), ruta: new URL(pedido.url()).pathname, cuerpo };
      })(),
    );
  });
  return async () => (await Promise.all(respuestas)).filter((r): r is Respuesta => r !== null);
}

/**
 * Everything there is on the screen: the text, the page HTML and the value of each control (except
 * that of a password, which is drawn masked, and that of a file, which only says its name).
 */
async function pantalla(page: Page): Promise<string> {
  return page.evaluate(() => {
    const valores = Array.from(document.querySelectorAll("input, textarea, select"))
      .filter((el) => !(el instanceof HTMLInputElement && ["password", "file"].includes(el.type)))
      .map((el) =>
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
          ? el.value
          : "",
      );
    return [document.body.textContent, document.documentElement.outerHTML, ...valores].join("\n");
  });
}

/**
 * What a person can read: the page text and the value of each control that is not a password or a
 * file. It serves for a one-line secret, which is indeed in its masked control.
 */
async function loQueSeLee(page: Page): Promise<string> {
  return page.evaluate(() => {
    const valores = Array.from(document.querySelectorAll("input, textarea, select"))
      .filter((el) => !(el instanceof HTMLInputElement && ["password", "file"].includes(el.type)))
      .map((el) =>
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
          ? el.value
          : "",
      );
    return [document.body.textContent, ...valores].join("\n");
  });
}

/** Each address the page asked for, whole: a secret does not travel in an address either. */
function escucharDirecciones(page: Page): string[] {
  const direcciones: string[] = [];
  page.on("request", (pedido) => direcciones.push(pedido.url()));
  page.on("framenavigated", (marco) => direcciones.push(marco.url()));
  return direcciones;
}

/** No line of the secret is on the screen. */
async function noEstaALaVista(page: Page, lineas: readonly string[]): Promise<void> {
  const todo = await pantalla(page);
  for (const linea of lineas) expect(todo).not.toContain(linea);
}

/** Loads the key as a person does: with the button and the file picker. */
async function cargarLlave(page: Page, lineas: readonly string[]): Promise<void> {
  const selector = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Cargar desde un archivo" }).click();
  await (await selector).setFiles({
    name: "llave.pem",
    mimeType: "application/x-pem-file",
    buffer: Buffer.from(`${lineas.join("\n")}\n`),
  });
}

/** What the list and the detail of the connection say, which do not bring the secret either. */
async function leerDeLaApi(page: Page, id: string): Promise<string[]> {
  const lista = await page.request.get(`${API}/connections`);
  const detalle = await page.request.get(`${API}/connections/${id}`);
  expect(lista.status()).toBe(200);
  expect(detalle.status()).toBe(200);
  const cuerpo = await detalle.text();
  for (const secreto of SECRETOS) {
    expect(await lista.text()).not.toContain(secreto);
    expect(cuerpo).not.toContain(secreto);
  }
  const { connection } = JSON.parse(cuerpo) as { connection: { storedSecrets: string[] } };
  return connection.storedSecrets;
}

test("un secreto de varias líneas no se ve al escribirlo ni vuelve de la API, al crear ni al editar", async ({
  page,
}) => {
  const respuestas = escucharRespuestas(page);
  const direcciones = escucharDirecciones(page);
  await completarPrimerArranque(page);

  // The only connector of this installation is the test source: the form comes out directly.
  await page.goto(`${LISTA}/new`);
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  await page.getByLabel("Nombre de la conexión").fill("Fuente con llave");
  await page.getByLabel("Servidor", { exact: true }).fill("fuente.ejemplo.test");
  await page.getByLabel("Usuario", { exact: true }).fill("ana-prueba");
  await page.getByLabel("Contraseña", { exact: true }).fill(CLAVE);

  // The key is loaded from a file and is not shown: the field says only how many lines it has.
  const llave = page.getByLabel("Llave privada", { exact: true });
  await expect(llave).toHaveText("Nada escrito.");
  // A file longer than what the field accepts is not loaded: the field says so and stays empty.
  const muyLargo = page.getByText("El archivo es más largo de lo que acepta este campo.");
  await cargarLlave(page, [LLAVE_UNO[0] ?? "", "x".repeat(TOPE_DEL_SECRETO)]);
  await expect(muyLargo).toBeVisible();
  await expect(llave).toHaveText("Nada escrito.");
  await cargarLlave(page, LLAVE_UNO);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");
  await expect(muyLargo).toHaveCount(0);
  await noEstaALaVista(page, LLAVE_UNO);
  // Once the file is read, the page does not keep it.
  const archivos = await page
    .locator('input[type="file"]')
    .evaluate((control) => (control instanceof HTMLInputElement ? control.files?.length : -1));
  expect(archivos).toBe(0);

  // It is seen only on request, and is hidden again. Open, the screen check does find it: that way
  // it is known that, when it says it is not there, it is because it is not. It is opened with the
  // keyboard: the button opens the box and leaves the cursor inside.
  await page.getByRole("button", { name: "Mostrar y escribir" }).focus();
  await page.keyboard.press("Enter");
  const cuadro = page.getByRole("textbox", { name: "Llave privada" });
  await expect(cuadro).toBeFocused();
  await expect(cuadro).toHaveValue(`${LLAVE_UNO.join("\n")}\n`);
  expect(await pantalla(page)).toContain(LLAVE_UNO[1]);
  // What is typed by hand is not cut silently: the server checks the length.
  expect(await cuadro.getAttribute("maxlength")).toBeNull();
  // Open, it does not carry a name either, and the browser does not remember it or send it to its
  // spell checker.
  expect(await cuadro.getAttribute("name")).toBeNull();
  await expect(cuadro).toHaveAttribute("autocomplete", "off");
  await expect(cuadro).toHaveAttribute("spellcheck", "false");
  // The same button closes it, also with the keyboard, and the cursor stays on the button.
  await page.getByRole("button", { name: "Ocultar" }).focus();
  await page.keyboard.press("Enter");
  await expect(cuadro).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mostrar y escribir" })).toBeFocused();
  await noEstaALaVista(page, LLAVE_UNO);

  // A file loaded with the box open is not left in view either: the box closes.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toBeVisible();
  await cargarLlave(page, LLAVE_DOS);
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Escrito y oculto (5 líneas).");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);
  await cargarLlave(page, LLAVE_UNO);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");

  // The connection test: the test source repeats its secrets in the report and they do not arrive.
  const informe = page.getByTestId("test-result");
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "true");
  await noEstaALaVista(page, LLAVE_UNO);

  // A test the source rejects: the report shows the source message, which repeats the secrets whole
  // and cut in half. On screen they stay masked.
  await page.getByLabel("Usuario", { exact: true }).fill(USUARIO_RECHAZADO);
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "false");
  await expect(informe.locator("pre").first()).toContainText("[redacted]");
  await noEstaALaVista(page, [...LLAVE_UNO, MEDIA_LINEA]);
  expect(await loQueSeLee(page)).not.toContain(CLAVE);
  await page.getByLabel("Usuario", { exact: true }).fill("ana-prueba");

  // Testing with the box open closes it, and it stays closed when the report arrives.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toBeVisible();
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "true");
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");
  await noEstaALaVista(page, LLAVE_UNO);

  // Creating leads to the connection. The saved key does not come back: the field says there is
  // one.
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  const id = page.url().split("/").pop() ?? "";
  await expect(page.getByRole("heading", { name: "Fuente con llave" })).toBeVisible();
  await expect(llave).toHaveText("Nada escrito.");
  await expect(page.locator("#field-privateKey-hint")).toHaveText(
    "Hay un valor guardado. Déjalo vacío para conservarlo.",
  );
  await noEstaALaVista(page, LLAVE_UNO);
  expect(await leerDeLaApi(page, id)).toEqual(["password", "privateKey"]);

  // Going back to the create screen does not bring back what had been typed.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [CLAVE, ...LLAVE_UNO]);
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Fuente con llave" })).toBeVisible();
  await expect(llave).toHaveText("Nada escrito.");

  // Changing only the name keeps the saved key without typing it.
  await page.getByLabel("Nombre de la conexión").fill("Fuente con llave dos");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  expect(await leerDeLaApi(page, id)).toEqual(["password", "privateKey"]);

  // Changing a value of the connection asks to type the secrets again. This time the key is typed
  // by hand, with the box open on request, and is hidden before saving.
  await page.getByLabel("Servidor", { exact: true }).fill(SERVIDOR_NUEVO);
  await expect(page.locator("#field-privateKey-hint")).toHaveText(
    "Escríbelo otra vez: cambiaste datos de la conexión y el valor guardado no se reutiliza.",
  );
  await page.getByLabel("Contraseña", { exact: true }).fill(CLAVE);
  // A key longer than what the server accepts: it rejects it, the field says so and the response
  // does not repeat it. What was typed stays hidden and can be deleted without seeing it.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await cuadro.fill([...LLAVE_DOS, "x".repeat(TOPE_DEL_SECRETO)].join("\n"));
  await page.getByRole("button", { name: "Ocultar" }).click();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.locator("#field-privateKey-error")).toHaveText("Es demasiado largo.");
  await expect(llave).toHaveText("Escrito y oculto (6 líneas).");
  await noEstaALaVista(page, LLAVE_DOS);
  await page.getByRole("button", { name: "Borrar lo escrito" }).click();
  await expect(llave).toHaveText("Nada escrito.");

  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await cuadro.fill(LLAVE_DOS.join("\n"));
  await page.getByRole("button", { name: "Ocultar" }).click();
  await expect(llave).toHaveText("Escrito y oculto (5 líneas).");
  await noEstaALaVista(page, LLAVE_DOS);
  // Saving with the box open closes it, and what was typed is not left on the screen.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toHaveValue(LLAVE_DOS.join("\n"));
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);
  expect(await leerDeLaApi(page, id)).toEqual(["password", "privateKey"]);

  // With the screen just opened it does not come back either.
  await page.reload();
  await expect(page.getByLabel("Servidor", { exact: true })).toHaveValue(SERVIDOR_NUEVO);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);

  // The key is optional: the saved one can be removed. Asking for it with the box open closes it
  // and deletes what had been typed.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await cuadro.fill(LLAVE_UNO.join("\n"));
  await page.getByLabel("Quitar el valor guardado").check();
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, LLAVE_UNO);
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  expect(await leerDeLaApi(page, id)).toEqual(["password"]);

  // No response the page received brought a secret: neither the test one, nor the create one, nor
  // the save ones, nor the documents and data of each screen.
  const todas = await respuestas();
  for (const { cuerpo } of todas) {
    for (const secreto of SECRETOS) expect(cuerpo).not.toContain(secreto);
  }
  // And among them are, with a body, those that carried the key on the way out.
  const de = (metodo: string, ruta: string) =>
    todas.filter((r) => r.metodo === metodo && r.ruta === ruta).map((r) => r.cuerpo);
  const pruebas = de("POST", `${API}/connections/test`);
  const creadas = de("POST", `${API}/connections`);
  const guardadas = de("PATCH", `${API}/connections/${id}`);
  // Three tests (one rejected by the source), one creation and four saves (one rejected for
  // length).
  expect(pruebas).toHaveLength(3);
  expect(creadas).toHaveLength(1);
  expect(guardadas).toHaveLength(4);
  for (const cuerpo of [...pruebas, ...creadas, ...guardadas]) expect(cuerpo).not.toBe("");
  // The test source did try to repeat its secrets in each report: they arrived masked.
  for (const cuerpo of pruebas) expect(cuerpo).toContain("[redacted]");
  // The connection screen with its server data also arrived whole (on reloading). Those the app
  // asks for on navigating without reloading are usually cut and do not count.
  const detalles = de("GET", `${LISTA}/${id}`).filter((cuerpo) => cuerpo.includes(SERVIDOR_NUEVO));
  expect(detalles.length).toBeGreaterThan(0);
  // And no secret travelled in an address, neither as is nor written for it.
  expect(direcciones.some((direccion) => direccion.includes(`${API}/connections`))).toBe(true);
  for (const direccion of direcciones) {
    for (const secreto of SECRETOS) {
      expect(direccion).not.toContain(secreto);
      expect(direccion).not.toContain(encodeURIComponent(secreto));
    }
  }
});

test("antes de que cargue el código de la página, enviar el formulario no pone un secreto en la dirección", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  // The same session, with the app's code files blocked: the HTML arrives and is seen, but nothing
  // handles it yet, as on a slow connection.
  const sinCodigo = await browser.newContext({
    baseURL: FLOWS_WITH_TEST_CONNECTORS.url,
    locale: "es-ES",
    storageState: await page.context().storageState(),
  });
  await sinCodigo.route("**/_next/static/**/*.js", (pedido) => pedido.abort());
  try {
    const pagina = await sinCodigo.newPage();
    await pagina.goto(`${LISTA}/new`);
    await expect(pagina.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
    await pagina.getByLabel("Servidor", { exact: true }).fill("fuente.ejemplo.test");
    await pagina.getByLabel("Contraseña", { exact: true }).fill(CLAVE);
    await pagina.getByLabel("Llave de API", { exact: true }).fill(LLAVE_DE_API);
    // Enter in a field submits the form: the browser sends it itself, in the address.
    await pagina.getByLabel("Servidor", { exact: true }).press("Enter");
    await pagina.waitForURL(/host=fuente\.ejemplo\.test/);
    expect(pagina.url()).not.toContain(CLAVE);
    expect(pagina.url()).not.toContain(LLAVE_DE_API);
  } finally {
    await sinCodigo.close();
  }
});
