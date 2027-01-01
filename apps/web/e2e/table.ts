/**
 * The screen of a table (ADR 0359), as the walks use it: its panels, its two views, and saving and
 * publishing what was changed.
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

const PANELS = {
  about: { way: /^De /, title: "Esta tabla" },
  reading: { way: /^Se lee /, title: "Cómo se lee" },
  values: { way: /^Valores /, title: "Valores" },
  history: { way: /^Historia$/, title: "Historia" },
} as const;
type PanelName = keyof typeof PANELS;

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });

/** The rows of the table. */
export const rowsOf = (page: Page): Locator =>
  page.getByRole("region", { name: "Filas de la tabla" });

/** Goes back from a column to the table: the line over the rows says again where it comes from. */
async function toTheTable(page: Page): Promise<void> {
  const done = button(page, "Listo");
  if ((await done.count()) > 0) await done.click();
}

/** What opens a panel. While it is open, it is pressed. */
export const wayTo = (page: Page, panel: PanelName): Locator => button(page, PANELS[panel].way);

export async function openPanel(page: Page, panel: PanelName): Promise<Locator> {
  if (panel !== "history") await toTheTable(page);
  const way = wayTo(page, panel);
  if ((await way.getAttribute("aria-pressed")) !== "true") await way.click();
  const opened = page.getByRole("region", { name: PANELS[panel].title, exact: true });
  await expect(opened).toBeVisible();
  return opened;
}

/** Chooses a column by its name, at the top of the rows. */
export async function chooseColumn(page: Page, name: string): Promise<Locator> {
  const header = rowsOf(page)
    .getByRole("columnheader")
    .getByRole("button", { name: new RegExp(`^${name}`) });
  // By its name: its bars look at their rows (ADR 0392).
  if ((await header.getAttribute("aria-pressed")) !== "true") {
    await header.getByText(name, { exact: true }).first().click();
  }
  return page.getByRole("region", { name: `Lo que se puede cambiar de ${name}` });
}

/** One of the bars over a column, by what its rows say. */
export const barOf = (page: Page, column: string, bar: RegExp): Locator =>
  rowsOf(page)
    .getByRole("listbox", { name: `Qué trae ${column}`, exact: true })
    .getByRole("option", { name: bar });

/** Who sees each column: it is reached from any of them. */
export async function openAccess(page: Page, column: string): Promise<Locator> {
  await chooseColumn(page, column);
  const opened = page.getByRole("region", { name: "Quién ve cada columna", exact: true }).first();
  if ((await opened.count()) === 0) await button(page, /^La ve /).click();
  await expect(opened).toBeVisible();
  return opened;
}

/** The query over the rows, with what runs it. */
export async function showQuery(page: Page): Promise<void> {
  const sql = button(page, "SQL");
  if ((await sql.getAttribute("aria-pressed")) !== "true") await sql.click();
}

async function versionForm(page: Page, note: string | undefined): Promise<Locator> {
  await button(page, "Publicar").first().click();
  const form = page.getByRole("form", { name: "Publicar" });
  if (note !== undefined) await form.getByLabel("Qué cambió (opcional)").fill(note);
  return form;
}

/** Publishes what is in the draft. */
export async function publish(page: Page, note?: string): Promise<void> {
  const form = await versionForm(page, note);
  await form.getByRole("button", { name: "Publicar", exact: true }).click();
}

/** Keeps the draft as a version that readers do not see yet. */
export async function keepVersion(page: Page, note?: string): Promise<void> {
  const form = await versionForm(page, note);
  await form.getByRole("button", { name: "Guardar como versión, sin publicar" }).click();
}
