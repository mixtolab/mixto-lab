import es from "../messages/es.json" with { type: "json" };
import { DATA, source } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

type Locator = ReturnType<Page["locator"]>;

/**
 * The icons of the connectors are seen in light and dark, on the two screens that show them: the
 * drawing is measured on the screen, pixel by pixel, because the HTML does not say which color an
 * image ends up with.
 */
const BASE = `/w/${ESPACIO.direccion}/connections`;
/** The minimum WCAG asks of a drawing that conveys something (1.4.11). */
const MINIMUM = 3;

/** The contrast between the icon's background and the point of its drawing that stands out most. */
async function contrast(reader: Page, icon: Locator): Promise<number> {
  const png = (await icon.screenshot()).toString("base64");
  return reader.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(bitmap, 0, 0);
    const luminance = (x: number, y: number) => {
      const [r = 0, g = 0, b = 0] = [...context.getImageData(x, y, 1, 1).data].map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // Halfway down the left edge there is background and no drawing, with or without a frame.
    const ground = luminance(2, Math.floor(bitmap.height / 2));
    let best = 1;
    for (let y = 6; y < bitmap.height - 6; y += 1) {
      for (let x = 6; x < bitmap.width - 6; x += 1) {
        const ink = luminance(x, y);
        best = Math.max(best, (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05));
      }
    }
    return best;
  }, png);
}

const iconOf = (scope: Locator) => scope.locator("[aria-hidden]").first();

test("the icons of the connectors are seen in light and dark", async ({ page, context }) => {
  await resetInstallation();
  await completarPrimerArranque(page);
  const created = await page.request.post(`/api/w/${ESPACIO.direccion}/connections`, {
    data: { connectorId: "files", name: "Planillas", config: {} },
  });
  expect(created.status(), await created.text()).toBe(201);
  const reader = await context.newPage();

  const seen: Record<string, number> = {};
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await page.goto(`${BASE}/new`);
    for (const name of [/^Archivos \(CSV/, /^Archivo remoto/, /PostgreSQL/]) {
      const link = page.getByRole("link", { name });
      seen[`${mode} ${name}`] = await contrast(reader, iconOf(link));
    }
    await page.goto(DATA);
    await source(page, "Planillas").click();
    await page.getByRole("link", { name: es.data.settings, exact: true }).last().click();
    await expect(page.getByRole("heading", { level: 1, name: "Planillas" })).toBeVisible();
    const header = page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) });
    seen[`${mode} detail`] = await contrast(reader, header.locator("[aria-hidden].size-8").first());
  }
  expect(Object.entries(seen).filter(([, value]) => value < MINIMUM)).toEqual([]);
});
