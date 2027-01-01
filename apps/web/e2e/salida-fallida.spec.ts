import type { Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A sign-out that could not delete the session does not say the person signed out (ADR 0245).
 *
 * The sessions table changes name while sign-out is asked for: the app cannot read it or delete
 * from it, which is what happens if the database fails just there. Afterwards it comes back, and
 * the same browser signs out.
 */

test.beforeEach(async () => {
  await resetInstallation();
});

async function sinTablaDeSesiones(use: () => Promise<void>): Promise<void> {
  await withDatabase((db) => db.execute(sql`alter table session rename to session_fuera`));
  try {
    await use();
  } finally {
    await withDatabase((db) => db.execute(sql`alter table session_fuera rename to session`));
  }
}

const sesiones = () =>
  withDatabase(async (db) => {
    const found = await db.execute<{ total: number }>(
      sql`select count(*)::int as total from session`,
    );
    return found.rows[0]?.total;
  });

const tieneCookieDeSesion = async (page: Page) =>
  (await page.context().cookies()).some((cookie) => cookie.name === "mixto.session_token");

async function salidaQueFalla(page: Page, pedirSalir: () => Promise<void>): Promise<void> {
  await sinTablaDeSesiones(async () => {
    await pedirSalir();
    await page.waitForURL("**/sign-out-failed");
    await expect(page.getByRole("heading", { name: "No pudimos cerrar tu sesión" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Tu sesión sigue abierta",
    );
  });
  // The session stays in the database and the browser keeps its cookie: nothing was left halfway.
  expect(await sesiones()).toBe(1);
  expect(await tieneCookieDeSesion(page)).toBe(true);
}

async function reintentarYSalir(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Intentar salir de nuevo" }).click();
  await page.waitForURL("**/login**");
  expect(await sesiones()).toBe(0);
  expect(await tieneCookieDeSesion(page)).toBe(false);
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(page).toHaveURL(/\/login/);
}

test("con la base fallando, salir lo dice y deja volver a intentarlo", async ({ page }) => {
  await completarPrimerArranque(page);
  await salidaQueFalla(page, async () => {
    await page.getByRole("button", { name: "Menú de la cuenta" }).click();
    await page.getByRole("menuitem", { name: "Salir" }).click();
  });
  await reintentarYSalir(page);
});

test("en el teléfono, el aviso de que no se pudo salir se ve entero", async ({ page }) => {
  await completarPrimerArranque(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  const salir = page.getByRole("menuitem", { name: "Salir" });
  await expect(salir).toBeVisible();
  await salidaQueFalla(page, () => salir.click());
  await page.goto("/sign-out-failed");
  const boton = page.getByRole("button", { name: "Intentar salir de nuevo" });
  await expect(boton).toBeInViewport();
  const ancho = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(ancho).toBeLessThanOrEqual(390);
  await reintentarYSalir(page);
});
