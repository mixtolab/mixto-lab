/**
 * The fonts the app serves (ADR 0144 and 0222) in the browser. The factory one is Geist; Outfit is
 * left for the theme that names it, like those that come from version 2 (ADR 0213). With both, the
 * text and the titles are drawn with the file the app serves, the page asks nothing of another site
 * and the text does not jump from one font to another. It is not measured with waits: the font that
 * arrives late is held until the walkthrough releases it.
 */
import { FLOWS } from "./env";
import { type BrowserContext, expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema } from "./temas";

const ARCHIVO = /\/_next\/static\/media\/[^/]+\.woff2$/;
const MODOS = ["light", "dark"] as const;
const INICIO = `/w/${ESPACIO.direccion}`;

/** A theme that names the Tinta font, as the factory one of version 2 named it. */
const CON_LA_LETRA_DE_TINTA = { fontSans: "Outfit, system-ui, sans-serif" };

/** The screens looked at, with a title and a text of each. */
const PANTALLAS = [
  { ruta: INICIO, titulo: "main h1", texto: "main p" },
  { ruta: "/login", titulo: "main h1", texto: "main label" },
];

/** Notes everything the browser asks over the network. */
function anotarPedidos(context: BrowserContext): string[] {
  const pedidos: string[] = [];
  context.on("request", (request) => pedidos.push(request.url()));
  return pedidos;
}

const ajenos = (pedidos: string[]) =>
  pedidos.filter((url) => /^(https?|wss?):/.test(url) && new URL(url).origin !== FLOWS.url);

type Familia = "Geist" | "Outfit";

/** The faces of a family the page declares, with their state. */
function caras(page: Page, familia: Familia): Promise<string[]> {
  return page.evaluate(
    (nombre) =>
      [...document.fonts].filter((face) => face.family === nombre).map((face) => face.status),
    familia,
  );
}

async function letraCargada(page: Page, familia: Familia): Promise<void> {
  await expect
    .poll(() => caras(page, familia), { message: `la letra ${familia} termina de cargar` })
    .toEqual(["loaded"]);
}

/**
 * The fonts the browser really drew an element's text with. Its drawing engine says so: a font of
 * the page (`isCustomFont`) is not confused with one installed on the machine or with the fallback,
 * even if they are called the same.
 */
export async function letrasDibujadas(page: Page, selector: string): Promise<string[]> {
  await expect(page.locator(selector).first()).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts.map((font) => {
      if (!font.isCustomFont) return `${font.familyName} (del equipo)`;
      if (font.familyName.startsWith("Outfit")) return "Outfit de la app";
      if (font.familyName === "Geist" || font.familyName.startsWith("Geist ")) {
        return "Geist de la app";
      }
      return font.familyName;
    });
  } finally {
    await cdp.detach();
  }
}

/** The width of an element's text (not that of its box): it changes if the font changes. */
function anchoDelTexto(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().width;
    });
}

/** Two more frames: whatever was going to be repainted has already been repainted. */
const dosCuadros = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/** The width of a same sample with each weight of the theme, written only with Geist. */
function anchosPorPeso(page: Page): Promise<{ peso: string; ancho: number }[]> {
  return page.evaluate(async () => {
    const tema = getComputedStyle(document.documentElement);
    const medidas: { peso: string; ancho: number }[] = [];
    for (const nombre of ["regular", "emphasis", "strong", "figure"]) {
      const peso = tema.getPropertyValue(`--mx-weight-${nombre}`).trim();
      const muestra = document.createElement("span");
      // Changing the style from a script does not go through the content policy.
      muestra.style.fontFamily = "Geist";
      muestra.style.fontWeight = peso;
      muestra.style.fontSize = "64px";
      muestra.style.whiteSpace = "nowrap";
      muestra.textContent = "Mixto Lab reúne datos de prueba 0123456789";
      document.body.append(muestra);
      await document.fonts.ready;
      medidas.push({ peso, ancho: muestra.getBoundingClientRect().width });
      muestra.remove();
    }
    return medidas;
  });
}

