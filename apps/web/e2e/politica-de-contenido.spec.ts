import { createHash } from "node:crypto";
import { FLOWS } from "./env";
import { type BrowserContext, expect, type Page, test } from "./fixtures";

/**
 * The content policy watcher (`fixtures.ts`, ADR 0058) sees what the policy blocks. Here what an
 * injection would leave is added on purpose to a real response of the app, with its policy intact:
 * a script, a style tag and a `style` attribute, without a nonce. It is checked that they do not
 * run and that the watcher saw them, on the walkthrough's page and in a context opened apart. If
 * the watcher stopped seeing, this walkthrough fails and the others could not take a clean console
 * as good.
 *
 * It is not injected with `page.evaluate`: what runs that way comes from the browser tools, which
 * skip the policy.
 */

/**
 * Mark of what is injected. The page event copies the beginning of what it blocked (the policy
 * carries `'report-sample'`); the console warning does not copy it, but brings its sha256
 * fingerprint.
 */
const MARCA = "canario";
/** An address that does not exist: the app responds its "not found" page, with its policy. */
const RUTA = "/pagina-que-no-existe";

const SCRIPT = `/*${MARCA}*/document.title = "corrio";`;
const ESTILO = `/*${MARCA}*/ body { outline: 3px solid; }`;
const ATRIBUTO = `--${MARCA}: 1; display: none`;
const INYECCION =
  `<script>${SCRIPT}</script>` +
  `<style>${ESTILO}</style>` +
  `<p id="${MARCA}" style="${ATRIBUTO}">${MARCA}</p>`;

const HUELLAS = [SCRIPT, ESTILO, ATRIBUTO].map(
  (texto) => `'sha256-${createHash("sha256").update(texto).digest("base64")}'`,
);

/**
 * The warning is about something injected here: it carries the mark or the fingerprint of one of
 * the three things.
 */
function esInyectado(aviso: string): boolean {
  return aviso.includes(MARCA) || HUELLAS.some((huella) => aviso.includes(huella));
}

async function inyectarEnLaPagina(context: BrowserContext): Promise<void> {
  await context.route(`**${RUTA}`, async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({ response, body: html.replace("</body>", `${INYECCION}</body>`) });
  });
}

/**
 * Waits for the watcher to see the three injected things, in the warnings `avisos()` gives, through
 * its two paths: the page event and the console.
 */
async function comprobar(avisos: () => string[], pagina: Page) {
  const vio = (directiva: string) => () =>
    avisos().some((aviso) => aviso.includes(directiva) && aviso.includes(MARCA));
  await expect.poll(vio("script-src")).toBe(true);
  await expect.poll(vio("style-src-elem")).toBe(true);
  await expect.poll(vio("style-src-attr")).toBe(true);
  for (const huella of HUELLAS) {
    await expect
      .poll(() =>
        avisos().some((aviso) => aviso.startsWith("consola de") && aviso.includes(huella)),
      )
      .toBe(true);
  }
  // Nothing of what was injected had any effect.
  expect(await pagina.title()).not.toBe("corrio");
  await expect(pagina.locator(`#${MARCA}`)).toBeVisible();
}

test("el vigilante ve lo que la política bloquea, también en un contexto abierto aparte", async ({
  page,
  context,
  browser,
  avisosDePolitica,
}) => {
  await inyectarEnLaPagina(context);
  await page.goto(RUTA, { waitUntil: "load" });
  await comprobar(() => avisosDePolitica, page);

  const aparte = await browser.newContext({ locale: "es-ES" });
  try {
    await inyectarEnLaPagina(aparte);
    const otra = await aparte.newPage();
    const antes = avisosDePolitica.length;
    await otra.goto(`${FLOWS.url}${RUTA}`, { waitUntil: "load" });
    await comprobar(() => avisosDePolitica.slice(antes), otra);
  } finally {
    await aparte.close();
  }
  await page.close();
  // It was already checked that the watcher saw them: only those provoked here are left, and they
  // are dropped.
  const ajenos = avisosDePolitica.filter((aviso) => !esInyectado(aviso));
  expect(ajenos).toEqual([]);
  avisosDePolitica.length = 0;
});
