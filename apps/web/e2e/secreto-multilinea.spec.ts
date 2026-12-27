import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Un secreto de varias líneas (una llave, el archivo de una cuenta de servicio) en el formulario
 * de una conexión: no se ve mientras se escribe ni después, y no vuelve en ninguna respuesta, al
 * crear ni al editar.
 *
 * Corre contra la instalación cuyo único conector es la fuente de prueba de
 * `@mixto/connectors/testing` (`conectores-de-prueba.ts`): el conector de Postgres no tiene un
 * secreto de varias líneas. Esa fuente repite sus secretos en todo lo que devuelve, así que la
 * prueba de conexión también intenta sacarlos.
 */
test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url });

const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

// Todo inventado: no abre nada.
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
/** Lo que queda de la segunda línea cuando un mensaje se corta en medio de la llave. */
const MEDIA_LINEA = (LLAVE_UNO[1] ?? "").slice(0, 24);
/** El largo que acepta el servidor para un secreto cuando el conector no declara otro. */
const TOPE_DEL_SECRETO = 10_000;
/** Con este usuario, la fuente de prueba rechaza la credencial y repite los secretos al fallar. */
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
 * Guarda cada respuesta que la página recibió entera (documentos, datos y API), con su método y
 * su ruta. Se leen al terminar de llegar: una que quedó a medias (la cortó una navegación) no
 * tiene un cuerpo que leer, y esperarla podría no terminar nunca.
 */
function escucharRespuestas(page: Page): () => Promise<Respuesta[]> {
  const respuestas: Promise<Respuesta | null>[] = [];
  page.on("requestfinished", (pedido) => {
    respuestas.push(
      (async () => {
        const respuesta = await pedido.response();
        if (!respuesta) return null;
        // Una redirección no trae cuerpo. Las respuestas que importan se buscan al final por su
        // ruta y tienen que traerlo.
        const cuerpo = await respuesta.text().catch(() => "");
        return { metodo: pedido.method(), ruta: new URL(pedido.url()).pathname, cuerpo };
      })(),
    );
  });
  return async () => (await Promise.all(respuestas)).filter((r): r is Respuesta => r !== null);
}

/**
 * Todo lo que hay en la pantalla: el texto, el HTML de la página y el valor de cada control
 * (salvo el de una contraseña, que se dibuja tapado, y el de un archivo, que solo dice su nombre).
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
 * Lo que una persona puede leer: el texto de la página y el valor de cada control que no es una
 * contraseña ni un archivo. Sirve para un secreto de una línea, que sí está en su control tapado.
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

/** Cada dirección que pidió la página, entera: un secreto tampoco viaja en una dirección. */
function escucharDirecciones(page: Page): string[] {
  const direcciones: string[] = [];
  page.on("request", (pedido) => direcciones.push(pedido.url()));
  page.on("framenavigated", (marco) => direcciones.push(marco.url()));
  return direcciones;
}

/** Ninguna línea del secreto está en la pantalla. */
async function noEstaALaVista(page: Page, lineas: readonly string[]): Promise<void> {
  const todo = await pantalla(page);
  for (const linea of lineas) expect(todo).not.toContain(linea);
}

/** Carga la llave como lo hace una persona: con el botón y el selector de archivos. */
async function cargarLlave(page: Page, lineas: readonly string[]): Promise<void> {
  const selector = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Cargar desde un archivo" }).click();
  await (await selector).setFiles({
    name: "llave.pem",
    mimeType: "application/x-pem-file",
    buffer: Buffer.from(`${lineas.join("\n")}\n`),
  });
}

