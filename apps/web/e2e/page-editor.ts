/** The parts of the editor of a page (ADR 0388), by what a person calls them. */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { expect, type Page } from "./fixtures";

const { strip, data, editor, panel, starting } = es.pages;

/** The drawn page. */
export const drawnPage = (page: Page): Locator =>
  page.getByRole("region", { name: editor.previewLabel });

/** The charts an empty page starts with (ADR 0369). */
export const startingCharts = (page: Page): Locator =>
  page.getByRole("region", { name: starting.label, exact: true });

/** The data beside it. */
export const dataList = (page: Page): Locator =>
  page.getByRole("region", { name: data.label, exact: true });

/** One piece of data of the list: beside its name, a row says where it is in use. */
export const datum = (page: Page, name: string): Locator =>
  dataList(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });

/** What the chosen chart shows, over the page. */
export const chartStrip = (page: Page, chart: string): Locator =>
  page.getByRole("region", { name: strip.label.replace("{name}", chart), exact: true });

/** How the chosen chart looks. */
export const chartLook = (page: Page, type: string): Locator =>
  page.getByRole("region", { name: panel.label.replace("{name}", type), exact: true });

/**
 * Opens what goes beside the page, if it is not open already. What is touched while the page is still
 * getting ready is lost, so it is touched until it answers.
 */
export async function openTool(page: Page, name: string): Promise<void> {
  const tool = page.getByRole("button", { name, exact: true });
  await expect(async () => {
    if ((await tool.getAttribute("aria-pressed")) !== "true") await tool.click();
    await expect(tool).toHaveAttribute("aria-pressed", "true", { timeout: 2000 });
  }).toPass();
}
