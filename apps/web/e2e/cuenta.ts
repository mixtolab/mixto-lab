/**
 * The walkthrough of what Settings has of each person (ADR 0060, ADR 0382; another change, ADR 0117),
 * the same on desktop and on a phone: the person signs in from a second browser; to see and close their sessions they
 * first confirm with their password that it is them (without it they see nothing), and on
 * confirming their session gets a new token: the earlier cookie no longer gets in. They close the
 * other one from the list, sign in there again, and change their password by typing the current
 * one. The other session is left out and this one goes on, with another new token (ADR 0112).
 * Afterwards, an administrator closes the sessions of a member without removing them from the
 * workspace.
 *
 * The data is made up. The second browser introduces itself with a long name without spaces, like
 * the one any browser can send: the list shows it and it must not widen the page.
 */

import { account, session, user } from "@mixto/db";
import type { Browser } from "@playwright/test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { withDatabase } from "./db";
import { expect, type Page } from "./fixtures";
import {
  abrirPersona,
  abrirSeccion,
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  enElInicio,
  entrar,
  INVITADO,
  invitar,
  PROPIETARIO,
  salir,
} from "./helpers";

const CLAVE_NUEVA = "otra-clave-larga-inventada-77";
const NOMBRE_NUEVO = "Anaís Prueba";
const NAVEGADOR_LARGO = `NavegadorDePrueba/1.0 ${"sinespacios".repeat(30)}`;

/** The page cannot be scrolled sideways: nothing widens it beyond the window. */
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

/** Opens the account from the account menu, as the person would. */
async function abrirCuenta(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitem", { name: "Tu cuenta" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/account`);
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
}

async function irASesiones(page: Page): Promise<void> {
  await abrirSeccion(page, "Sesiones");
  await expect(page).toHaveURL(`/w/${ESPACIO.direccion}/settings/sessions`);
}

/** Opens the form to change the password, in its row of the account. */
async function abrirContrasena(page: Page): Promise<void> {
  await abrirSeccion(page, "Tu cuenta");
  await page.getByRole("button", { name: "Cambiar Contraseña", exact: true }).click();
  await expect(page.getByLabel("Contraseña actual")).toBeFocused();
}

/** Types the current password and the new one, and sends them. */
async function pedirCambio(page: Page, actual: string, nueva: string): Promise<void> {
  await page.getByLabel("Contraseña actual").fill(actual);
  await page.getByLabel("Contraseña nueva", { exact: true }).fill(nueva);
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
}

/** The field that asks for the password to confirm it is the person (SA-15, ADR 0117). */
const CLAVE_PARA_CONFIRMAR = "Tu contraseña";
const CONFIRMAR = "Confirmar que soy yo";
/** What the screen says while the session did not confirm recently who it is. */
const HAY_QUE_CONFIRMAR = "Para ver y cerrar tus sesiones, primero confirma que eres tú.";

const sesiones = (page: Page) => page.getByRole("list", { name: "Sesiones" }).getByRole("listitem");

/** A browser's session cookies, as someone would copy them. */
const cookiesDeSesion = async (page: Page) =>
  (await page.context().cookies()).filter((c) => c.name.endsWith("session_token"));

/** Puts that cookie in a separate browser and says whether one gets into the workspace with it. */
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

/** Changing the password and closing another session open in a second browser. */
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

  // Having the session is not enough: the account does not show or let sessions be closed until the
  // person confirms it is them. Having just signed in does not count.
  await abrirCuenta(page);
  await medir("cuenta");
  await irASesiones(page);
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Cerrar la sesión abierta/ })).toHaveCount(0);
  await medir("cuenta antes de confirmar");

  // With another password they see nothing (a single attempt: nothing gets locked), and the other
  // session goes on.
  await page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true }).fill("no-es-la-clave-actual-0");
  await page.getByRole("button", { name: CONFIRMAR }).click();
  await expect(page.getByText("La contraseña actual no es correcta.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await otraPagina.reload();
  await expect(otraPagina).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}$`));
  await medir("cuenta con el error de la contraseña al confirmar");

  // With the right one, the list appears: this one, marked, and that of the other browser. On
  // confirming, this session got a new token: a copy of its earlier cookie no longer gets in.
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

  // Closing the other one from the list: its next request no longer has a session.
  await sesiones(page)
    .nth(1)
    .getByRole("button", { name: /^Cerrar la sesión abierta/ })
    .click();
  await expect(sesiones(page)).toHaveCount(1);
  await expect(page.getByText("Se cerró 1 sesión.")).toBeVisible();
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);

  // Signs in there again, and from here the password is changed.
  await entrar(otraPagina, PROPIETARIO);
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);
  await page.reload();
  await expect(sesiones(page)).toHaveCount(2);

  // One of the most used passwords is not accepted, and the screen says why. It does not spend an
  // attempt: it does not get to testing the current one.
  await abrirContrasena(page);
  await medir("cuenta con el formulario de la contraseña");
  await pedirCambio(page, PROPIETARIO.clave, "Password123456!");
  await expect(page.getByText("Esa contraseña es de las más usadas")).toBeVisible();

  // Without the correct current password nothing changes (a single attempt: the account does not
  // get locked).
  await pedirCambio(page, "no-es-la-clave-actual-1", CLAVE_NUEVA);
  await expect(page.getByText("La contraseña actual no es correcta.")).toBeVisible();
  await medir("cuenta con el error de la contraseña actual");
  await irASesiones(page);
  await expect(sesiones(page)).toHaveCount(2);

  // The cookie of this session before the change, as if someone had copied it.
  const copiada = await cookiesDeSesion(page);
  expect(copiada).toHaveLength(1);

  await abrirContrasena(page);
  await pedirCambio(page, PROPIETARIO.clave, CLAVE_NUEVA);
  // The screen drawn after the change already reads the new cookie: the person stays in.
  await expect(page.getByText("Tu contraseña cambió. Se cerró 1 sesión más.")).toBeVisible();
  await medir("cuenta después de cambiar la contraseña");
  await irASesiones(page);
  await expect(sesiones(page)).toHaveCount(1);

  // The other session was left out; this one stays in.
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);
  await page.goto(`/w/${ESPACIO.direccion}`);
  await enElInicio(page, PROPIETARIO);

  // This session got a new token on changing the password (ADR 0112): the cookie copied before the
  // change, put in a separate browser, no longer gets in.
  const despues = await cookiesDeSesion(page);
  expect(despues.map((c) => c.value)).not.toEqual(copiada.map((c) => c.value));
  expect(await entraCon(browser, copiada)).toBe(false);

  // With the earlier one there is no getting in; with the new one, there is.
  await entrar(otraPagina, PROPIETARIO);
  await expect(otraPagina.locator("#login-error")).toHaveText(
    "El correo o la contraseña no son correctos.",
  );
  await entrar(otraPagina, { ...PROPIETARIO, clave: CLAVE_NUEVA });
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);
  await otro.close();

  // The name is changed in its row, and the whole app says the new one.
  await abrirCuenta(page);
  await page.getByRole("button", { name: "Cambiar Nombre", exact: true }).click();
  await page.getByLabel("Tu nombre", { exact: true }).fill(NOMBRE_NUEVO);
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cambiar Nombre", exact: true })).toBeFocused();
  await page.goto(`/w/${ESPACIO.direccion}`);
  await enElInicio(page, { ...PROPIETARIO, nombre: NOMBRE_NUEVO });

  // The addresses the account had before still lead to it (ADR 0382).
  await page.goto("/account");
  await expect(page).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}/settings/account$`));
  await page.goto("/account?reauth=failed");
  await expect(page).toHaveURL(
    new RegExp(`/w/${ESPACIO.direccion}/settings/sessions\\?reauth=failed$`),
  );

  // The three actions were left in the workspace audit, with their author.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Contraseña cambiada desde la cuenta$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Nombre cambiado desde la cuenta$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Sesiones cerradas por su dueño$/ })).toHaveCount(1);
  await medir("auditoría");
}

