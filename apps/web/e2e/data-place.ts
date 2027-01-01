/** What the walks of the one place for data share (ADR 0389), and those that only pass by it. */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import type { Page } from "./fixtures";
import { ESPACIO } from "./helpers";

const texts = es.data;

export const DATA = `/w/${ESPACIO.direccion}/data`;

/** The tables of a model, or those of none. */
export const block = (page: Page, name: string = texts.loose): Locator =>
  page.getByRole("region", { name, exact: true });

/** A table in its block. */
export const tableIn = (scope: Locator, name: string): Locator =>
  scope
    .getByRole("listitem")
    .filter({ has: scope.page().getByRole("link", { name, exact: true }) });

/** Where the data comes from: choosing one leaves only what comes from it. */
export const source = (page: Page, name: string): Locator =>
  page
    .getByRole("navigation", { name: texts.sources, exact: true })
    .getByRole("button", { name: new RegExp(`^${name}`) });

/** The line that says how all of it stands. */
export const state = (page: Page): Locator =>
  page.getByRole("region", { name: texts.state, exact: true });

export const search = (page: Page): Locator => page.getByRole("searchbox", { name: texts.search });

/** Goes to the place for data by the menu, as a person would. */
export async function openData(page: Page): Promise<void> {
  await page.getByRole("link", { name: es.nav.data, exact: true }).first().click();
  await page.waitForURL(`**${DATA}`);
}