/** Lo que dicen la lista y el detalle de la conexión, que tampoco traen el secreto. */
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

  // El único conector de esta instalación es la fuente de prueba: el formulario sale directo.
  await page.goto(`${LISTA}/new`);
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  await page.getByLabel("Nombre de la conexión").fill("Fuente con llave");
  await page.getByLabel("Servidor", { exact: true }).fill("fuente.ejemplo.test");
  await page.getByLabel("Usuario", { exact: true }).fill("ana-prueba");
  await page.getByLabel("Contraseña", { exact: true }).fill(CLAVE);

  // La llave se carga desde un archivo y no se muestra: el campo dice solo cuántas líneas tiene.
  const llave = page.getByLabel("Llave privada", { exact: true });
  await expect(llave).toHaveText("Nada escrito.");
  // Un archivo más largo de lo que acepta el campo no se carga: el campo lo dice y sigue vacío.
  const muyLargo = page.getByText("El archivo es más largo de lo que acepta este campo.");
  await cargarLlave(page, [LLAVE_UNO[0] ?? "", "x".repeat(TOPE_DEL_SECRETO)]);
  await expect(muyLargo).toBeVisible();
  await expect(llave).toHaveText("Nada escrito.");
  await cargarLlave(page, LLAVE_UNO);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");
  await expect(muyLargo).toHaveCount(0);
  await noEstaALaVista(page, LLAVE_UNO);
  // Leído el archivo, la página no se queda con él.
  const archivos = await page
    .locator('input[type="file"]')
    .evaluate((control) => (control instanceof HTMLInputElement ? control.files?.length : -1));
  expect(archivos).toBe(0);

  // Se ve solo a pedido, y se vuelve a ocultar. Abierto, la revisión de la pantalla sí la
  // encuentra: así se sabe que, cuando dice que no está, es porque no está. Se abre con el
  // teclado: el botón abre el cuadro y deja el cursor adentro.
  await page.getByRole("button", { name: "Mostrar y escribir" }).focus();
  await page.keyboard.press("Enter");
  const cuadro = page.getByRole("textbox", { name: "Llave privada" });
  await expect(cuadro).toBeFocused();
  await expect(cuadro).toHaveValue(`${LLAVE_UNO.join("\n")}\n`);
  expect(await pantalla(page)).toContain(LLAVE_UNO[1]);
  // Lo escrito a mano no se corta en silencio: el largo lo revisa el servidor.
  expect(await cuadro.getAttribute("maxlength")).toBeNull();
  // Abierto tampoco lleva nombre, y el navegador no lo recuerda ni lo manda a su corrector.
  expect(await cuadro.getAttribute("name")).toBeNull();
  await expect(cuadro).toHaveAttribute("autocomplete", "off");
  await expect(cuadro).toHaveAttribute("spellcheck", "false");
  // El mismo botón lo cierra, también con el teclado, y el cursor se queda en el botón.
  await page.getByRole("button", { name: "Ocultar" }).focus();
  await page.keyboard.press("Enter");
  await expect(cuadro).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mostrar y escribir" })).toBeFocused();
  await noEstaALaVista(page, LLAVE_UNO);

  // Un archivo cargado con el cuadro abierto tampoco queda a la vista: el cuadro se cierra.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toBeVisible();
  await cargarLlave(page, LLAVE_DOS);
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Escrito y oculto (5 líneas).");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);
  await cargarLlave(page, LLAVE_UNO);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");

  // La prueba de conexión: la fuente de prueba repite sus secretos en el informe y no llegan.
  const informe = page.getByTestId("test-result");
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "true");
  await noEstaALaVista(page, LLAVE_UNO);

  // Una prueba que la fuente rechaza: el informe muestra el mensaje de la fuente, que repite los
  // secretos enteros y cortados por la mitad. En la pantalla quedan tapados.
  await page.getByLabel("Usuario", { exact: true }).fill(USUARIO_RECHAZADO);
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "false");
  await expect(informe.locator("pre").first()).toContainText("[redacted]");
  await noEstaALaVista(page, [...LLAVE_UNO, MEDIA_LINEA]);
  expect(await loQueSeLee(page)).not.toContain(CLAVE);
  await page.getByLabel("Usuario", { exact: true }).fill("ana-prueba");

  // Probar con el cuadro abierto lo cierra, y sigue cerrado cuando llega el informe.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toBeVisible();
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(informe).toHaveAttribute("data-ok", "true");
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Escrito y oculto (4 líneas).");
  await noEstaALaVista(page, LLAVE_UNO);

  // Crear lleva a la conexión. La llave guardada no vuelve: el campo dice que hay una.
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

  // Volver atrás a la pantalla de crear no trae de vuelta lo que se había escrito.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [CLAVE, ...LLAVE_UNO]);
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Fuente con llave" })).toBeVisible();
  await expect(llave).toHaveText("Nada escrito.");

  // Cambiar solo el nombre conserva la llave guardada sin escribirla.
  await page.getByLabel("Nombre de la conexión").fill("Fuente con llave dos");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  expect(await leerDeLaApi(page, id)).toEqual(["password", "privateKey"]);

  // Cambiar un dato de la conexión pide escribir de nuevo los secretos. Esta vez la llave se
  // escribe a mano, con el cuadro abierto a pedido, y se oculta antes de guardar.
  await page.getByLabel("Servidor", { exact: true }).fill(SERVIDOR_NUEVO);
  await expect(page.locator("#field-privateKey-hint")).toHaveText(
    "Escríbelo otra vez: cambiaste datos de la conexión y el valor guardado no se reutiliza.",
  );
  await page.getByLabel("Contraseña", { exact: true }).fill(CLAVE);
  // Una llave más larga de lo que acepta el servidor: la rechaza, el campo lo dice y la respuesta
  // no la repite. Lo escrito sigue oculto y se puede borrar sin verlo.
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
  // Guardar con el cuadro abierto lo cierra, y lo escrito no queda en la pantalla.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await expect(cuadro).toHaveValue(LLAVE_DOS.join("\n"));
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);
  expect(await leerDeLaApi(page, id)).toEqual(["password", "privateKey"]);

  // Con la pantalla recién abierta tampoco vuelve.
  await page.reload();
  await expect(page.getByLabel("Servidor", { exact: true })).toHaveValue(SERVIDOR_NUEVO);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, [...LLAVE_UNO, ...LLAVE_DOS]);

  // La llave es optativa: se puede quitar la guardada. Pedirlo con el cuadro abierto lo cierra y
  // borra lo que se había escrito.
  await page.getByRole("button", { name: "Mostrar y escribir" }).click();
  await cuadro.fill(LLAVE_UNO.join("\n"));
  await page.getByLabel("Quitar el valor guardado").check();
  await expect(cuadro).toHaveCount(0);
  await expect(llave).toHaveText("Nada escrito.");
  await noEstaALaVista(page, LLAVE_UNO);
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  expect(await leerDeLaApi(page, id)).toEqual(["password"]);

  // Ninguna respuesta que recibió la página trajo un secreto: ni la de la prueba, ni la de crear,
  // ni las de guardar, ni los documentos y datos de cada pantalla.
  const todas = await respuestas();
  for (const { cuerpo } of todas) {
    for (const secreto of SECRETOS) expect(cuerpo).not.toContain(secreto);
  }
  // Y entre ellas están, con cuerpo, las que llevaban la llave de ida.
  const de = (metodo: string, ruta: string) =>
    todas.filter((r) => r.metodo === metodo && r.ruta === ruta).map((r) => r.cuerpo);
  const pruebas = de("POST", `${API}/connections/test`);
  const creadas = de("POST", `${API}/connections`);
  const guardadas = de("PATCH", `${API}/connections/${id}`);
  // Tres pruebas (una rechazada por la fuente), una creación y cuatro guardados (uno rechazado
  // por largo).
  expect(pruebas).toHaveLength(3);
  expect(creadas).toHaveLength(1);
  expect(guardadas).toHaveLength(4);
  for (const cuerpo of [...pruebas, ...creadas, ...guardadas]) expect(cuerpo).not.toBe("");
  // La fuente de prueba sí intentó repetir sus secretos en cada informe: llegaron tapados.
  for (const cuerpo of pruebas) expect(cuerpo).toContain("[redacted]");
  // También llegó entera la pantalla de la conexión con sus datos del servidor (al recargar). Las
  // que pide la app al navegar sin recargar suelen cortarse y no cuentan.
  const detalles = de("GET", `${LISTA}/${id}`).filter((cuerpo) => cuerpo.includes(SERVIDOR_NUEVO));
  expect(detalles.length).toBeGreaterThan(0);
  // Y ningún secreto viajó en una dirección, tal cual ni escrito para ella.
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
  // La misma sesión, con los archivos de código de la app bloqueados: el HTML llega y se ve, pero
  // nada lo maneja todavía, como en una conexión lenta.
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
    // Enter en un campo envía el formulario: el navegador lo manda él mismo, en la dirección.
    await pagina.getByLabel("Servidor", { exact: true }).press("Enter");
    await pagina.waitForURL(/host=fuente\.ejemplo\.test/);
    expect(pagina.url()).not.toContain(CLAVE);
    expect(pagina.url()).not.toContain(LLAVE_DE_API);
  } finally {
    await sinCodigo.close();
  }
});
