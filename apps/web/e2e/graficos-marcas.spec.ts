/**
 * The marks of a time axis fall in the workspace's zone, not the browser's (ADR 0169). The browser
 * is on `Asia/Kolkata` (+05:30) and the workspace on `America/Santiago`: each day mark has to be a
 * midnight of the workspace. 6 September 2026 does not have one (the clock jumps from 23:59 to
 * 01:00), so its mark is 01:00. The chart goes on canvas: each text painted on it is noted.
 */
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation, withDatabase } from "./db";
import { expect, type Page, test } from "./fixtures";
import { anotarTextos, textos } from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const FIGURA = "Una serie en el tiempo";
/** An axis label: short date and time. */
const ROTULO = /^(\d{1,2})\/9\/26, (\d{1,2}:\d{2})$/;
/** Each day of the sample and the time of its first instant in Santiago. */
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
  /** How many labels have to fit, at least. */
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

/** On a phone (390×844): besides, nothing widens the screen. */
test.describe("en teléfono", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  recorrido(" en teléfono", (page) => sinDesbordeHorizontal(page, "gráficos"), 2);
});
