import { CURRENT_FACTORY_THEME, factoryTheme } from "@mixto/core";
import { resetInstallation, withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { rgb } from "./temas";

test.beforeEach(async () => {
  await resetInstallation();
});

const FONDO_CLARO = "#fef3c7";
const FONDO_OSCURO = "#1e293b";

/**
 * Cambia un color del tema guardado, como lo hará el editor de tema (F3): solo la base. El cambio va
 * en `custom`, con el tema de fábrica sobre el que se hizo.
 */
async function pintarTema(variante: "light" | "dark", color: string, valor: string): Promise<void> {
  await withDatabase(async (db) => {
    await db.$client.query(
      // Lo guardado son solo diferencias: ni los cambios ni la mitad (claro u oscuro) tienen que
      // estar todavía.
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
 * Espera a que el modo elegido quede guardado. El menú lo aplica en la pantalla al instante y lo
 * guarda después, con una petición al servidor: recargar antes de que esa petición termine la
 * corta, y la página vuelve con el modo anterior.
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

  // Se cambia el fondo claro en la base y se recarga: la interfaz cambia sola.
  await pintarTema("light", "background", FONDO_CLARO);
  await page.reload();
  expect(await variable(page, "--mx-background")).toBe(FONDO_CLARO);
  expect(await fondoDelCuerpo(page)).toBe("rgb(254, 243, 199)");

  // La pantalla de apariencia muestra el valor guardado.
  await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
  await expect(page.getByText(FONDO_CLARO)).toBeVisible();

  // Pasar a oscuro usa la otra mitad del tema, que también viene de la base.
  await pintarTema("dark", "background", FONDO_OSCURO);
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitemradio", { name: "Oscuro" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await modoGuardado(page, "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  expect(await variable(page, "--mx-background")).toBe(FONDO_OSCURO);
  expect(await fondoDelCuerpo(page)).toBe("rgb(30, 41, 59)");

  // El modo queda guardado: al volver a claro se ve el fondo claro de la base.
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitemradio", { name: "Claro" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await modoGuardado(page, "light");
  await page.reload();
  expect(await fondoDelCuerpo(page)).toBe("rgb(254, 243, 199)");
});

test("cambiar el tema: la interfaz se ve en español e inglés", async ({ page }) => {
  await completarPrimerArranque(page);
  await expect(
    page.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitemradio", { name: "English" }).click();
  await expect(
    page.getByRole("heading", { name: `Welcome to ${ESPACIO.nombre}`, exact: false }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});
