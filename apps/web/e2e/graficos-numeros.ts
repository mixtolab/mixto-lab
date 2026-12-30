/**
 * The numbers of a chart come out with the workspace's locale and currency, not the library's way
 * (ADR 0164). The workspace writes in Spanish and the screen is in English: the library, which uses
 * the comma for thousands, would give another text. The chart goes on canvas, so each text painted
 * on it is noted.
 */
import { withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { anotarTextos, lugarDe, textos } from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const FIGURA = "Two series by period";
/** The period whose amount is not an axis mark: it only comes out in the tooltip. */
const TERCERO = "Period 3";

/** The figure of each painted amount: a text that is a number followed by its currency symbol. */
async function montos(page: Page, figura: string): Promise<string[]> {
  return (await textos(page, figura)).flatMap((texto) => {
    const monto = /^([\d.]+) \D+$/.exec(texto);
    return monto?.[1] ? [monto[1]] : [];
  });
}

export function recorridoDeLosNumerosDeLosGraficos(
  donde: string,
  medir: (page: Page) => Promise<void>,
): void {
  test(`gráficos${donde}: el eje, el aviso y el resumen escriben los números como el espacio`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await completarPrimerArranque(page);
    await withDatabase(async (db) => {
      // The currency is the one chosen on first start.
      const espacio = await db.$client.query("update workspace set locale = 'es' where slug = $1", [
        ESPACIO.direccion,
      ]);
      const personas = await db.$client.query(`update "user" set locale = 'en'`);
      if (espacio.rowCount !== 1 || !personas.rowCount) throw new Error("no se preparó el idioma");
    });
    await anotarTextos(page);
    await page.goto(`/w/${ESPACIO.direccion}/settings/appearance/charts`);
    await expect(page.getByRole("heading", { name: "Sample charts" })).toBeVisible();
    const barras = page.getByRole("figure", { name: FIGURA });

    // The amounts axis: thousands with a period and the workspace currency, without decimals.
    await expect.poll(() => montos(page, FIGURA)).toContain("40.000");
    // The heatmap does not draw figures at rest; its summary says them, without currency.
    const calor = page.getByRole("figure", { name: "Intensity by period" }).locator("[data-chart]");
    await expect(calor).toHaveAttribute("aria-label", /75\.000/);

    // The amount of the third period is not a mark, it only comes out in the tooltip. The cursor
    // goes over its label, at mid height: where it falls depends on the grid, and the center of the
    // canvas is not the center of the drawing (the labels of the amounts axis take up the left).
    expect(await montos(page, FIGURA)).not.toContain("41.000");
    await expect.poll(() => lugarDe(page, FIGURA, TERCERO)).not.toBeNull();
    const rotulo = await lugarDe(page, FIGURA, TERCERO);
    const lienzo = barras.locator("[data-chart] canvas").first();
    const caja = await lienzo.boundingBox();
    if (!rotulo || !caja) throw new Error("no se encontró el rótulo del tercer período");
    await lienzo.hover({ position: { x: rotulo.x, y: caja.height / 2 } });
    await expect.poll(() => montos(page, FIGURA)).toContain("41.000");

    await expect(barras.locator("[data-chart]")).toHaveAttribute("aria-label", /30\.500\s\D/);
    const todos = [
      ...(await textos(page, FIGURA)),
      (await calor.getAttribute("aria-label")) ?? "",
      (await barras.locator("[data-chart]").getAttribute("aria-label")) ?? "",
    ];
    // Neither the library's thousands comma nor an unwritten amount.
    expect(todos.filter((texto) => /\d,\d{3}|\b\d{5,}\b/.test(texto))).toEqual([]);
    await medir(page);
  });
}
