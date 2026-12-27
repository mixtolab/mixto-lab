/**
 * Las letras que sirve la app (ADR 0144 y 0222) en el navegador. La de fábrica es Geist; Outfit
 * queda para el tema que la nombra, como los que vienen de la versión 2 (ADR 0213). Con las dos, el
 * texto y los títulos se dibujan con el archivo que sirve la app, la página no pide nada a otro
 * sitio y el texto no salta de una letra a otra. No se mide con esperas: la letra que llega tarde
 * se retiene hasta que el recorrido la suelta.
 */
import { FLOWS } from "./env";
import { type BrowserContext, expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema } from "./temas";

const ARCHIVO = /\/_next\/static\/media\/[^/]+\.woff2$/;
const MODOS = ["light", "dark"] as const;
const INICIO = `/w/${ESPACIO.direccion}`;

/** Un tema que nombra la letra de Tinta, como la nombraba el de fábrica de la versión 2. */
const CON_LA_LETRA_DE_TINTA = { fontSans: "Outfit, system-ui, sans-serif" };

/** Las pantallas que se miran, con un título y un texto de cada una. */
const PANTALLAS = [
  { ruta: INICIO, titulo: "main h1", texto: "main p" },
  { ruta: "/login", titulo: "main h1", texto: "main label" },
];

/** Anota todo lo que el navegador pide por la red. */
function anotarPedidos(context: BrowserContext): string[] {
  const pedidos: string[] = [];
  context.on("request", (request) => pedidos.push(request.url()));
  return pedidos;
}

const ajenos = (pedidos: string[]) =>
  pedidos.filter((url) => /^(https?|wss?):/.test(url) && new URL(url).origin !== FLOWS.url);

type Familia = "Geist" | "Outfit";

/** Las caras de una familia que declara la página, con su estado. */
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
 * Las letras con que el navegador dibujó de verdad el texto de un elemento. Lo dice su motor de
 * dibujo: una letra de la página (`isCustomFont`) no se confunde con una instalada en el equipo
 * ni con el respaldo, aunque se llamen igual.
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

/** El ancho del texto de un elemento (no el de su caja): cambia si cambia la letra. */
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

/** Dos cuadros más: lo que fuera a repintarse ya se repintó. */
const dosCuadros = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/** El ancho de una misma muestra con cada peso del tema, escrita solo con Geist. */
function anchosPorPeso(page: Page): Promise<{ peso: string; ancho: number }[]> {
  return page.evaluate(async () => {
    const tema = getComputedStyle(document.documentElement);
    const medidas: { peso: string; ancho: number }[] = [];
    for (const nombre of ["regular", "emphasis", "strong", "figure"]) {
      const peso = tema.getPropertyValue(`--mx-weight-${nombre}`).trim();
      const muestra = document.createElement("span");
      // Cambiar el estilo desde un script no pasa por la política de contenido.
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
    // Con el tema de fábrica, la letra es Geist.
    await page.goto(INICIO);
    await letraCargada(page, "Geist");
    await page.reload();
    await letraCargada(page, "Geist");
    expect(await letrasDibujadas(page, "main h1")).toEqual(["Geist de la app"]);

    await guardarTema(ESPACIO.direccion, CON_LA_LETRA_DE_TINTA);
    const sesion = await context.cookies();
    const fondos = new Map<string, Set<string>>();

    for (const { ruta, titulo, texto } of PANTALLAS) {
      // La entrada se mira sin sesión: con ella, la app lleva al inicio.
      await context.clearCookies();
      if (ruta !== "/login") await context.addCookies(sesion);
      for (const modo of MODOS) {
        await context.addCookies([{ name: "mixto-mode", value: modo, url: FLOWS.url }]);
        await page.goto(ruta);
        await letraCargada(page, "Outfit");
        // Con el archivo ya guardado en el navegador, la carga siguiente lo usa desde el comienzo.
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
      // De verdad se miraron dos modos.
      expect(fondos.get(ruta)?.size, ruta).toBe(2);
    }

    const medidas = await anchosPorPeso(page);
    // Las cifras pesan lo mismo que los títulos (ADR 0222): tres pesos distintos.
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
    // La precarga va en la cabecera `Link` de la primera respuesta: se pide antes de dibujar.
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
    // La de fábrica: es la que va precargada.
    await completarPrimerArranque(page);
    const abierta = await context.browser()?.newContext({
      locale: "es-ES",
      viewport: page.viewportSize(),
      storageState: await context.storageState(),
    });
    if (!abierta) throw new Error("no browser");
    try {
      // Un navegador sin nada guardado, y el archivo retenido hasta que el recorrido lo suelta.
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
      // Con texto ya pintado, cualquier cambio de letra es un salto que la persona ve.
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

      // La carga siguiente ya la tiene.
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
