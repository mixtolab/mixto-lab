import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";
import { lupaDentroDelCampo } from "./lupa";

/**
 * La fuente de verdad del recorrido: tres ventas inventadas, una de hace un mes y dos que vienen.
 * La cuenta lee su esquema sin nombrarlo, así que la consulta dice solo `ventas`.
 */
const FUENTE = { nombre: "recorrido_datasets", clave: "clave-inventada-de-datasets-7731" };

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select current_date + d as dia, total from (values (-30, 100), (30, 250), (31, 300)) as v(d, total)`,
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const CONEXION = "Fuente de ventas";
const CONSULTA = "select total from ventas where dia >= {{desde}}";
const AGREGADO = " order by dia";

/** Una fecha como la escribe un campo de fecha, contando días desde hoy. */
function diasDesdeHoy(dias: number): string {
  const fecha = new Date();
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  return fecha.toISOString().slice(0, 10);
}

const aviso = (page: Page, texto: string) => page.getByText(texto, { exact: true });
const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });

async function reemplazarConsulta(page: Page, texto: string): Promise<void> {
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(texto);
}

async function escribirAlFinal(page: Page, texto: string): Promise<void> {
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

test("datasets: crear, escribir la consulta con un parámetro, guardar versiones, publicar, comparar y volver", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION);

  // La sección está en la navegación y empieza vacía.
  await page.getByRole("link", { name: "Datasets" }).first().click();
  // La portada también dice que todavía no hay datasets.
  await page.waitForURL(`**/w/${ESPACIO.direccion}/datasets`);
  await expect(page.getByText("Todavía no hay datasets")).toBeVisible();

  // Nuevo dataset sobre la conexión de ejemplo.
  await page.getByRole("link", { name: "Nuevo dataset" }).click();
  await page.waitForURL("**/datasets/new");
  await page.getByLabel("Nombre").fill("Ventas del mes");
  await page.getByLabel("Carpeta").fill("mensual / ventas");
  await expect(page.getByLabel("Conexión")).toContainText(CONEXION);
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Ventas del mes" })).toBeVisible();
  await expect(page.getByText("Sin versión publicada")).toBeVisible();

  // Se escribe la consulta: hay cambios sin guardar y la consulta nombra un parámetro sin declarar.
  await consulta(page).click();
  await page.keyboard.insertText(CONSULTA);
  await expect(page.getByTestId("draft-state")).toHaveText("Cambios sin guardar");

  // Con cambios sin guardar, un enlace de la app pregunta antes de salir; si se dice que no, todo sigue.
  let pregunta = "";
  page.once("dialog", (dialog) => {
    pregunta = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Todos los datasets" }).click();
  expect(pregunta).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(/\/datasets\/[0-9a-f-]+$/);
  await expect(consulta(page)).toContainText("{{desde}}");

  // Dentro del editor Tab sangra; con Esc y luego Tab se sale con el teclado, como dice la ayuda.
  await expect(page.getByText("Para salir con el teclado: Esc y luego Tab.")).toBeVisible();
  await consulta(page).click();
  await page.keyboard.press("Tab");
  await expect(consulta(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(consulta(page)).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(consulta(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(consulta(page)).toHaveText(CONSULTA);

  await page.getByRole("tab", { name: "Parámetros" }).click();
  await page.getByRole("button", { name: "Declarar desde" }).click();
  await page.locator("#param-0-label").fill("Desde");
  await page.locator("#param-0-type").selectOption("date");
  await page.locator("#param-0-default").selectOption("yesterday");
  await expect(page.getByRole("button", { name: "Declarar desde" })).toHaveCount(0);

  // Un parámetro con error no deja guardar, y lo dice.
  await page.getByRole("button", { name: "Agregar parámetro" }).click();
  await page.locator("#param-1-name").fill("Desde");
  await expect(
    page.getByText("El nombre de un parámetro empieza con una letra minúscula", { exact: false }),
  ).toBeVisible();
  await page.locator("#param-1-name").fill("desde");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(
    page.getByText("Hay parámetros con errores. Corrígelos en la pestaña Parámetros para guardar."),
  ).toBeVisible();
  await expect(page.getByText("El nombre desde está repetido.")).toBeVisible();
  await page.getByRole("button", { name: "Quitar el parámetro desde" }).last().click();

  // Guardar el borrador con el atajo, apretado dos veces seguidas: se guarda una sola vez y no
  // aparece el aviso de que el borrador cambió en otra pestaña.
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+s");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(aviso(page, "Borrador guardado.")).toBeVisible();
  await expect(page.getByTestId("draft-state")).not.toHaveText("Cambios sin guardar");
  await expect(page.getByText("cambió en otra pestaña")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cargar de nuevo" })).toHaveCount(0);

  // Primera versión, publicada al guardar.
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const formulario = page.getByRole("form", { name: "Guardar una versión" });
  await formulario.getByLabel("Nota (opcional)").fill("Primera versión");
  await formulario.getByLabel("Publicarla ahora").check();
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();
  await expect(page.getByText("Publicada la versión 1")).toBeVisible();

  // Segunda versión, sin publicar: la consulta cambia pero lo publicado sigue igual.
  await escribirAlFinal(page, AGREGADO);
  await page.getByRole("button", { name: "Guardar versión" }).click();
  await formulario.getByLabel("Nota (opcional)").fill("Con orden");
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(aviso(page, "Quedó guardada la versión 2.")).toBeVisible();
  await expect(page.getByText("Publicada la versión 1")).toBeVisible();

  // Lo publicado (la 1) ya no es la versión de la que parte el borrador (la 2): antes de
  // publicar encima se avisa, y solo si se va a publicar.
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const avisoDePublicar = formulario.getByText(/no es la versión de la que partió tu borrador/);
  await expect(avisoDePublicar).toHaveCount(0);
  await formulario.getByLabel("Publicarla ahora").check();
  await expect(avisoDePublicar).toBeVisible();
  await formulario.getByRole("button", { name: "Cancelar" }).click();

  const direccionDelDataset = page.url();

  // Otra persona con rol de editor abre el dataset: ve lo publicado, no el borrador de la primera.
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);
  await paginaInvitada.goto(direccionDelDataset);
  await expect(paginaInvitada.getByRole("heading", { name: "Ventas del mes" })).toBeVisible();
  await expect(consulta(paginaInvitada)).toContainText("{{desde}}");
  await expect(consulta(paginaInvitada)).not.toContainText("order by dia");
  await invitada.close();

  // Versiones: la 2 es la más nueva y la 1 la publicada; comparar la 1 con el borrador.
  await page.goto(direccionDelDataset);
  await page.getByRole("tab", { name: "Versiones" }).click();
  const versiones = page.getByRole("list", { name: "Versiones del dataset" });
  await expect(versiones.getByRole("listitem")).toHaveCount(2);
  const primera = versiones.getByRole("listitem").filter({ hasText: "Versión 1" });
  const segunda = versiones.getByRole("listitem").filter({ hasText: "Versión 2" });
  await expect(primera.getByText("Publicada", { exact: true })).toBeVisible();
  await expect(segunda.getByText("Con orden")).toBeVisible();
  await primera.getByRole("button", { name: "Comparar con mi borrador" }).click();
  await expect(page.locator('[data-kind="added"]')).toContainText("order by dia");
  await expect(page.locator('[data-kind="removed"]')).toContainText("{{desde}}");

  // Publicar la 2, y luego volver a la 1.
  await segunda.getByRole("button", { name: "Publicar" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 2.")).toBeVisible();
  await expect(segunda.getByText("Publicada", { exact: true })).toBeVisible();
  await primera.getByRole("button", { name: "Volver a esta versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();
  await expect(primera.getByText("Publicada", { exact: true })).toBeVisible();

  // Llevar la 1 al borrador: el editor vuelve a su texto.
  await expect(consulta(page)).toContainText("order by dia");
  await primera.getByRole("button", { name: "Llevar al borrador" }).click();
  await expect(aviso(page, "La versión 1 está en tu borrador.")).toBeVisible();
  await expect(consulta(page)).not.toContainText("order by dia");

  // Ejecutar el borrador contra la fuente: desde ayer (el valor por defecto) llegan las dos
  // ventas que vienen, y no la de hace un mes.
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  const resultados = page.getByRole("region", { name: "Resultados de la consulta" });
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await expect(resultados).toContainText("250");
  await expect(resultados).toContainText("300");
  await expect(resultados).not.toContainText("100");

  // Un bloque opcional sin cerrar: el motor dice en qué línea y columna está.
  await escribirAlFinal(page, " [[ and total > {{desde}}");
  await ejecutar.click();
  await expect(
    page.getByText(`Línea 1, columna ${CONSULTA.length + 2}: un bloque opcional sin cerrar`, {
      exact: true,
    }),
  ).toBeVisible();

  // Una columna que no existe: la fuente lo dice, y quien edita ve su mensaje original.
  await reemplazarConsulta(page, "select costo from ventas where dia >= {{desde}}");
  // Estimar el borrador, con cambios sin guardar, dice lo mismo que ejecutarlo: la fuente no lo
  // entendió, y no queda como ejecución.
  const estimar = page.getByRole("button", { name: "Estimar costo" });
  await estimar.click();
  await expect(page.getByText("No se pudo estimar.", { exact: true })).toBeVisible();
  await expect(page.getByText("La fuente no entendió la consulta.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).click();
  await ejecutar.click();
  await expect(page.getByText("La fuente no entendió la consulta.", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Mensaje de la fuente: .*costo/)).toBeVisible();

  // El borrador deja de usar el parámetro; la versión publicada (la 1) lo sigue usando. Al
  // ejecutar la publicada se piden sus parámetros, no los del borrador, y el valor llega.
  await reemplazarConsulta(page, "select total from ventas");
  // El borrador con cambios sin guardar se guarda y se estima: la fuente dice lo que leería.
  await estimar.click();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).click();
  await page.getByRole("tab", { name: "Parámetros" }).click();
  await page.getByRole("button", { name: "Quitar el parámetro desde" }).click();
  await expect(page.locator("#run-desde")).toHaveCount(0);
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await page.locator("#run-desde").fill(diasDesdeHoy(-40));
  await ejecutar.click();
  await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
  await expect(resultados).toContainText("100");

  // Estimar no ejecuta: la fuente dice lo que leería, y no queda otra ejecución en el historial.
  await page.getByRole("button", { name: "Estimar costo" }).click();
  await expect(page.getByText("Costo estimado antes de ejecutar", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).click();

  // La pestaña lee el historial del servidor, la ejecución más nueva primero.
  await page.getByRole("tab", { name: "Ejecuciones" }).click();
  const ejecuciones = page.getByRole("list", { name: "Historial de ejecuciones de este dataset" });
  await expect(ejecuciones.getByRole("listitem")).toHaveCount(4);
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("3 filas");
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("Versión 1");
  // Se filtra por estado: las que fallaron muestran su motivo.
  await page.getByLabel("Estado").selectOption("failed");
  await expect(ejecuciones.getByRole("listitem")).toHaveCount(2);
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("Falló");

  // Se guarda el borrador antes de salir, para que la pantalla no pregunte.
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(aviso(page, "Borrador guardado.")).toBeVisible();

  // La lista muestra el dataset con su carpeta y su versión publicada, y la búsqueda lo encuentra.
  await page.goto(`/w/${ESPACIO.direccion}/datasets`);
  const fila = page.getByRole("row").filter({ hasText: "Ventas del mes" });
  await expect(fila).toContainText(CONEXION);
  await expect(fila).toContainText("mensual/ventas");
  await expect(fila).toContainText("Versión 1");
  // Filtra mientras se escribe, y lo buscado queda en la dirección.
  const buscador = page.getByRole("searchbox", {
    name: "Buscar por nombre, descripción o texto de la consulta",
  });
  await lupaDentroDelCampo(buscador);
  await buscador.fill("ventas where");
  await expect(page).toHaveURL(/\?search=ventas\+where$/);
  await expect(page.getByRole("link", { name: "Ventas del mes" })).toBeVisible();
  await buscador.fill("no existe");
  await expect(page.getByText("Ningún dataset calza con la búsqueda.")).toBeVisible();
  await buscador.fill("");
  await expect(page.getByRole("link", { name: "Ventas del mes" })).toBeVisible();
  // El enlace de la barra lateral lleva a la lista entera: el buscador no se queda con lo de antes.
  await buscador.fill("no existe");
  await expect(page).toHaveURL(/\?search=no\+existe$/);
  await page
    .getByRole("navigation", { name: "Navegación principal" })
    .getByRole("link", { name: "Datasets" })
    .click();
  await expect(page).toHaveURL(/\/datasets$/);
  await expect(buscador).toHaveValue("");
});

test("en el editor, teclear sobre una selección la reemplaza y un paréntesis la envuelve", async ({
  page,
}) => {
  // Chrome, al reemplazar una palabra coloreada, intentaría ponerle un estilo en línea a lo
  // escrito; el editor hace ese reemplazo él mismo (ADR 0058). El vigilante de `fixtures.ts`
  // falla el recorrido si el navegador llega a intentarlo.
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Selección");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);

  const editor = consulta(page);
  await editor.click();
  await page.keyboard.insertText("select total from ventas");
  const seleccionar = async (desde: number, largo: number) => {
    await page.keyboard.press("ControlOrMeta+Home");
    for (let i = 0; i < desde; i += 1) await page.keyboard.press("ArrowRight");
    for (let i = 0; i < largo; i += 1) await page.keyboard.press("Shift+ArrowRight");
  };

  // La palabra clave, coloreada, se reemplaza tecla por tecla.
  await seleccionar(0, 6);
  await page.keyboard.type("SELECT");
  await expect(editor).toHaveText("SELECT total from ventas");

  // Un paréntesis sobre una selección la envuelve, como antes.
  await seleccionar(7, 5);
  await page.keyboard.type("(");
  await expect(editor).toHaveText("SELECT (total) from ventas");

  // Y deshacer vuelve atrás de a un paso.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveText("SELECT total from ventas");
});
