/**
 * How much each page is used (ADR 0401), from an installation with nothing: the page is opened by who
 * made it and by a guest, and the screen of use tells it. Looking at the list, with its links
 * prepared, or at the editor is not opening. Then time passes, and the page nobody opens is found.
 */
import { sql } from "drizzle-orm";
import en from "../messages/en.json" with { type: "json" };
import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { resetInstallation, withDatabase } from "./db";
import { type BrowserContext, expect, type Page, test } from "./fixtures";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;
const SAMPLE = `${HOME}/p/metas-del-trimestre`;
const NAME = "Metas del trimestre";

test.beforeEach(async () => {
  await resetInstallation();
});

/** The openings a context notes, as they are sent. */
function openings(context: BrowserContext): string[] {
  const sent: string[] = [];
  context.on("response", (response) => {
    if (response.url().endsWith("/opened")) sent.push(`${response.status()}`);
  });
  return sent;
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** As if it had been counting for 200 days and the last opening was 40 days ago. */
const timePasses = () =>
  withDatabase(async (db) => {
    await db.execute(sql`update workspace set usage_since = now() - interval '200 days'`);
    await db.execute(sql`update page_open set opened_at = opened_at - interval '40 days'`);
  });

test("an opening is counted once, and looking at the list or the editor is not one", async ({
  page,
  browser,
}) => {
  const sent = openings(page.context());
  await completarPrimerArranque(page);
  await page.goto(`${HOME}/usage`);
  await expect(page.getByRole("heading", { name: es.usage.emptyTitle })).toBeVisible();

  await page.goto(HOME);
  await page.getByRole("button", { name: es.home.sample.action }).click();
  await page.waitForURL(`**${SAMPLE}**`);
  await expect.poll(() => sent).toEqual(["204"]);

  // The list prepares the pages it links to, and the side bar too: nobody opened them.
  const prepared: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(SAMPLE) && request.headers()["next-router-prefetch"] !== undefined) {
      prepared.push(request.url());
    }
  });
  await page.goto(`${HOME}/pages`);
  const link = page.getByRole("table").getByRole("link", { name: NAME, exact: true });
  await link.hover();
  await expect.poll(() => prepared.length).toBeGreaterThan(0);
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: es.pages.list.editPage.replace("{name}", NAME) }).click();
  await page.waitForURL(/\/pages\/[0-9a-f-]{36}/);
  await expect(page.getByRole("region", { name: es.pages.editor.previewLabel })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(sent).toEqual(["204"]);

  // A guest opens it. They can look at pages and not at who uses them.
  const invitation = await invitar(page, INVITADO.correo, es.roles.viewer);
  const guest = await browser.newContext();
  const guestSent = openings(guest);
  const other = await guest.newPage();
  await aceptarInvitacion(other, invitation, INVITADO);
  await other.goto(`${HOME}/pages`);
  await expect(other.getByRole("link", { name: NAME }).first()).toBeVisible();
  await expect(other.getByRole("link", { name: es.pages.list.usage })).toHaveCount(0);
  await other.goto(`${HOME}/usage`);
  await expect(other.getByRole("heading", { name: es.states.forbiddenTitle })).toBeVisible();
  await other.goto(SAMPLE);
  await expect.poll(() => guestSent).toEqual(["204"]);
  await guest.close();

  await page.goto(`${HOME}/pages`);
  await page.getByRole("link", { name: es.pages.list.usage }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^Todas las páginas se han abierto desde el / }),
  ).toBeVisible();
  // It is the first day: nothing older than today can be asked, so nothing older is offered.
  await expect(page.getByRole("button", { name: es.usage.limits.d30, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: new RegExp(`^${NAME}: 2 veces`) }).click();
  const facts = page.getByRole("dialog", { name: NAME });
  await expect(facts.getByText(es.usage.people).locator("..")).toHaveText(/2$/);
  await expect(facts.getByText(es.usage.ready).locator("..")).toHaveText(/\d s$/);

  await page.goto(`${HOME}/settings/members`);
  await page.getByRole("button", { name: `Cambiar ${INVITADO.nombre}` }).click();
  await expect(page.getByText(es.settings.members.seenToday)).toBeVisible();
});

async function leftBehind(page: Page, texts: typeof es.usage, wide: boolean): Promise<void> {
  const limit = (name: string) =>
    page.getByRole("group", { name: texts.limit }).getByRole("button", { name, exact: true });
  await page.goto(`${HOME}/usage`);
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(
    texts === es.usage
      ? "La única página no la abrió nadie en 30 días"
      : "Nobody opened the only page in 30 days",
  );
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  const row = page.getByRole("table").getByRole("row").filter({ hasText: NAME });
  await expect(row).toBeVisible();

  await limit(texts.limits.d90).click();
  await expect(title).toHaveText(texts.all.replace("{days}", texts.limits.d90));
  await expect(page.getByRole("table")).toHaveCount(0);

  const slider = page.getByRole("slider", { name: texts.limit });
  if (wide) {
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(limit(texts.limits.d30)).toHaveAttribute("aria-pressed", "true");
    const from = await slider.boundingBox();
    if (!from) throw new Error("the limit is not drawn");
    const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 2_000, at.y, { steps: 5 });
    await page.mouse.up();
    await expect(limit(texts.limits.d7)).toHaveAttribute("aria-pressed", "true");
  } else {
    await expect(slider).toHaveCount(0);
    await limit(texts.limits.d7).click();
  }

  // What was left behind is opened in its editor: looking whether it is of use is not using it.
  await page
    .getByRole("button", { name: new RegExp(`^${NAME}`) })
    .first()
    .click();
  const facts = page.getByRole("dialog", { name: NAME });
  await expect(facts.getByRole("link", { name: texts.edit, exact: true })).toBeVisible();
  await expect(facts.getByRole("link", { name: texts.open, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(facts).toHaveCount(0);
  await row.getByRole("link", { name: NAME, exact: true }).click();
  await page.waitForURL(/\/pages\/[0-9a-f-]{36}/);
}

/** A page opened once and then forgotten is found, in both languages. */
async function forgottenPage(page: Page, wide: boolean) {
  const sent = openings(page.context());
  await completarPrimerArranque(page);
  await page.getByRole("button", { name: es.home.sample.action }).click();
  await page.waitForURL(`**${SAMPLE}**`);
  await expect.poll(() => sent).toEqual(["204"]);
  await timePasses();

  await leftBehind(page, es.usage, wide);
  const { origin } = new URL(page.url());
  await page.context().addCookies([{ name: LOCALE_COOKIE, value: "en", url: origin }]);
  await leftBehind(page, en.usage, wide);
  expect(sent).toEqual(["204"]);
}

test("on a computer, the page nobody opens any more is found, in both languages", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await forgottenPage(page, true);
});

test("on a phone, the page nobody opens any more is found, in both languages", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await forgottenPage(page, false);
});