export function recorridosDeLaLetra(donde: string, despues: (page: Page) => Promise<void>): void {
  test(`letra${donde}: con el tema de fábrica, texto y títulos se dibujan con Geist, y con uno que nombra Outfit, con Outfit; en claro y en oscuro, sin pedir nada afuera`, async ({
    page,
    context,
  }) => {
    const pedidos = anotarPedidos(context);
    await completarPrimerArranque(page);
    // With the factory theme, the font is Geist.
    await page.goto(INICIO);
    await letraCargada(page, "Geist");
    await page.reload();
    await letraCargada(page, "Geist");
    expect(await letrasDibujadas(page, "main h1")).toEqual(["Geist de la app"]);

    await guardarTema(ESPACIO.direccion, CON_LA_LETRA_DE_TINTA);
    const sesion = await context.cookies();
    const fondos = new Map<string, Set<string>>();

    for (const { ruta, titulo, texto } of PANTALLAS) {
      // Sign-in is looked at without a session: with it, the app leads to the home.
      await context.clearCookies();
      if (ruta !== "/login") await context.addCookies(sesion);
      for (const modo of MODOS) {
        await context.addCookies([{ name: "mixto-mode", value: modo, url: FLOWS.url }]);
        await page.goto(ruta);
        await letraCargada(page, "Outfit");
        // With the file already saved in the browser, the next load uses it from the start.
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-mode", modo);
        await letraCargada(page, "Outfit");
        for (const selector of [titulo, texto]) {
          expect(await letrasDibujadas(page, selector), `${ruta} ${modo} ${selector}`).toEqual([
            "Outfit de la app",
          ]);
        }
        const fondo = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        fondos.set(ruta, (fondos.get(ruta) ?? new Set()).add(fondo));
        await despues(page);
      }
      // Two modes were really looked at.
      expect(fondos.get(ruta)?.size, ruta).toBe(2);
    }

    const medidas = await anchosPorPeso(page);
    // The figures weigh the same as the titles (ADR 0222): three different weights.
    expect(medidas.map((m) => m.peso)).toEqual(["400", "500", "600", "600"]);
    const anchos = medidas.map((m) => m.ancho);
    expect(new Set(anchos).size, `anchos ${anchos.join(", ")}`).toBe(3);
    expect([...anchos].sort((a, b) => a - b)).toEqual(anchos);

    expect(pedidos.filter((url) => ARCHIVO.test(url)).length).toBeGreaterThan(0);
    expect(ajenos(pedidos)).toEqual([]);
  });

  test(`letra${donde}: la primera respuesta la precarga y la app la sirve con caché larga`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    // The preload goes in the `Link` header of the first response: it is asked for before drawing.
    const cabecera = (await page.request.get(INICIO)).headers().link ?? "";
    const enlace = cabecera.split(", ").find((link) => link.includes('as="font"')) ?? "";
    expect(enlace, "la respuesta precarga la letra").toContain("rel=preload");
    expect(enlace).toContain("crossorigin");
    const ruta = /^<([^>]+)>/.exec(enlace)?.[1] ?? "";
    expect(ruta).toMatch(ARCHIVO);
    const archivo = await page.request.get(ruta);
    expect(archivo.status()).toBe(200);
    expect(archivo.headers()["content-type"]).toBe("font/woff2");
    expect(archivo.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((await archivo.body()).toString("latin1", 0, 4)).toBe("wOF2");
  });

  test(`letra${donde}: si el archivo llega tarde, el texto ya pintado no cambia de letra`, async ({
    page,
    context,
  }) => {
    // The factory one: it is the one that goes preloaded.
    await completarPrimerArranque(page);
    const abierta = await context.browser()?.newContext({
      locale: "es-ES",
      viewport: page.viewportSize(),
      storageState: await context.storageState(),
    });
    if (!abierta) throw new Error("no browser");
    try {
      // A browser with nothing saved, and the file held until the walkthrough releases it.
      let soltar = () => {};
      const barrera = new Promise<void>((done) => {
        soltar = done;
      });
      let retenidos = 0;
      await abierta.route(ARCHIVO, async (route) => {
        retenidos += 1;
        await barrera;
        await route.continue();
      });
      const lenta = await abierta.newPage();
      await lenta.goto(new URL(INICIO, FLOWS.url).toString(), { waitUntil: "commit" });
      await expect.poll(() => retenidos).toBe(1);
      // With text already painted, any font change is a jump the person sees.
      await lenta.waitForFunction(
        () => performance.getEntriesByName("first-contentful-paint").length > 0,
      );
      await expect(lenta.locator("main h1")).toBeVisible();
      await dosCuadros(lenta);
      const antes = await anchoDelTexto(lenta, "main h1");
      expect(await caras(lenta, "Geist")).not.toContain("loaded");

      soltar();
      await letraCargada(lenta, "Geist");
      await dosCuadros(lenta);
      expect(await anchoDelTexto(lenta, "main h1")).toBe(antes);
      expect(await letrasDibujadas(lenta, "main h1")).not.toContain("Geist de la app");

      // The next load already has it.
      await abierta.unrouteAll({ behavior: "wait" });
      await lenta.reload();
      await letraCargada(lenta, "Geist");
      await lenta.reload();
      await letraCargada(lenta, "Geist");
      expect(await letrasDibujadas(lenta, "main h1")).toEqual(["Geist de la app"]);
      expect(await anchoDelTexto(lenta, "main h1")).not.toBe(antes);
    } finally {
      await abierta.close();
    }
  });
}
