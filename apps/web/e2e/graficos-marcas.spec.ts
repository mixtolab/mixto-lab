/**
 * Las marcas de un eje de tiempo caen en la zona del espacio, no en la del navegador (ADR 0169). El
 * navegador está en `Asia/Kolkata` (+05:30) y el espacio en `America/Santiago`: cada marca de día
 * tiene que ser una medianoche del espacio. El 6 de septiembre de 2026 no la tiene (el reloj salta
 * de las 23:59 a la 01:00), así que su marca es la 01:00. El gráfico va en lienzo: se anota cada
 * texto que se pinta en él.
 */
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation, withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { anotarTextos, textos } from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const FIGURA = "Una serie en el tiempo";
/** Un rótulo del eje: fecha y hora cortas. */
const ROTULO = /^(\d{1,2})\/9\/26, (\d{1,2}:\d{2})$/;
/** Cada día de la muestra y la hora de su primer instante en Santiago. */
const MEDIANOCHES: Record<string, string> = {
  "3": "0:00",
  "4": "0:00",
  "5": "0:00",
  "6": "1:00",
  "7": "0:00",
  "8": "0:00",
};

function recorrido(
  donde: string,
  medir: (page: Page) => Promise<void>,
  /** Cuántos rótulos tienen que caber, como poco. */
  alMenos: number,
): void {
  test(`gráficos${donde}: cada marca de día cae en la medianoche del espacio`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await completarPrimerArranque(page);
    await withDatabase(async (db) => {
      const espacio = await db.$client.query(
        "update workspace set timezone = 'America/Santiago', locale = 'es' where slug = $1",
        [ESPACIO.direccion],
      );
      if (espacio.rowCount !== 1) throw new Error("no se preparó la zona del espacio");
    });
    await anotarTextos(page);
    await page.goto(`/w/${ESPACIO.direccion}/settings/appearance/charts`);
    await expect(page.getByRole("figure", { name: FIGURA })).toBeVisible();
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toMatch(
      /^Asia\/(Kolkata|Calcutta)$/,
    );

    const rotulos = async () =>
      (await textos(page, FIGURA)).flatMap((texto) => {
        const [, dia, hora] = ROTULO.exec(texto) ?? [];
        return dia && hora ? [{ dia, hora }] : [];
      });
    await expect.poll(async () => (await rotulos()).length).toBeGreaterThanOrEqual(alMenos);
    const pintados = await rotulos();
    expect(pintados).toEqual(
      pintados.map(({ dia }) => ({ dia, hora: MEDIANOCHES[dia] ?? "ninguna" })),
    );
    await medir(page);
  });
}

test.use({ timezoneId: "Asia/Kolkata" });

test.beforeEach(async () => {
  await resetInstallation();
});

recorrido("", async () => {}, 5);

/** En teléfono (390×844): además, nada ensancha la pantalla. */
test.describe("en teléfono", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  recorrido(" en teléfono", (page) => sinDesbordeHorizontal(page, "gráficos"), 2);
});
