import type { Locator } from "@playwright/test";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * El lugar que ocupan las piezas en las pantallas de detalle (ADR 0240): lo elegido se lee entero en
 * una columna angosta, y escribir en el editor de un dataset no mueve lo que hay debajo.
 */
const FUENTE = { nombre: "recorrido_lugar", clave: "clave-inventada-de-lugar-4418" };

test.beforeAll(async () => {
  await crearFuente(FUENTE, { cosecha: "select 1 as kilos" });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation();
});

/** Los píxeles que le faltan al selector para mostrar entera la opción elegida. */
function loQueFalta(selector: Locator): Promise<number> {
  return selector.evaluate((nodo) => {
    if (!(nodo instanceof HTMLSelectElement)) throw new Error("No es un selector");
    const copia = document.createElement("select");
    copia.className = nodo.className;
    copia.add(new Option(nodo.selectedOptions[0]?.text ?? ""));
    copia.style.width = "max-content";
    nodo.after(copia);
    const falta = copia.offsetWidth - nodo.offsetWidth;
    copia.remove();
    return Math.max(0, falta);
  });
}

/**
 * Del teléfono al escritorio, cada ancho escrito, como pide `check-page-walks`. En 446, 862, 1046 y
 * 1054 la línea del título está justo por partirse con «Ventas de prueba»: ahí el editor saltaba al
 * escribir si el aviso del borrador no guardaba el lugar de su texto más largo.
 */
const ANCHOS: readonly ((page: Page) => Promise<void>)[] = [
  (page) => page.setViewportSize({ width: 390, height: 900 }),
  (page) => page.setViewportSize({ width: 446, height: 900 }),
  (page) => page.setViewportSize({ width: 660, height: 900 }),
  (page) => page.setViewportSize({ width: 768, height: 900 }),
  (page) => page.setViewportSize({ width: 862, height: 900 }),
  (page) => page.setViewportSize({ width: 1024, height: 900 }),
  (page) => page.setViewportSize({ width: 1046, height: 900 }),
  (page) => page.setViewportSize({ width: 1054, height: 900 }),
  (page) => page.setViewportSize({ width: 1280, height: 900 }),
  (page) => page.setViewportSize({ width: 1440, height: 900 }),
  (page) => page.setViewportSize({ width: 1920, height: 900 }),
];

/** El ancho de la ventana y a qué altura empieza el editor, en cada uno de los anchos. */
async function alturasDelEditor(page: Page): Promise<string[]> {
  const alturas: string[] = [];
  const editor = page.locator(".cm-editor").first();
  for (const poner of ANCHOS) {
    await poner(page);
    alturas.push(
      await editor.evaluate(
        (nodo) => `${window.innerWidth} px: ${nodo.getBoundingClientRect().top}`,
      ),
    );
  }
  return alturas;
}

test("en la conexión, cada selector muestra entera la opción elegida, del teléfono al escritorio", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Bodega");
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await page
    .getByLabel("Qué puede recibir un agente")
    .selectOption({ label: "Solo cifras resumidas" });
  const extremos = page.getByLabel("Menor y mayor de una columna");
  await expect(extremos).toBeVisible();
  for (const poner of ANCHOS) {
    await poner(page);
    const ancho = page.viewportSize()?.width;
    for (const opcion of await extremos.locator("option").allTextContents()) {
      await extremos.selectOption({ label: opcion });
      expect(await loQueFalta(extremos), `${opcion} a ${ancho} px`).toBe(0);
    }
  }
});

test("escribir la primera letra de la consulta no mueve el editor, y con lugar los botones van junto al título", async ({
  page,
}) => {
  // It measures where things end up, not how they arrive (ADR 0305).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await completarPrimerArranque(page);
  for (const nombre of [
    "Ventas de prueba",
    "Bodega central de la zona norte con todas sus sucursales y despachos",
  ]) {
    const connectionId = await conectarFuente(page.request, FUENTE, nombre);
    const creado = await page.request.post(`/api/w/${ESPACIO.direccion}/datasets`, {
      data: { connectionId, name: `Pedidos de ${nombre}` },
    });
    expect(creado.status()).toBe(201);
    const { id } = (await creado.json()) as { id: string };
    await page.goto(`/w/${ESPACIO.direccion}/datasets/${id}`);
    const estado = page.getByTestId("draft-state");
    await expect(page.locator(".cm-content").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(estado).not.toHaveText("Cambios sin guardar");
    const antes = await alturasDelEditor(page);

    await page.locator(".cm-content").first().click();
    await page.keyboard.insertText("s");
    await expect(estado).toHaveText("Cambios sin guardar");
    expect(await alturasDelEditor(page), nombre).toEqual(antes);

    await page.setViewportSize({ width: 1024, height: 900 });
    const titulo = await page.getByRole("heading", { level: 1 }).boundingBox();
    const guardar = await page.getByRole("button", { name: "Guardar versión" }).boundingBox();
    expect(guardar?.y, nombre).toBeLessThan((titulo?.y ?? 0) + (titulo?.height ?? 0));
  }
});
