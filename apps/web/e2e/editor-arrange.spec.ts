/**
 * A widget is moved and resized on the drawn page, with the keyboard and with the pointer, and it is
 * undone and saved (ADR 0352). Everything is made up.
 */
import type { Page } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { publicarVentas } from "./modelos";

const FUENTE = { nombre: "recorrido_arrange", clave: "clave-inventada-arrange-7" };
const RAIZ = `/w/${ESPACIO.direccion}`;
const API = `/api/w/${ESPACIO.direccion}`;

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

/** Two tables side by side, or one under the other inside a section. */
async function createPage(page: Page, inSection = false): Promise<string> {
  const list = await page.request.get(`${API}/datasets`);
  const sales = ((await list.json()) as { id: string; name: string }[]).find(
    (one) => one.name === "Ventas",
  );
  if (sales === undefined) throw new Error("no dataset");
  const widget = (id: string, title: string, x: number, y: number) => ({
    id,
    type: "table",
    typeVersion: 1,
    title,
    layout: {
      phone: { x: 0, y, w: 12, h: 3 },
      tablet: { x, y: 0, w: 6, h: 3 },
      desktop: { x, y: 0, w: 6, h: 3 },
    },
    options: {},
    data: {
      dataset: "sales",
      params: {},
      shape: { groupBy: ["tienda"], measures: [{ name: "total", agg: "sum", field: "monto" }] },
      slots: { columns: ["tienda", "total"] },
    },
  });
  const whole = { x: 0, y: 0, w: 12, h: 8 };
  const inside = (one: ReturnType<typeof widget>, y: number) => {
    const box = { x: 0, y, w: 12, h: 3 };
    const parent = { widget: "section", area: "body" };
    return { ...one, layout: { parent, phone: box, tablet: box, desktop: box } };
  };
  const side = [widget("first", "First", 0, 0), widget("second", "Second", 6, 3)] as const;
  const widgets = inSection
    ? [
        {
          id: "section",
          type: "section",
          typeVersion: 1,
          layout: { phone: whole, tablet: whole, desktop: whole },
          options: {},
        },
        inside(side[0], 0),
        inside(side[1], 3),
      ]
    : side;
  const created = await page.request.post(`${API}/pages`, {
    data: {
      name: "Arrange",
      slug: "arrange",
      document: {
        schemaVersion: 3,
        title: "Arrange",
        datasets: { sales: { id: sales.id } },
        models: {},
        variables: {},
        widgets,
      },
    },
  });
  const body = (await created.json()) as { page: { id: string } };
  expect(created.status(), JSON.stringify(body)).toBe(201);
  return `${RAIZ}/pages/${body.page.id}`;
}

const label = (text: string, name: string) => text.replace("{name}", name);

test("a widget is moved and resized with the keyboard and the pointer", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await page.goto(await createPage(page));
  const first = page.getByRole("region", { name: "First", exact: true });
  const second = page.getByRole("region", { name: "Second", exact: true });
  const place = async () => {
    const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
    if (!a || !b) throw new Error("not drawn");
    return { a, b, apart: { x: b.x - a.x, y: b.y - a.y } };
  };
  await expect(second).toBeVisible();
  const start = await place();
  expect(start.apart.y).toBeCloseTo(0, 0);

  // With the keyboard: the way in, the handle, the arrows.
  const select = page.getByRole("button", { name: label(es.viewer.configure, "First") });
  await select.focus();
  await page.keyboard.press("Enter");
  const move = page.getByRole("button", { name: label(es.pages.arrange.move, "First") });
  await move.focus();
  await page.keyboard.press("ArrowRight");
  // It takes the place it moved to, and what it lands on goes below.
  await expect.poll(async () => (await place()).apart.y).toBeGreaterThan(300);
  await expect(move).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await place()).apart.y).toBeLessThan(-300);
  await page.screenshot({ path: test.info().outputPath("moved.png"), scale: "css" });

  // Undone step by step.
  const undo = page.getByRole("button", { name: es.pages.editor.undo });
  await undo.click();
  await undo.click();
  await expect.poll(async () => (await place()).apart.y).toBeCloseTo(0, 0);
  await expect(undo).toBeDisabled();

  // With the pointer: two columns narrower, and one drag is one step to undo.
  const resize = page.getByRole("button", { name: label(es.pages.arrange.resize, "First") });
  const grip = await resize.boundingBox();
  if (!grip) throw new Error("no handle");
  const column = start.apart.x / 6;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x - 2 * column, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await place()).a.width).toBeLessThan(start.a.width - 1.5 * column);
  await page.screenshot({ path: test.info().outputPath("resized.png"), scale: "css" });

  // Saved, it is still so.
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByText(es.pages.editor.saved)).toBeVisible();
  await page.reload();
  await expect(second).toBeVisible();
  expect((await place()).a.width).toBeLessThan(start.a.width - 1.5 * column);
});

test("inside a section, the handle keeps the focus while its widget changes order", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await page.goto(await createPage(page, true));
  const first = page.getByRole("region", { name: "First", exact: true });
  const second = page.getByRole("region", { name: "Second", exact: true });
  const below = async () => {
    const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
    return (a?.y ?? 0) - (b?.y ?? 0);
  };
  await page.getByRole("button", { name: label(es.viewer.configure, "First") }).focus();
  await page.keyboard.press("Enter");
  const move = page.getByRole("button", { name: label(es.pages.arrange.move, "First") });
  await move.focus();
  for (const [key, side] of [
    ["ArrowDown", 1],
    ["ArrowUp", -1],
    ["ArrowDown", 1],
  ] as const) {
    await page.keyboard.press(key);
    await expect.poll(async () => Math.sign(await below())).toBe(side);
    // With the change, or as it was saved: the place it is in says that the page was drawn again.
    const changed = page.getByText(es.pages.editor.unsaved, { exact: true });
    if (side === 1) await expect(changed).toBeVisible();
    else await expect(changed).toBeHidden();
    await expect(move).toBeFocused();
  }
});
