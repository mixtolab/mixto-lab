/**
 * Los números de un gráfico salen con la configuración regional y la moneda del espacio, no a la
 * manera de la librería (ADR 0164). El espacio escribe en español y la pantalla está en inglés:
 * la librería, que usa la coma para los miles, daría otro texto. El gráfico va en lienzo, así que
 * se anota cada texto que se pinta en él.
 */
import { withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { anotarTextos, lugarDe, textos } from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const FIGURA = "Two series by period";
/** El período cuyo monto no es una marca del eje: solo sale en el aviso. */
const TERCERO = "Period 3";

/** La cifra de cada monto pintado: un texto que es un número seguido del símbolo de su moneda. */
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
      // La moneda es la que se eligió en el primer arranque.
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

    // El eje de montos: miles con punto y la moneda del espacio, sin decimales.
    await expect.poll(() => montos(page, FIGURA)).toContain("40.000");
    // El mapa de calor no dibuja cifras en reposo; su resumen las dice, sin moneda.
    const calor = page.getByRole("figure", { name: "Intensity by period" }).locator("[data-chart]");
    await expect(calor).toHaveAttribute("aria-label", /75\.000/);

    // El monto del tercer período no es una marca, solo sale en el aviso. El cursor va sobre su
    // rótulo, a media altura: dónde cae depende de la grilla, y el centro del lienzo no es el
    // centro del dibujo (los rótulos del eje de montos ocupan la izquierda).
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
    // Ni la coma de miles de la librería ni un monto sin escribir.
    expect(todos.filter((texto) => /\d,\d{3}|\b\d{5,}\b/.test(texto))).toEqual([]);
    await medir(page);
  });
}
