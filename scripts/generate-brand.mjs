// Generates the brand PNGs from the black and white SVGs of `docs/brand/logo/svg/` and leaves in
// `apps/web/src/app/` the copies the app uses (ADR 0143).
//
// Usage: node scripts/generate-brand.mjs
// It draws with the Chromium of the repo's Playwright (`apps/web`); it adds no dependencies. The PNGs of the
// named logo in black and in white (`*-black-1200.png`, `*-white-1200.png`) were already there and are
// not touched. After running it, `node --test scripts/brand.test.mjs` checks the result.
//
// Of `variantes/` it only regenerates the 3D block, which is a photo of its HTML in a fixed pose. The
// photo asks the network for the caption's font, like the page.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BRAND = join(ROOT, "docs/brand/logo");
const APP = join(ROOT, "apps/web/src/app");
const { chromium } = createRequire(join(ROOT, "apps/web/package.json"))("@playwright/test");

const BLACK = "#111214";
const WHITE = "#ffffff";

/** A brand SVG as a nested drawing, with its place and size. */
function piece(name, x, y, width, height) {
  const svg = readFileSync(join(BRAND, "svg", `${name}.svg`), "utf8").replace(
    /<metadata>[\s\S]*<\/metadata>/,
    "",
  );
  return svg.replace("<svg ", `<svg x="${x}" y="${y}" width="${width}" height="${height}" `);
}

const background = (color, x, y, width, height) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${color}"/>`;

/** Each file that is generated: its size and what it carries. With no background written, it stays transparent. */
const PNG = [
  ...[16, 32, 48].map((n) => [
    `png/favicon-${n}.png`,
    n,
    n,
    piece("mixto-symbol-black", 0, 0, n, n),
  ]),
  // The home screen crops the corners on its own: the whole square goes.
  ["png/apple-touch-icon-180.png", 180, 180, piece("mixto-icon-square-black", 0, 0, 180, 180)],
  ...[512, 1024].map((n) => [`png/app-icon-${n}.png`, n, n, piece("mixto-icon-black", 0, 0, n, n)]),
  [
    "png/profile-400.png",
    400,
    400,
    background(BLACK, 0, 0, 400, 400) + piece("mixto-symbol-white", 90, 90, 220, 220),
  ],
  [
    "png/link-preview-1200x630.png",
    1200,
    630,
    background(BLACK, 0, 0, 1200, 630) + piece("mixtolab-logo-white", 240, 245, 720, 140),
  ],
  [
    "overview.png",
    1100,
    700,
    background(WHITE, 0, 0, 550, 700) +
      background(BLACK, 550, 0, 550, 700) +
      piece("mixtolab-logo-black", 61, 190, 428, 83) +
      piece("mixto-icon-black", 149, 396, 96, 96) +
      piece("mixto-symbol-black", 265, 444, 48, 48) +
      piece("mixto-symbol-black", 333, 460, 32, 32) +
      piece("mixto-symbol-black", 385, 476, 16, 16) +
      piece("mixtolab-logo-white", 611, 190, 428, 83) +
      piece("mixto-symbol-white", 796, 414, 58, 58),
  ],
  [
    "overview-mixtolab.png",
    900,
    260,
    background(WHITE, 0, 0, 450, 260) +
      background(BLACK, 450, 0, 450, 260) +
      piece("mixtolab-logo-black", 55, 97, 339, 66) +
      piece("mixtolab-logo-white", 505, 97, 339, 66),
  ],
];

/** The app cannot read `docs/brand` when it is built: it carries copies (ADR 0126). */
const COPIES = [
  ["favicon-16.png", "icon1.png"],
  ["favicon-32.png", "icon2.png"],
  ["favicon-48.png", "icon3.png"],
  ["apple-touch-icon-180.png", "apple-icon.png"],
];

const browser = await chromium.launch();
try {
  for (const [file, width, height, content] of PNG) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><style>html,body{margin:0}svg{display:block}</style><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`,
    );
    writeFileSync(join(BRAND, file), await page.screenshot({ omitBackground: true }));
    await page.close();
  }

  // The effect finishes do not go in every copy of the repo.
  const variants = join(BRAND, "variantes/mixto-variantes.html");
  if (existsSync(variants)) {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      reducedMotion: "reduce",
    });
    await page.goto(pathToFileURL(variants).href);
    const block = page.locator("#d3");
    await block.scrollIntoViewIfNeeded();
    // The animation writes the pose in the element's style when its turn comes. Ours goes with
    // `!important`, which that style does not override: the photo does not depend on which arrives first.
    await page.addStyleTag({
      content: "#d3 .obj{transform:translateZ(30px) rotateX(6deg) rotateY(20deg)!important}",
    });
    // The caption's font comes from the network: if it neither arrives nor fails in 30 seconds, this cuts. The
    // other waits (open, draw, photograph) have Playwright's timeout, also 30.
    await page.waitForFunction(
      async () => {
        await document.fonts.ready;
        return true;
      },
      undefined,
      { timeout: 30_000 },
    );
    await block.screenshot({ path: join(BRAND, "variantes/mixto-bloque-3d.png") });
  }
} finally {
  await browser.close();
}

for (const [source, destination] of COPIES) {
  copyFileSync(join(BRAND, "png", source), join(APP, destination));
}
