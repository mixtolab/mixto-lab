// Genera los PNG de la marca desde los SVG negro y blanco de `docs/marca/logo/svg/` y deja en
// `apps/web/src/app/` las copias que usa la app (ADR 0143).
//
// Uso: node scripts/generar-marca.mjs
// Dibuja con el Chromium del Playwright del repo (`apps/web`); no suma dependencias. Los PNG del
// logo con nombre en negro y en blanco (`*-negro-1200.png`, `*-blanco-1200.png`) ya estaban y no
// se tocan. Después de correrlo, `node --test scripts/marca.test.mjs` comprueba el resultado.
//
// De `variantes/` solo regenera el bloque 3D, que es una foto de su HTML en una postura fija. La
// foto pide a la red la letra de la leyenda, como la página.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARCA = join(ROOT, "docs/marca/logo");
const APP = join(ROOT, "apps/web/src/app");
const { chromium } = createRequire(join(ROOT, "apps/web/package.json"))("@playwright/test");

const NEGRO = "#111214";
const BLANCO = "#ffffff";

/** Un SVG de la marca como dibujo anidado, con su lugar y su tamaño. */
function pieza(nombre, x, y, ancho, alto) {
  const svg = readFileSync(join(MARCA, "svg", `${nombre}.svg`), "utf8").replace(
    /<metadata>[\s\S]*<\/metadata>/,
    "",
  );
  return svg.replace("<svg ", `<svg x="${x}" y="${y}" width="${ancho}" height="${alto}" `);
}

const fondo = (color, x, y, ancho, alto) =>
  `<rect x="${x}" y="${y}" width="${ancho}" height="${alto}" fill="${color}"/>`;

/** Cada archivo que se genera: su tamaño y lo que lleva. Sin fondo escrito, queda transparente. */
const PNG = [
  ...[16, 32, 48].map((n) => [
    `png/favicon-${n}.png`,
    n,
    n,
    pieza("mixto-simbolo-negro", 0, 0, n, n),
  ]),
  // La pantalla de inicio recorta las esquinas sola: va el cuadrado entero.
  ["png/apple-touch-icon-180.png", 180, 180, pieza("mixto-icono-cuadrado-negro", 0, 0, 180, 180)],
  ...[512, 1024].map((n) => [
    `png/icono-app-${n}.png`,
    n,
    n,
    pieza("mixto-icono-negro", 0, 0, n, n),
  ]),
  [
    "png/perfil-400.png",
    400,
    400,
    fondo(NEGRO, 0, 0, 400, 400) + pieza("mixto-simbolo-blanco", 90, 90, 220, 220),
  ],
  [
    "png/vista-previa-enlace-1200x630.png",
    1200,
    630,
    fondo(NEGRO, 0, 0, 1200, 630) + pieza("mixtolab-logo-blanco", 240, 245, 720, 140),
  ],
  [
    "vista-general.png",
    1100,
    700,
    fondo(BLANCO, 0, 0, 550, 700) +
      fondo(NEGRO, 550, 0, 550, 700) +
      pieza("mixtolab-logo-negro", 61, 190, 428, 83) +
      pieza("mixto-icono-negro", 149, 396, 96, 96) +
      pieza("mixto-simbolo-negro", 265, 444, 48, 48) +
      pieza("mixto-simbolo-negro", 333, 460, 32, 32) +
      pieza("mixto-simbolo-negro", 385, 476, 16, 16) +
      pieza("mixtolab-logo-blanco", 611, 190, 428, 83) +
      pieza("mixto-simbolo-blanco", 796, 414, 58, 58),
  ],
  [
    "vista-general-mixtolab.png",
    900,
    260,
    fondo(BLANCO, 0, 0, 450, 260) +
      fondo(NEGRO, 450, 0, 450, 260) +
      pieza("mixtolab-logo-negro", 55, 97, 339, 66) +
      pieza("mixtolab-logo-blanco", 505, 97, 339, 66),
  ],
];

/** La app no puede leer `docs/marca` al construirse: lleva copias (ADR 0126). */
const COPIAS = [
  ["favicon-16.png", "icon1.png"],
  ["favicon-32.png", "icon2.png"],
  ["favicon-48.png", "icon3.png"],
  ["apple-touch-icon-180.png", "apple-icon.png"],
];

const browser = await chromium.launch();
try {
  for (const [archivo, width, height, contenido] of PNG) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><style>html,body{margin:0}svg{display:block}</style><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${contenido}</svg>`,
    );
    writeFileSync(join(MARCA, archivo), await page.screenshot({ omitBackground: true }));
    await page.close();
  }

  // Los acabados de efecto no van en todas las copias del repo.
  const variantes = join(MARCA, "variantes/mixto-variantes.html");
  if (existsSync(variantes)) {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      reducedMotion: "reduce",
    });
    await page.goto(pathToFileURL(variantes).href);
    const bloque = page.locator("#d3");
    await bloque.scrollIntoViewIfNeeded();
    // La animación escribe la postura en el estilo del elemento cuando le toca. La nuestra va con
    // `!important`, que ese estilo no pisa: la foto no depende de cuál llegue primero.
    await page.addStyleTag({
      content: "#d3 .obj{transform:translateZ(30px) rotateX(6deg) rotateY(20deg)!important}",
    });
    // La letra de la leyenda viene de la red: si no llega ni falla en 30 segundos, esto corta. Las
    // demás esperas (abrir, dibujar, fotografiar) tienen el plazo de Playwright, también de 30.
    await page.waitForFunction(
      async () => {
        await document.fonts.ready;
        return true;
      },
      undefined,
      { timeout: 30_000 },
    );
    await bloque.screenshot({ path: join(MARCA, "variantes/mixto-bloque-3d.png") });
  }
} finally {
  await browser.close();
}

for (const [origen, destino] of COPIAS) {
  copyFileSync(join(MARCA, "png", origen), join(APP, destino));
}
