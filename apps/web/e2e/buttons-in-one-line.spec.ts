/**
 * The text of a button stays inside the button. Its height is that of one line, so when the field
 * beside it took its room the second line was drawn outside («Copiar enlace», in an invitation).
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, invitar } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;
const WIDTHS: readonly (readonly [number, (page: Page) => Promise<void>])[] = [
  [1280, (page) => page.setViewportSize({ width: 1280, height: 900 })],
  [820, (page) => page.setViewportSize({ width: 820, height: 900 })],
  [390, (page) => page.setViewportSize({ width: 390, height: 900 })],
  [320, (page) => page.setViewportSize({ width: 320, height: 900 })],
];
const SCREENS = [
  "",
  "/pages",
  "/pages/new",
  "/data",
  "/data/bring",
  "/datasets/new",
  "/usage",
  "/connections/new",
  "/settings/account",
  "/settings/preferences",
  "/settings/sessions",
  "/settings/general",
  "/settings/sign-in",
  "/settings/appearance",
  "/settings/agents",
  "/settings/analyst",
  "/settings/audit",
  "/settings/members",
];

test.beforeEach(async () => {
  await resetInstallation();
});

/** The buttons whose text is drawn outside them, with how far, and what goes off to the side. */
const outside = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const button of document.querySelectorAll<HTMLElement>("button, a, label")) {
      if (!getComputedStyle(button).display.endsWith("flex") || !button.checkVisibility()) continue;
      const box = button.getBoundingClientRect();
      const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (texts.nextNode()) {
        const parent = texts.currentNode.parentElement;
        // What only a screen reader hears measures one pixel.
        if (parent === null || parent.getBoundingClientRect().width <= 1) continue;
        range.selectNodeContents(texts.currentNode);
        const { top, bottom, left, right, width } = range.getBoundingClientRect();
        if (width === 0) continue;
        const cut = getComputedStyle(parent).overflowX === "hidden";
        const over = Math.max(
          box.top - top,
          bottom - box.bottom,
          cut ? 0 : Math.max(box.left - left, right - box.right),
        );
        if (over > 1) found.push(`«${button.textContent?.trim()}» ${Math.round(over)} px`);
      }
    }
    const { scrollWidth, clientWidth } = document.documentElement;
    if (scrollWidth > clientWidth) found.push(`the screen, ${scrollWidth - clientWidth} px`);
    return found;
  });

test("no button draws its text outside itself", async ({ page }) => {
  test.slow();
  await completarPrimerArranque(page);
  const found: string[] = [];
  const look = async (screen: string) => {
    for (const [width, resize] of WIDTHS) {
      await resize(page);
      for (const one of await outside(page)) found.push(`${screen || "home"} at ${width}: ${one}`);
    }
  };
  for (const screen of SCREENS) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${HOME}${screen}`);
    await expect(page.getByRole("heading").first()).toBeVisible();
    await look(screen);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await invitar(page, "beto@ejemplo.test", "Editor");
  const copy = page.getByRole("button", { name: es.settings.invitations.copy, exact: true });
  await expect(copy).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("invitation.png"), scale: "css" });
  await look("an invitation");
  await page.setViewportSize({ width: 1280, height: 900 });
  // The field gives way, and the button keeps the room its text needs.
  const [button, field] = [
    await copy.boundingBox(),
    await page.locator("#invite-link").boundingBox(),
  ];
  expect(button?.height).toBe(field?.height);
  expect(found).toEqual([]);
});
