/**
 * A page in one language (ADR 0372): with the screen in English and the format of Chile, the dates
 * are said in English and the figures are written as in Chile. The server and the browser write the
 * same: the console says nothing.
 */
import en from "../messages/en.json" with { type: "json" };
import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;

test.beforeEach(async () => {
  await resetInstallation();
});

/** The words of a date that only Spanish writes: its months, how it joins two dates, its clock. */
const SPANISH =
  /\b(?:ene|abr|ago|sept|dic|enero|agosto|diciembre)\b|\d de [a-z]{3}|\d [ap]\.\s?m\./iu;

/** The page made in English, with the format of the workspace in Chile's. */
async function openSample(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await page.goto(`${HOME}/settings/general`);
  const labels = es.forms.workspace;
  await page.getByLabel(labels.formatLocale, { exact: true }).selectOption("es-CL");
  await page.getByLabel(labels.timezone, { exact: true }).selectOption("America/Santiago");
  await page.getByRole("button", { name: es.forms.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: es.forms.saved })).toBeVisible();
  const { origin } = new URL(page.url());
  await page.context().addCookies([{ name: LOCALE_COOKIE, value: "en", url: origin }]);
  await page.goto(HOME);
  await page.getByRole("button", { name: en.home.sample.action }).click();
  await page.waitForURL(`**${HOME}/p/**`);
}

/** From an empty installation to the page, and what it says. */
async function walk(page: Page): Promise<void> {
  const wrong: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") wrong.push(message.text());
  });
  page.on("pageerror", (error) => wrong.push(error.message));
  await openSample(page);

  const main = page.getByRole("main");
  // Each widget asks for its data when it comes into sight, and the line waits for all of them.
  await expect(main.getByRole("region", { name: "Last week", exact: true })).toBeVisible();
  for (const region of await main.getByRole("region").all()) {
    await region.scrollIntoViewIfNeeded();
    await expect(region.getByText("Loading data…")).toHaveCount(0);
  }
  // The line under the title: the period and when the data was read.
  const line = main.getByText(/updated today at/u);
  await expect(line).toHaveText(/^[A-Z][a-z]{2} \d.* · updated today at \d{1,2}:\d\d\s[AP]M$/u);
  await expect(main.getByText(SPANISH)).toHaveCount(0);
  // The figures are still those of Chile: a point between thousands or a comma before decimals.
  await expect(main.getByText(/\$\d{1,3}(?:\.\d{3}|,\d)/u).first()).toBeVisible();
  expect(wrong).toEqual([]);
}

test("on a computer, a page in English with the format of Chile says its dates in English", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await walk(page);
});

test("on a phone, a page in English with the format of Chile says its dates in English", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walk(page);
});
