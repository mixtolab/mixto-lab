/**
 * A chart with a file font is left measured with the font that is seen, whether it arrives on time,
 * late, very late or never. The library saves the measures per font: if it measured before it
 * arrives, the legend would be left laid out with those of the fallback font. What is drawn is
 * compared with the same chart made with the font already loaded (or, if it does not arrive, with
 * the fallback alone).
 */
import { factoryTheme } from "@mixto/core";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { letraDePrueba } from "./letra-de-prueba";
import { guardarTema } from "./temas";

type Route = Parameters<Parameters<Page["route"]>[1]>[0];

const ARCHIVO = "/letra-de-prueba.ttf";
const FAMILIA = "MixtoPrueba";
const CON_LETRA = `${FAMILIA}, monospace`;

const apariencia = `/w/${ESPACIO.direccion}/settings/appearance`;
const muestra = `${apariencia}/charts`;

/** Who attends each request of the file: the test decides what to do with it, and when. */
async function atender(page: Page, que: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route(`**${ARCHIVO}`, que);
}

const entregar = (route: Route) =>
  route.fulfill({ contentType: "font/ttf", body: letraDePrueba() });

async function preparar(page: Page): Promise<void> {
  // Without animation: what is compared is the finished drawing.
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await completarPrimerArranque(page);
  // The face is declared in each document; its file is only asked for when someone uses it.
  await page.addInitScript(
    ([familia, archivo]) => {
      document.fonts.add(new FontFace(familia ?? "", `url(${archivo})`));
    },
    [FAMILIA, ARCHIVO],
  );
}

/** What is drawn in the bar chart: from where to where its legend reaches, and the whole image. */
async function dibujo(page: Page) {
  const chart = page.getByRole("figure", { name: "Dos series por período" });
  return chart.locator("[data-chart]").evaluate((box) => {
    const canvas = box.querySelector("canvas");
    const context = canvas?.getContext("2d");
    if (!canvas || !context || canvas.width === 0) return null;
    const banda = Math.round(30 * window.devicePixelRatio);
    const { data, width } = context.getImageData(0, 0, canvas.width, banda);
    let desde = width;
    let hasta = -1;
    for (let i = 0; i < data.length; i += 4) {
      if ([0, 1, 2, 3].every((c) => data[i + c] === data[c])) continue;
      const x = (i / 4) % width;
      desde = Math.min(desde, x);
      hasta = Math.max(hasta, x);
    }
    return hasta < 0 ? null : { leyenda: { desde, hasta }, imagen: canvas.toDataURL() };
  });
}

/** The drawing when there is already something in the chart. */
async function dibujado(page: Page) {
  await expect.poll(() => dibujo(page)).not.toBeNull();
  const hecho = await dibujo(page);
  if (!hecho) throw new Error("el gráfico no se dibujó");
  return hecho;
}

/**
 * The chart with a given theme, made with the font already loaded: it is loaded on another screen
 * and the charts one is reached by its link, without changing document.
 */
