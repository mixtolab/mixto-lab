/**
 * Un gráfico con una letra de archivo queda medido con la letra que se ve, llegue a tiempo, tarde,
 * muy tarde o nunca. La librería guarda las medidas por letra: si midiera antes de que llegue, la
 * leyenda quedaría repartida con las de la letra de reemplazo. Se compara lo dibujado con el mismo
 * gráfico hecho con la letra ya cargada (o, si no llega, con la de reemplazo sola).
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

/** Quien atiende cada pedido del archivo: la prueba decide qué hacer con él, y cuándo. */
async function atender(page: Page, que: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route(`**${ARCHIVO}`, que);
}

const entregar = (route: Route) =>
  route.fulfill({ contentType: "font/ttf", body: letraDePrueba() });

async function preparar(page: Page): Promise<void> {
  // Sin animación: lo que se compara es el dibujo terminado.
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await completarPrimerArranque(page);
  // La cara se declara en cada documento; su archivo solo se pide cuando alguien la usa.
  await page.addInitScript(
    ([familia, archivo]) => {
      document.fonts.add(new FontFace(familia ?? "", `url(${archivo})`));
    },
    [FAMILIA, ARCHIVO],
  );
}

/** Lo dibujado en el gráfico de barras: de dónde a dónde llega su leyenda, y la imagen entera. */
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

/** El dibujo cuando ya hay algo en el gráfico. */
async function dibujado(page: Page) {
  await expect.poll(() => dibujo(page)).not.toBeNull();
  const hecho = await dibujo(page);
  if (!hecho) throw new Error("el gráfico no se dibujó");
  return hecho;
}

/**
 * El gráfico con un tema dado, hecho con la letra ya cargada: se carga en otra pantalla y se
 * llega a la de gráficos por su enlace, sin cambiar de documento.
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
  await otra.getByRole("link", { name: "Ver gráficos de muestra" }).click();
  await otra.waitForURL(`**${muestra}`);
  const hecho = await dibujado(otra);
  await otra.close();
  return hecho;
}

/** Las dos referencias, que tienen que distinguirse: si no, la prueba no mide nada. */
async function referencias(page: Page) {
  const conLetra = await referencia(page, CON_LETRA);
  const sinLetra = await referencia(page, "monospace");
  expect(conLetra.leyenda).not.toEqual(sinLetra.leyenda);
  await guardarTema(ESPACIO.direccion, { chartFont: CON_LETRA });
  return { conLetra, sinLetra };
}

/** Si la letra terminó de cargar y si un lienzo de este documento mide con ella. */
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

/** Los archivos de letra que sirve la app. */
const LETRAS_DE_LA_APP = "**/_next/static/media/*.woff2";

export function recorridosDeLaLetraDeLosGraficos(): void {
  test("gráficos con la letra de la app retenida: no quedan sin dibujar, y quedan medidos con la letra que el documento usa", async ({
    page,
  }) => {
    // La letra es la del tema de fábrica (ADR 0222): la primera familia es la de archivo; el
    // resto, reemplazo.
    const conArchivo = factoryTheme.fontSans;
    const familia = conArchivo.slice(0, conArchivo.indexOf(",")).trim();
    const reemplazo = conArchivo.slice(conArchivo.indexOf(",") + 1).trim();
    await preparar(page);
    const sinLetra = await referencia(page, reemplazo);
    // Se vuelve al tema de fábrica, que la nombra para todo el texto: el documento la pide al
    // pintar y, si llega tarde, no la usa. Si solo la nombrara el gráfico, el primer uso sería el
    // del lienzo, ya con la letra cargada.
    await guardarTema(ESPACIO.direccion, {});

    // La app la precarga, así que el pedido sale antes de que exista el gráfico: se retiene todo
    // hasta ver el gráfico dibujado.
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
    // La app la declara `optional` (ADR 0144): si llega tarde, el navegador la da por cargada pero
    // no la usa en este documento, tampoco en un lienzo. El gráfico sigue siendo el de reemplazo,
    // con sus medidas.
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

    // El archivo se retiene hasta que la página ya lo pidió, que es cuando un gráfico que no
    // espera ya se midió y se dibujó.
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

    // Sin respuesta: la capa deja de esperar y dibuja.
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(sinLetra.imagen);

    await entregar(route);
    await expect.poll(async () => (await dibujo(page))?.imagen).toBe(conLetra.imagen);
  });
}
