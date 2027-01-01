import { CURRENT_FACTORY_THEME, factoryTheme } from "@mixto/core";
import { resetInstallation, withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { abrirSeccion, completarPrimerArranque, ESPACIO, enElInicio, PROPIETARIO } from "./helpers";
import { rgb } from "./temas";

test.beforeEach(async () => {
  await resetInstallation();
});

const FONDO_CLARO = "#fef3c7";
const FONDO_OSCURO = "#1e293b";

/**
 * Changes a color of the saved theme, as the theme editor (F3) will: only the database. The change
 * goes in `custom`, with the factory theme it was made over.
 */
async function pintarTema(variante: "light" | "dark", color: string, valor: string): Promise<void> {
  await withDatabase(async (db) => {
    await db.$client.query(
      // What is saved is only differences: neither the changes nor the half (light or dark) have to
      // be there yet.
      `update theme set tokens = tokens || jsonb_build_object('custom',
         jsonb_build_object('base', $4::int) || coalesce(tokens -> 'custom', '{}'::jsonb)
         || jsonb_build_object($1::text,
              coalesce(tokens -> 'custom' -> $1::text, '{}'::jsonb)
              || jsonb_build_object($2::text, $3::text)))
       where is_default`,
      [variante, color, valor, CURRENT_FACTORY_THEME],
    );
  });
}

function variable(page: Page, nombre: string): Promise<string> {
  return page.evaluate(
    (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
    nombre,
  );
}

function fondoDelCuerpo(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

/**
 * Waits for the chosen mode to be saved. The button applies it on the screen instantly and saves it
 * afterwards, with a request to the server: reloading before that request finishes cuts it, and the
 * page comes back with the previous mode.
 */
async function modoGuardado(page: Page, modo: "light" | "dark"): Promise<void> {
  await expect
    .poll(async () => {
      const cookies = await page.context().cookies();
      return cookies.find((cookie) => cookie.name === "mixto-mode")?.value;
    })
    .toBe(modo);
}

test("cambiar el tema: un color nuevo en la base se ve en la petición siguiente, sin recompilar, en claro y en oscuro", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  expect(await variable(page, "--mx-background")).toBe(factoryTheme.light.background);
  expect(await fondoDelCuerpo(page)).toBe(rgb(factoryTheme.light.background));

  // The light background is changed in the database and reloaded: the interface changes on its own.
  await pintarTema("light", "background", FONDO_CLARO);
  await page.reload();
  expect(await variable(page, "--mx-background")).toBe(FONDO_CLARO);
  expect(await fondoDelCuerpo(page)).toBe("rgb(254, 243, 199)");

  // The appearance screen shows the saved value.
  await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
  await page.getByText(/^Ver los \d+ colores$/).click();
  await expect(page.getByText(FONDO_CLARO)).toBeVisible();

  // Going to dark uses the other half of the theme, which also comes from the database.
  await pintarTema("dark", "background", FONDO_OSCURO);
  await abrirSeccion(page, "Idioma y apariencia");
  await page.getByRole("button", { name: "Oscuro", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await modoGuardado(page, "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  expect(await variable(page, "--mx-background")).toBe(FONDO_OSCURO);
  expect(await fondoDelCuerpo(page)).toBe("rgb(30, 41, 59)");

  // The mode is saved: on going back to light the light background of the database is seen.
  await page.getByRole("button", { name: "Claro", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await modoGuardado(page, "light");
  await page.reload();
  expect(await fondoDelCuerpo(page)).toBe("rgb(254, 243, 199)");
});

test("cambiar el tema: la interfaz se ve en español e inglés", async ({ page }) => {
  await completarPrimerArranque(page);
  await enElInicio(page, PROPIETARIO);

  await abrirSeccion(page, "Idioma y apariencia");
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Language and appearance" })).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).first().click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening), / }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});