async function referencia(page: Page, chartFont: string) {
  await guardarTema(ESPACIO.direccion, { chartFont });
  const otra = await page.context().newPage();
  await otra.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await otra.addInitScript(
    ([familia, archivo]) => {
      document.fonts.add(new FontFace(familia ?? "", `url(${archivo})`));
    },
    [FAMILIA, ARCHIVO],
  );
  await atender(otra, entregar);
  await otra.goto(apariencia);
  await otra.evaluate(async (lista) => {
    const caras: FontFace[] = [];
    document.fonts.forEach((cara) => {
      if (lista.includes(cara.family.replace(/["']/g, ""))) caras.push(cara);
    });
    await Promise.all(caras.map((cara) => cara.load()));
  }, chartFont);
  await otra.getByText("Para quien desarrolla con Mixto Lab").click();
  await otra.getByRole("link", { name: "Gráficos de muestra" }).click();
  await otra.waitForURL(`**${muestra}`);
  const hecho = await dibujado(otra);
  await otra.close();
  return hecho;
}

/** The two references, which have to be told apart: if not, the test measures nothing. */
async function referencias(page: Page) {
  const conLetra = await referencia(page, CON_LETRA);
  const sinLetra = await referencia(page, "monospace");
  expect(conLetra.leyenda).not.toEqual(sinLetra.leyenda);
  await guardarTema(ESPACIO.direccion, { chartFont: CON_LETRA });
  return { conLetra, sinLetra };
}

/** Whether the font finished loading and whether a canvas of this document measures with it. */
function estadoDeLaLetra(page: Page, familia: string) {
  return page.evaluate((nombre) => {
    let cargada = false;
    document.fonts.forEach((cara) => {
      if (cara.family.replace(/["']/g, "") === nombre) cargada = cara.status === "loaded";
    });
    const lienzo = document.createElement("canvas").getContext("2d");
    const medir = (letra: string) => {
      if (!lienzo) return 0;
      lienzo.font = `20px ${letra}`;
      return lienzo.measureText("Serie A, Serie B, Período 12345").width;
    };
    return { cargada, seUsa: medir(`${nombre}, monospace`) !== medir("monospace") };
  }, familia);
}

/** The font files the app serves. */
const LETRAS_DE_LA_APP = "**/_next/static/media/*.woff2";

export function recorridosDeLaLetraDeLosGraficos(): void {
  test("gráficos con la letra de la app retenida: no quedan sin dibujar, y quedan medidos con la letra que el documento usa", async ({
    page,
  }) => {
    // The font is that of the factory theme (ADR 0222): the first family is the file one; the rest,
    // fallback.
    const conArchivo = factoryTheme.fontSans;
    const familia = conArchivo.slice(0, conArchivo.indexOf(",")).trim();
    const reemplazo = conArchivo.slice(conArchivo.indexOf(",") + 1).trim();
    await preparar(page);
    const sinLetra = await referencia(page, reemplazo);
    // It goes back to the factory theme, which names it for all the text: the document asks for it
    // on painting and, if it arrives late, does not use it. If only the chart named it, the first
    // use would be that of the canvas, already with the font loaded.
    await guardarTema(ESPACIO.direccion, {});

    // The app preloads it, so the request goes out before the chart exists: everything is held
    // until the chart is seen drawn.
    let soltar: () => void = () => {};
    const suelta = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let retenidos = 0;
    await page.route(LETRAS_DE_LA_APP, async (route) => {
      retenidos += 1;
      await suelta;
      await route.continue();
    });
    await page.goto(muestra, { waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(sinLetra.imagen);
    expect(retenidos).toBeGreaterThan(0);

    soltar();
    // The app declares it `optional` (ADR 0144): if it arrives late, the browser counts it as
    // loaded but does not use it in this document, nor on a canvas. The chart is still the fallback
    // one, with its measures.
    await expect
      .poll(() => estadoDeLaLetra(page, familia))
      .toEqual({
        cargada: true,
        seUsa: false,
      });
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(sinLetra.imagen);
  });

  test("gráficos con una letra de archivo que tarda: queda igual que con la letra ya cargada", async ({
    page,
  }) => {
    await preparar(page);
    const { conLetra } = await referencias(page);

    // The file is held until the page has already asked for it, which is when a chart that does not
    // wait has already measured and drawn itself.
    let pedido: (route: Route) => void = () => {};
    const retenido = new Promise<Route>((resolve) => {
      pedido = resolve;
    });
    await atender(page, (route) => pedido(route));
    await page.goto(muestra, { waitUntil: "domcontentloaded" });
    await entregar(await retenido);

    await expect.poll(async () => (await dibujo(page))?.leyenda).toEqual(conLetra.leyenda);
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(conLetra.imagen);
  });

  test("gráficos con una letra de archivo que no llega: se dibuja con la de reemplazo, medida con ella", async ({
    page,
  }) => {
    await preparar(page);
    const { sinLetra } = await referencias(page);
    await atender(page, (route) => route.fulfill({ status: 404, body: "" }));
    await page.goto(muestra);

    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(sinLetra.imagen);
  });

  test("gráficos con una letra de archivo que no termina de cargar: no quedan sin dibujar, y si llega se miden con ella", async ({
    page,
  }) => {
    await preparar(page);
    const { conLetra, sinLetra } = await referencias(page);
    let pedido: (route: Route) => void = () => {};
    const retenido = new Promise<Route>((resolve) => {
      pedido = resolve;
    });
    await atender(page, (route) => pedido(route));
    await page.goto(muestra, { waitUntil: "domcontentloaded" });
    const route = await retenido;

    // Without a response: the layer stops waiting and draws.
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(sinLetra.imagen);

    await entregar(route);
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(conLetra.imagen);
  });
}
