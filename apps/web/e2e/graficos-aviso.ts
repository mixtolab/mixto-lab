/**
 * The open tooltip stays there when the screen is asked for again with the same data. Whoever follows
 * their computer sees the colors change at once, and the screen can be asked for again at any time:
 * here that request is held until the tooltip is in view.
 */
import { withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema } from "./temas";

const RENOMBRADO = "Espacio renombrado";

/** A color only the tooltip background uses. */
const AVISO = "#3b0764";

function pixelesDelAviso(page: Page): Promise<number> {
  return page
    .getByRole("figure", { name: "Dos series por período" })
    .locator("[data-chart]")
    .evaluate((box, color) => {
      const buscado = Number.parseInt(color.slice(1), 16);
      let cuantos = 0;
      for (const canvas of box.querySelectorAll("canvas")) {
        const pixeles = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height);
        const data = pixeles?.data ?? new Uint8ClampedArray();
        for (let i = 0; i < data.length; i += 4) {
          const valor = ((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0);
          if (data[i + 3] === 255 && valor === buscado) cuantos += 1;
        }
      }
      return cuantos;
    }, AVISO);
}

export function recorridoDelAvisoAlRefrescar(donde: string): void {
  test(`gráficos${donde}: el aviso abierto sigue cuando la pantalla se pide de nuevo`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, { dark: { chartTooltip: AVISO } });
    const muestra = `/w/${ESPACIO.direccion}/settings/appearance/charts`;
    await page.goto(muestra);
    const barras = page.getByRole("figure", { name: "Dos series por período" });
    await expect(barras.locator("canvas")).toBeVisible();

    let soltar: () => void = () => {};
    const suelta = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let retenidos = 0;
    await page.route(`**${muestra}**`, async (route) => {
      if (route.request().method() === "GET") {
        retenidos += 1;
        await suelta;
      }
      await route.continue();
    });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    // The same the app asks for after saving something: this screen has nothing to save.
    await page.evaluate(() => {
      (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh();
    });
    await expect.poll(() => retenidos).toBeGreaterThan(0);
    await barras.locator("[data-chart]").hover();
    await expect.poll(() => pixelesDelAviso(page)).toBeGreaterThan(500);

    // A new workspace name only arrives with the screen asked for again: seeing it says it has been
    // applied.
    await withDatabase(async (db) => {
      await db.$client.query("update workspace set name = $1 where slug = $2", [
        RENOMBRADO,
        ESPACIO.direccion,
      ]);
    });
    soltar();
    // The name is in the desktop bar and in the phone one: the one in view counts.
    await expect(page.getByText(RENOMBRADO).filter({ visible: true }).first()).toBeVisible();
    // The effects that receive the new screen run in the frames that follow: several are looked at.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let faltan = 30;
          const cuadro = () => {
            faltan -= 1;
            if (faltan === 0) resolve();
            else requestAnimationFrame(cuadro);
          };
          requestAnimationFrame(cuadro);
        }),
    );
    expect(await pixelesDelAviso(page)).toBeGreaterThan(500);
  });
}
