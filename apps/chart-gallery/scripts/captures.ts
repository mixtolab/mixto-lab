/**
 * Una captura de cada gráfico de cada candidata en escritorio y teléfono, en claro y oscuro,
 * con una página que las pone lado a lado. Queda en `dist/site/captures/`.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryTheme } from "@mixto/core";
import { CHART_IDS, LIBRARIES, LIBRARY_NAMES } from "../src/charts";
import { MESSAGES } from "../src/i18n";
import { chartTokens } from "../src/tokens";
import { DESKTOP, launch, openGallery, PHONE } from "./browser";
import { SITE } from "./paths";
import { serve } from "./server";

const DEVICES = [
  { name: "desktop", viewport: DESKTOP, scale: 1 },
  { name: "phone", viewport: PHONE, scale: 2 },
] as const;
const MODES = ["light", "dark"] as const;

const folder = join(SITE, "captures");
rmSync(folder, { recursive: true, force: true });
const site = await serve(SITE);
const browser = await launch();
let taken = 0;
const problems: string[] = [];
try {
  for (const device of DEVICES) {
    for (const mode of MODES) {
      const out = join(folder, `${device.name}-${mode}`);
      mkdirSync(out, { recursive: true });
      for (const chart of CHART_IDS) {
        for (const library of LIBRARIES) {
          const { page, errors } = await openGallery(
            browser,
            `${site.url}/?only=${library}:${chart}&mode=${mode}`,
            { viewport: device.viewport, scale: device.scale },
          );
          await page.locator(`#${library}-${chart}`).screenshot({
            path: join(out, `${chart}-${library}.png`),
          });
          problems.push(...errors.map((error) => `${library}:${chart}: ${error}`));
          taken += 1;
          await page.close();
        }
      }
    }
  }
} finally {
  await browser.close();
  await site.close();
}
if (problems.length > 0) throw new Error(`capturas con errores:\n${problems.join("\n")}`);

const messages = MESSAGES.es;
const tokens = chartTokens(factoryTheme, "light");
const title = (device: (typeof DEVICES)[number]["name"], mode: (typeof MODES)[number]) =>
  `${messages.devices[device]} · ${messages.controls[mode]}`;
const sections = DEVICES.flatMap((device) =>
  MODES.map((mode) => {
    const rows = CHART_IDS.map(
      (chart) =>
        `<h3>${messages.charts[chart]}</h3><div class="pair">${LIBRARIES.map(
          (library) =>
            `<img loading="lazy" alt="${LIBRARY_NAMES[library]}: ${messages.charts[chart]}" src="${device.name}-${mode}/${chart}-${library}.png">`,
        ).join("")}</div>`,
    ).join("");
    return `<h2 id="${device.name}-${mode}">${title(device.name, mode)}</h2>${rows}`;
  }),
).join("");
const links = DEVICES.flatMap((device) =>
  MODES.map((mode) => `<a href="#${device.name}-${mode}">${title(device.name, mode)}</a>`),
).join(" | ");
writeFileSync(
  join(folder, "index.html"),
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${messages.title}</title>` +
    `<link rel="stylesheet" href="../styles.css"><style>:root{--g-background:${tokens.background};--g-text:${tokens.text};--g-font:${tokens.font};--g-muted:${tokens.mutedText}}` +
    `a{color:inherit}.pair{align-items:start}img{max-width:100%;height:auto}</style></head><body><h1>${messages.title}</h1><p>${links}</p>${sections}</body></html>`,
);
console.log(`${taken} capturas en ${folder} (abrir captures/index.html)`);
