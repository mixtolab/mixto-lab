/**
 * El recorrido de la pantalla de cuenta (ADR 0060; otro cambio, ADR 0117), el mismo en escritorio y
 * en teléfono: la persona entra desde un segundo navegador; para ver y cerrar sus sesiones primero
 * confirma con su contraseña que es ella (sin ella no ve nada), y al confirmar su sesión estrena
 * token: la cookie de antes ya no entra. Cierra la otra desde la lista, vuelve a entrar allá, y
 * cambia su contraseña escribiendo la actual. La otra sesión queda fuera y esta sigue, con otro
 * token nuevo (ADR 0112).
 * Después, un administrador cierra las sesiones de un miembro sin quitarlo del espacio.
 *
 * Los datos son inventados. El segundo navegador se presenta con un nombre largo y sin espacios,
 * como el que puede mandar cualquier navegador: la lista lo muestra y no debe ensanchar la página.
 */

import { account, session, user } from "@mixto/db";
import type { Browser } from "@playwright/test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { withDatabase } from "./db";
import { expect, type Page } from "./fixtures";
import {
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  entrar,
  INVITADO,
  invitar,
  PROPIETARIO,
  salir,
} from "./helpers";

const CLAVE_NUEVA = "otra-clave-larga-inventada-77";
const NAVEGADOR_LARGO = `NavegadorDePrueba/1.0 ${"sinespacios".repeat(30)}`;

/** La página no se puede desplazar de lado: nada la ensancha más que la ventana. */
export async function sinDesbordeHorizontal(page: Page, pantalla: string): Promise<void> {
  const medidas = await page.evaluate(() => ({
    documento: document.documentElement.scrollWidth,
    ventana: window.innerWidth,
  }));
  expect(
    medidas.documento,
    `${pantalla}: el documento mide ${medidas.documento} px en una ventana de ${medidas.ventana} px`,
  ).toBeLessThanOrEqual(medidas.ventana);
}

/** Abre la cuenta desde el menú de la cuenta, como lo haría la persona. */
async function abrirCuenta(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitem", { name: "Cuenta" }).click();
  await page.waitForURL("**/account**");
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
}

/** El campo que pide la contraseña para confirmar que es la persona (SA-15, ADR 0117). */
const CLAVE_PARA_CONFIRMAR = "Tu contraseña";
const CONFIRMAR = "Confirmar que soy yo";
/** Lo que dice la pantalla mientras la sesión no confirmó hace poco quién es. */
const HAY_QUE_CONFIRMAR = "Para ver y cerrar tus sesiones, primero confirma que eres tú.";

const sesiones = (page: Page) =>
  page
    .getByRole("heading", { name: "Sesiones abiertas" })
    .locator("xpath=../..")
    .getByRole("listitem");

/** Las cookies de sesión de un navegador, como las copiaría alguien. */
const cookiesDeSesion = async (page: Page) =>
  (await page.context().cookies()).filter((c) => c.name.endsWith("session_token"));

/** Pone esa cookie en un navegador aparte y dice si con ella se entra al espacio. */
async function entraCon(
  browser: Browser,
  copiadas: Awaited<ReturnType<typeof cookiesDeSesion>>,
): Promise<boolean> {
  const ajeno = await browser.newContext({ locale: "es-ES" });
  try {
    await ajeno.addCookies(copiadas);
    const ajena = await ajeno.newPage();
    await ajena.goto(`/w/${ESPACIO.direccion}`);
    return !new URL(ajena.url()).pathname.startsWith("/login");
  } finally {
    await ajeno.close();
  }
}