/** An administrator closes the sessions of a member; the member stays in the workspace. */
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
  await abrirPersona(page, INVITADO);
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
    page.getByText(`Se cerró 1 sesión de ${INVITADO.nombre}. Sigue en el espacio.`),
  ).toBeVisible();
  await medir("miembros después de cerrar las sesiones");
  // Still in the member list.
  await page.reload();
  await expect(page.getByText(INVITADO.correo)).toBeVisible();

  // Their session no longer works, but on signing in again they are still a member.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);
  await entrar(paginaInvitada, INVITADO);
  await paginaInvitada.waitForURL(`**/w/${ESPACIO.direccion}`);
  await enElInicio(paginaInvitada, INVITADO);
  // An editor does not administer members: does not see the screen to close anyone's sessions.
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
 * Without a session, the account leads to sign-in and, on signing in, goes back to the account;
 * having just signed in is not enough to see the sessions. Confirms with the password and sees
 * them; if the confirmation expires with the screen open, closing closes nothing and the screen
 * asks for it again. Afterwards, the same person as if they signed in only with the identity
 * provider, in an installation without a provider: without a password here or a provider to confirm
 * with, the screen tells them what way out they have left.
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
  await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/account`);
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
  await irASesiones(page);
  // Just signed in with the password, and even so the list asks to confirm.
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  // A second session of the same person, in another browser.
  const otro = await browser.newContext({ locale: "es-ES" });
  const otraPagina = await otro.newPage();
  await entrar(otraPagina, PROPIETARIO);
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);

  await page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true }).fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: CONFIRMAR }).click();
  await expect(sesiones(page)).toHaveCount(2);
  const cerrarLasDemas = page.getByRole("button", { name: "Cerrar las demás sesiones" });
  await expect(cerrarLasDemas).toBeVisible();

  // The confirmation expires with the screen already open (here its time is moved by hand, with the
  // database's): the server refuses, closes nothing and the screen asks for confirmation again.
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

  // An account that signs in only with the provider has no password row. Here it is removed by
  // hand: the screen has no way to do it, and signing in with the provider does not create
  // accounts.
  await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    await db
      .delete(account)
      .where(and(inArray(account.userId, owner), eq(account.providerId, "credential")));
  });
  await page.reload();
  await abrirSeccion(page, "Tu cuenta");
  await expect(page.getByText("Sin contraseña: entras solo con tu proveedor")).toBeVisible();
  // Creating one asks to confirm who they are first, and here they have nothing to do it with.
  await page.getByRole("button", { name: "Crear Contraseña" }).click();
  await expect(
    page.getByText("Desde aquí no tienes cómo confirmar que eres tú. Sal, vuelve a entrar"),
  ).toBeVisible();
  await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
  await medir("cuenta de quien entra solo con el proveedor");
  await irASesiones(page);
  // Without a password or a provider to confirm with: neither field nor button, and the way out
  // they have left.
  await expect(page.getByLabel(CLAVE_PARA_CONFIRMAR, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Confirmar/ })).toHaveCount(0);
  await expect(
    page.getByText(
      "Desde aquí no tienes cómo confirmar que eres tú. Si necesitas cerrar tus sesiones, pide a quien administra tu espacio que las cierre.",
    ),
  ).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await medir("sesiones de quien entra solo con el proveedor");
  await otraPagina.reload();
  await expect(otraPagina).toHaveURL(new RegExp(`/w/${ESPACIO.direccion}$`));
  await otro.close();
}
