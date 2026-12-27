/**
 * El aviso abierto sigue ahí cuando la pantalla se pide de nuevo con los mismos datos. Elegir un
 * modo cambia los colores al instante y recién después vuelve a pedir la pantalla: aquí ese pedido
 * se retiene hasta que el aviso está a la vista.
 */
import { withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema } from "./temas";

const RENOMBRADO = "Espacio renombrado";

/** Un color que solo usa el fondo del aviso. */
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
    await page.getByRole("button", { name: "Menú de la cuenta" }).click();
    await page.getByRole("menuitemradio", { name: "Oscuro" }).click();
    await expect.poll(() => retenidos).toBeGreaterThan(0);
    await barras.locator("[data-chart]").hover();
    await expect.poll(() => pixelesDelAviso(page)).toBeGreaterThan(500);

    // Un nombre nuevo del espacio solo llega con la pantalla pedida de nuevo: verlo dice que ya
    // se aplicó.
    await withDatabase(async (db) => {
      await db.$client.query("update workspace set name = $1 where slug = $2", [
        RENOMBRADO,
        ESPACIO.direccion,
      ]);
    });
    soltar();
    // El nombre está en la barra de escritorio y en la de teléfono: vale la que está a la vista.
    await expect(page.getByText(RENOMBRADO).filter({ visible: true }).first()).toBeVisible();
    // Los efectos que reciben la pantalla nueva corren en los cuadros que siguen: se miran varios.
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