/** Cambiar la contraseña y cerrar otra sesión abierta en un segundo navegador. */
export async function recorrerCuenta(
  page: Page,
  browser: Browser,
  medir: (pantalla: string) => Promise<void>,
): Promise<void> {
  await completarPrimerArranque(page);
  const otro = await browser.newContext({ locale: "es-ES", userAgent: NAVEGADOR_LARGO });
  const otraPagina = await otro.newPage();
  await entrar(otraPagina, PROPIETARIO);
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);

  // Tener la sesión no basta: la cuenta no muestra ni deja cerrar sesiones hasta que la persona
  // confirma que es ella. Entrar recién no cuenta.
  await abrirCuenta(page);
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Cerrar la sesión abierta/ })).toHaveCount(0);
  await expect(page.getByText("Contraseña actual")).toBeVisible();
  await medir("cuenta antes de confirmar");

  // Con otra contraseña no ve nada (un solo intento: no se traba nada), y la otra sesión sigue.
  await page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true }).fill("no-es-la-clave-actual-0");
  await page.getByRole("button", { name: CONFIRMAR }).click();
  await expect(page.getByText("La contraseña actual no es correcta.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await otraPagina.reload();
  await expect(otraPagina).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}$`));
  await medir("cuenta con el error de la contraseña al confirmar");

  // Con la buena, la lista aparece: esta, marcada, y la del otro navegador. Al confirmar, esta
  // sesión estrenó token: una copia de su cookie de antes ya no entra.
  const antesDeConfirmar = await cookiesDeSesion(page);
  expect(antesDeConfirmar).toHaveLength(1);
  await page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true }).fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: CONFIRMAR }).click();
  await expect(sesiones(page)).toHaveCount(2);
  await expect(sesiones(page).first()).toContainText("Esta sesión");
  await expect(sesiones(page).nth(1)).toContainText("NavegadorDePrueba/1.0");
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toHaveCount(0);
  await medir("cuenta con dos sesiones");
  expect((await cookiesDeSesion(page)).map((c) => c.value)).not.toEqual(
    antesDeConfirmar.map((c) => c.value),
  );
  expect(await entraCon(browser, antesDeConfirmar)).toBe(false);

  // Cerrar la otra desde la lista: su petición siguiente ya no tiene sesión.
  await sesiones(page)
    .nth(1)
    .getByRole("button", { name: /^Cerrar la sesión abierta/ })
    .click();
  await expect(sesiones(page)).toHaveCount(1);
  await expect(page.getByText("Se cerró 1 sesión.")).toBeVisible();
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);

  // Vuelve a entrar allá, y desde aquí se cambia la contraseña.
  await entrar(otraPagina, PROPIETARIO);
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);
  await page.reload();
  await expect(sesiones(page)).toHaveCount(2);

  // Una contraseña de las más usadas no se acepta, y la pantalla dice por qué. No gasta un
  // intento: no se llega a probar la actual.
  await page.getByLabel("Contraseña actual").fill(PROPIETARIO.clave);
  await page.getByLabel("Contraseña nueva", { exact: true }).fill("Password123456!");
  await page.getByLabel("Repite la contraseña nueva").fill("Password123456!");
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
  await expect(page.getByText("Esa contraseña es de las más usadas")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(2);

  // Sin la contraseña actual correcta no cambia nada (un solo intento: no se traba la cuenta).
  await page.getByLabel("Contraseña actual").fill("no-es-la-clave-actual-1");
  await page.getByLabel("Contraseña nueva", { exact: true }).fill(CLAVE_NUEVA);
  await page.getByLabel("Repite la contraseña nueva").fill(CLAVE_NUEVA);
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
  await expect(page.getByText("La contraseña actual no es correcta.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(2);
  await medir("cuenta con el error de la contraseña actual");

  // La cookie de esta sesión antes del cambio, como si alguien la hubiera copiado.
  const copiada = await cookiesDeSesion(page);
  expect(copiada).toHaveLength(1);

  await page.getByLabel("Contraseña actual").fill(PROPIETARIO.clave);
  await page.getByLabel("Contraseña nueva", { exact: true }).fill(CLAVE_NUEVA);
  await page.getByLabel("Repite la contraseña nueva").fill(CLAVE_NUEVA);
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
  // La pantalla que se dibuja tras el cambio ya lee la cookie nueva: la persona sigue dentro.
  await expect(page.getByText("Tu contraseña cambió. Se cerró 1 sesión más.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(1);
  await medir("cuenta después de cambiar la contraseña");

  // La otra sesión quedó fuera; esta sigue dentro.
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(
    page.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();

  // Esta sesión estrenó token al cambiar la contraseña (ADR 0112): la cookie copiada antes del
  // cambio, puesta en un navegador aparte, ya no entra.
  const despues = await cookiesDeSesion(page);
  expect(despues.map((c) => c.value)).not.toEqual(copiada.map((c) => c.value));
  expect(await entraCon(browser, copiada)).toBe(false);

  // Con la de antes no se entra; con la nueva, sí.
  await entrar(otraPagina, PROPIETARIO);
  await expect(otraPagina.locator("#login-error")).toHaveText(
    "El correo o la contraseña no son correctos.",
  );
  await entrar(otraPagina, { ...PROPIETARIO, clave: CLAVE_NUEVA });
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);
  await otro.close();

  // Volver lleva al espacio desde el que se llegó.
  await abrirCuenta(page);
  await page.getByRole("link", { name: "Volver" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);

  // Las dos acciones quedaron en la auditoría del espacio, con su autora.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Contraseña cambiada desde la cuenta$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Sesiones cerradas por su dueño$/ })).toHaveCount(1);
  await medir("auditoría");
}

/** Un administrador cierra las sesiones de un miembro; el miembro sigue en el espacio. */
export async function cerrarSesionesDeUnMiembro(
  page: Page,
  browser: Browser,
  medir: (pantalla: string) => Promise<void>,
): Promise<void> {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);

  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await medir("miembros");
  await page
    .getByRole("button", { name: `Cerrar las sesiones abiertas de ${INVITADO.nombre}` })
    .click();
  const confirmar = page.getByRole("button", {
    name: `Confirmar: cerrar las sesiones de ${INVITADO.nombre}`,
  });
  await expect(confirmar).toBeVisible();
  await medir("miembros con la confirmación de cerrar las sesiones");
  await confirmar.click();
  await expect(
    page.getByText(`Se cerró 1 sesión de ${INVITADO.nombre}. Sigue siendo miembro del espacio.`),
  ).toBeVisible();
  await medir("miembros después de cerrar las sesiones");
  // Sigue en la lista de miembros.
  await page.reload();
  await expect(page.getByText(INVITADO.correo)).toBeVisible();

  // Su sesión ya no sirve, pero al volver a entrar sigue siendo miembro.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);
  await entrar(paginaInvitada, INVITADO);
  await paginaInvitada.waitForURL(`**/w/${ESPACIO.direccion}`);
  await expect(
    paginaInvitada.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();
  // Un editor no administra miembros: no ve la pantalla para cerrarle sesiones a nadie.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();
  await invitada.close();

  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Sesiones de un miembro cerradas$/ })).toHaveCount(1);
}

/**
 * Sin sesión, la cuenta lleva a entrar y, al entrar, vuelve a la cuenta; haber entrado recién no
 * basta para ver las sesiones. Confirma con la contraseña y las ve; si la confirmación vence con la
 * pantalla abierta, cerrar no cierra nada y la pantalla vuelve a pedirla. Después, la misma persona
 * como si entrara solo con el proveedor de identidad, en una instalación sin proveedor: sin
 * contraseña aquí ni proveedor con el que confirmar, la pantalla le dice qué salida le queda.
 */
export async function sinSesionYSoloProveedor(
  page: Page,
  browser: Browser,
  medir: (pantalla: string) => Promise<void>,
): Promise<void> {
  await completarPrimerArranque(page);
  await salir(page);

  await page.goto("/account");
  await expect(page).toHaveURL(/\/login\?next=%2Faccount$/);
  await page.getByLabel("Correo").fill(PROPIETARIO.correo);
  await page.getByLabel("Contraseña").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL("**/account");
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
  await expect(page.getByLabel("Contraseña actual")).toBeVisible();
  // Recién entró con la contraseña, y aun así la lista pide confirmar.
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  // Una segunda sesión de la misma persona, en otro navegador.
  const otro = await browser.newContext({ locale: "es-ES" });
  const otraPagina = await otro.newPage();
  await entrar(otraPagina, PROPIETARIO);
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);

  await page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true }).fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: CONFIRMAR }).click();
  await expect(sesiones(page)).toHaveCount(2);
  const cerrarLasDemas = page.getByRole("button", { name: "Cerrar las demás sesiones" });
  await expect(cerrarLasDemas).toBeVisible();

  // La confirmación vence con la pantalla ya abierta (aquí se le corre la hora a mano, con la de
  // la base): el servidor se niega, no cierra nada y la pantalla vuelve a pedir la confirmación.
  await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    await db
      .update(session)
      .set({ identifiedAt: sql`now() - interval '11 minutes'` })
      .where(inArray(session.userId, owner));
  });
  await cerrarLasDemas.click();
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await expect(cerrarLasDemas).toHaveCount(0);
  await otraPagina.reload();
  await expect(otraPagina).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}$`));
  await medir("cuenta que vuelve a pedir la confirmación");

  // Una cuenta que entra solo con el proveedor no tiene la fila de contraseña. Aquí se quita a
  // mano: la pantalla no tiene cómo hacerlo, y entrar con el proveedor no crea cuentas.
  await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    await db
      .delete(account)
      .where(and(inArray(account.userId, owner), eq(account.providerId, "credential")));
  });
  await page.reload();
  await expect(
    page.getByText(
      "Entras con el proveedor de identidad de tu organización, así que tu cuenta no tiene una contraseña aquí.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Contraseña actual")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cambiar la contraseña" })).toHaveCount(0);
  // Sin contraseña ni proveedor con el que confirmar: ni campo ni botón, y la salida que le queda.
  await expect(page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Confirmar/ })).toHaveCount(0);
  await expect(
    page.getByText(
      "Desde aquí no tienes cómo confirmar que eres tú. Si necesitas cerrar tus sesiones, pide a quien administra tu espacio que las cierre.",
    ),
  ).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await medir("cuenta de quien entra solo con el proveedor");
  await otraPagina.reload();
  await expect(otraPagina).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}$`));
  await otro.close();
}
