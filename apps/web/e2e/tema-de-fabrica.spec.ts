/**
 * On changing the factory theme, a workspace that had changed its own looks the same until someone
 * accepts the new one, and before accepting sees which texts would stop being readable (ADR 0276).
 *
 * The factory theme has really changed already: here a theme is saved as an earlier app left it and
 * opened with today's.
 */
import { factoryTheme, factoryThemeV3 } from "@mixto/core";
import { resetInstallation, withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { rgb } from "./temas";

test.beforeEach(async () => {
  await resetInstallation();
});

const APARIENCIA = `/w/${ESPACIO.direccion}/settings/appearance`;
const TITULO = "Hay un tema de fábrica nuevo";
/** A gray for the primary button text, chosen when that button was almost black. */
const PROPIO = "#a8a29a";

/** Leaves the workspace theme as an earlier app saved it. */
async function guardadoAntes(documento: Record<string, unknown>): Promise<void> {
  await withDatabase(async (db) => {
    const done = await db.$client.query("update theme set tokens = $1::jsonb where is_default", [
      JSON.stringify(documento),
    ]);
    expect(done.rowCount).toBe(1);
  });
}

const fondo = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const variable = (page: Page, nombre: string) =>
  page.evaluate(
    (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
    nombre,
  );

test("un tema con cambios se queda como estaba hasta que alguien acepta el de fábrica nuevo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await guardadoAntes({ schemaVersion: 3, light: { primaryForeground: PROPIO } });

  await page.goto(APARIENCIA);
  expect(await fondo(page)).toBe(rgb(factoryThemeV3.light.background));
  expect(await variable(page, "--mx-primary-foreground")).toBe(PROPIO);

  // The notice says what would stop being readable, with today's contrast and the one it would
  // have.
  const aviso = page.getByRole("region", { name: TITULO });
  await expect(aviso.getByText("no se lee bien")).toBeVisible();
  await expect(aviso.getByText("Hoy se leen bien todas.")).toBeVisible();
  await expect(aviso.getByRole("listitem").filter({ visible: true })).toHaveCount(1);
  await expect(aviso.getByRole("listitem").filter({ visible: true })).toContainText(
    "Texto sobre principal / Principal",
  );

  // Looking changes nothing: on loading again, it stays the same.
  await page.reload();
  expect(await fondo(page)).toBe(rgb(factoryThemeV3.light.background));

  await aviso.getByRole("button", { name: "Pasar al tema de fábrica nuevo" }).click();
  await expect(page.getByText("El espacio ya usa el tema de fábrica nuevo")).toBeVisible();
  await expect(aviso).toHaveCount(0);
  await expect.poll(() => fondo(page)).toBe(rgb(factoryTheme.light.background));
  // What is theirs is kept.
  expect(await variable(page, "--mx-primary-foreground")).toBe(PROPIO);

  await page.reload();
  expect(await fondo(page)).toBe(rgb(factoryTheme.light.background));
  await expect(page.getByRole("region", { name: TITULO })).toHaveCount(0);

  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  await expect(
    page.getByRole("listitem").filter({ hasText: "Tema de fábrica nuevo aceptado" }),
  ).toHaveCount(1);
});

test("si el tema cambió mientras alguien miraba el aviso, aceptar no lo pisa y lo dice", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await guardadoAntes({ schemaVersion: 3, radius: 12 });
  await page.goto(APARIENCIA);
  const aviso = page.getByRole("region", { name: TITULO });
  await expect(aviso).toBeVisible();

  await guardadoAntes({ schemaVersion: 3, radius: 14 });
  await aviso.getByRole("button", { name: "Pasar al tema de fábrica nuevo" }).click();
  await expect(aviso.getByRole("alert")).toContainText("El tema cambió mientras lo mirabas");
  await page.reload();
  expect(await fondo(page)).toBe(rgb(factoryThemeV3.light.background));
  expect(await variable(page, "--mx-radius")).toBe("14px");
});

test("un tema sin cambios sigue al de fábrica de hoy y no muestra ningún aviso", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await guardadoAntes({ schemaVersion: 3 });
  await page.goto(APARIENCIA);
  expect(await fondo(page)).toBe(rgb(factoryTheme.light.background));
  await expect(page.getByRole("heading", { name: "Claro", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: TITULO })).toHaveCount(0);
});
