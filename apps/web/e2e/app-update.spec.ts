/**
 * The desktop app tells the page that there is a newer version (ADR 0319). Here the app is played by the
 * test: it leaves in the window what the program would leave.
 */
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

const news = {
  es: [{ title: "Tablas", text: "elige el orden y cuántas filas" }],
  en: [{ title: "Tables", text: "choose the order and how many rows" }],
};

const says = (page: Page, what: object | null) =>
  page.evaluate((told) => {
    Object.assign(window, { mixtoUpdate: told });
    window.dispatchEvent(new Event("mixto-update"));
  }, what);

test("una versión nueva de la app dice qué trae desde que empieza a bajar, y su botón la instala", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(`/w/${ESPACIO.direccion}`);
  const button = page.getByRole("button", { name: "Nueva versión" });
  const box = page.getByRole("dialog", { name: "Mixto Lab 0.3.0" });
  const bar = box.getByRole("progressbar");
  const restart = box.getByRole("link", { name: "Reiniciar y actualizar" });
  // In a browser there is nothing: the search box is already there and the button is not.
  await expect(page.getByRole("button", { name: /Buscar o ir a/ })).toBeVisible();
  await expect(button).toHaveCount(0);

  const version = { version: "0.3.0", current: "0.2.0", news };
  await says(page, { ...version, percent: 45 });
  await button.click();
  await expect(bar).toHaveAttribute("aria-valuenow", "45");
  await expect(box).toContainText(/45\s%/);
  await expect(restart).toHaveCount(0);
  await expect(box).toContainText("tienes la 0.2.0");
  await expect(box.getByRole("listitem")).toHaveText(["Tablas · elige el orden y cuántas filas"]);
  // Its height on the page, and not on the screen: there it is still growing while it opens.
  const height = () => box.evaluate((one: HTMLElement) => one.offsetHeight);
  const tall = await height();

  // It finishes arriving with the box open: the same place now offers to put it in place.
  await says(page, { ...version, percent: null });
  await expect(bar).toHaveCount(0);
  await expect(restart).toHaveAttribute("href", "mixto-app:restart");
  expect(await height()).toBe(tall);
  // Whoever prefers to go on keeps the button for later.
  await box.getByRole("button", { name: "Al cerrar" }).click();
  await expect(box).toHaveCount(0);
  await expect(button).toBeVisible();

  // It could not be brought after all: it is no longer announced.
  await says(page, null);
  await expect(button).toHaveCount(0);
});
