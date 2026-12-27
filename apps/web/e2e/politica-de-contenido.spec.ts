import { createHash } from "node:crypto";
import { FLOWS } from "./env";
import { type BrowserContext, expect, type Page, test } from "./fixtures";

/**
 * El vigilante de la política de contenido (`fixtures.ts`, ADR 0058) ve lo que la política
 * bloquea. Aquí se agrega a propósito, a una respuesta real de la app y con su política intacta,
 * lo que dejaría una inyección: un script, una etiqueta de estilo y un atributo `style`, sin nonce.
 * Se comprueba que no corren y que el vigilante los vio, en la página del recorrido y en un
 * contexto abierto aparte. Si el vigilante dejara de ver, este recorrido falla y los demás no
 * podrían dar por buena una consola limpia.
 *
 * No se inyecta con `page.evaluate`: lo que corre por ahí viene de las herramientas del navegador,
 * que se saltan la política.
 */

/**
 * Marca de lo inyectado. El evento de la página copia el comienzo de lo que bloqueó (la política
 * lleva `'report-sample'`); el aviso de la consola no lo copia, pero trae su huella sha256.
 */
const MARCA = "canario";
/** Una dirección que no existe: la app responde su página de "no encontrado", con su política. */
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

/** El aviso es de algo inyectado aquí: lleva la marca o la huella de una de las tres cosas. */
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
 * Espera a que el vigilante vea las tres cosas inyectadas, en los avisos que da `avisos()`, por
 * sus dos caminos: el evento de la página y la consola.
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
  // Nada de lo inyectado tuvo efecto.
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
  // Ya se comprobó que el vigilante los vio: solo quedan los provocados aquí, y se sueltan.
  const ajenos = avisosDePolitica.filter((aviso) => !esInyectado(aviso));
  expect(ajenos).toEqual([]);
  avisosDePolitica.length = 0;
});
