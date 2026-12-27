/**
 * Las medidas de la prueba (ADR 0137). Cada tabla se pide por su nombre:
 *   pnpm --filter @mixto/chart-gallery measure weight draw interaction a11y export theme csp
 * Sin nombres corre todas. Imprime tablas y deja los datos en `dist/measures/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, loadavg, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { factoryTheme } from "@mixto/core";
import type { Browser, Page } from "@playwright/test";
import * as vegaRuntime from "vega";
import { scale } from "vega";
import { CHART_IDS, type ChartId, LIBRARIES, type Library, modeFor } from "../src/charts";
import { toHex } from "../src/colors";
import { chartTokens } from "../src/tokens";
import { absurdTheme } from "./absurd-theme";
import { DESKTOP, launch, openGallery } from "./browser";
import { browserBuild } from "./bundle";
import { colorsIn, outsideTheme } from "./colors-seen";
import { APP_CONTENT_SECURITY_POLICY } from "./csp";
import { ROOT, SITE } from "./paths";
import { serve } from "./server";

const OUT = join(ROOT, "dist/measures");
const RUNS = 10;

function table(name: string, rows: Array<Record<string, string | number>>) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(rows, null, 2)}\n`);
  const keys = Object.keys(rows[0] ?? {});
  console.log(`\n### ${name}\n`);
  console.log(`| ${keys.join(" | ")} |\n| ${keys.map(() => "---").join(" | ")} |`);
  for (const row of rows) console.log(`| ${keys.map((key) => row[key]).join(" | ")} |`);
}

async function weight() {
  const entries: Array<[string, string]> = [
    [
      "ECharts (módulos de los doce gráficos, canvas y SVG, aria)",
      'export * from "./src/echarts/lib";',
    ],
    [
      "Vega-Lite completa en el navegador (vega + vega-lite + intérprete + aviso)",
      'export * from "./src/vega/lib";',
    ],
    [
      "Solo Vega, si la especificación se compila en el servidor (sin vega-lite)",
      'export { parse, View, Warn } from "vega"; export { expressionInterpreter } from "vega-interpreter"; export { Handler } from "vega-tooltip";',
    ],
  ];
  const rows = [];
  for (const [candidate, contents] of entries) {
    const result = await browserBuild({
      stdin: { contents, resolveDir: ROOT, loader: "ts" },
      format: "esm",
      write: false,
    });
    const code = result.outputFiles?.[0]?.contents ?? new Uint8Array();
    rows.push({
      candidata: candidate,
      "sin comprimir (kB)": (code.length / 1000).toFixed(0),
      "gzip -9 (kB)": (gzipSync(code, { level: 9 }).length / 1000).toFixed(0),
      "brotli (kB)": (brotliCompressSync(code).length / 1000).toFixed(0),
    });
  }
  table("weight", rows);
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return ((sorted[Math.floor(middle - 0.5)] ?? 0) + (sorted[Math.ceil(middle - 0.5)] ?? 0)) / 2;
};

async function draw(browser: Browser, url: string) {
  console.log(
    `Máquina: ${cpus()[0]?.model}, ${cpus().length} núcleos, ${Math.round(totalmem() / 2 ** 30)} GB, ${platform()} ${release()} ${arch()}; Chromium ${browser.version()} sin ventana; ${RUNS} corridas, página nueva en cada una; carga al empezar ${loadavg()[0]?.toFixed(1)}.`,
  );
  const variants: Array<[string, Library, string, Record<string, boolean>]> = [
    ["ECharts, canvas, sin submuestreo (principal)", "echarts", "canvas", {}],
    ["Vega-Lite, canvas, intérprete (principal)", "vega", "canvas", {}],
    ["ECharts, canvas, con su submuestreo lttb", "echarts", "canvas", { sampling: true }],
    [
      "Vega-Lite, canvas, expresiones compiladas (pide unsafe-eval)",
      "vega",
      "canvas",
      { compiledExpressions: true },
    ],
    [
      "Vega-Lite, canvas, con capa para el aviso en la serie",
      "vega",
      "canvas",
      { nearestTooltip: true },
    ],
    ["ECharts, SVG, sin submuestreo", "echarts", "svg", {}],
    ["Vega-Lite, SVG, intérprete", "vega", "svg", {}],
  ];
  const times = variants.map(() => [] as number[]);
  // Se alternan las variantes: una subida de carga de la máquina les pega a todas por igual.
  for (let run = 0; run < RUNS; run++) {
    for (const [index, [, library, renderer, extras]] of variants.entries()) {
      const page = await browser.newPage({ viewport: DESKTOP });
      await page.goto(`${url}/bench.html`);
      await page.waitForFunction(() => "__bench" in window);
      times[index]?.push(
        await page.evaluate(
          ([lib, draws, options]) =>
            window.__bench?.(lib as Library, "long", draws as "canvas", options as object) ?? -1,
          [library, renderer, extras] as const,
        ),
      );
      await page.close();
    }
  }
  table(
    "draw-50000",
    variants.map(([name], index) => ({
      variante: name,
      "mediana (ms)": median(times[index] ?? []).toFixed(0),
      "mínimo (ms)": Math.min(...(times[index] ?? [])).toFixed(0),
      "máximo (ms)": Math.max(...(times[index] ?? [])).toFixed(0),
    })),
  );
  console.log(`Carga al terminar: ${loadavg()[0]?.toFixed(1)}.`);
}

const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

/**
 * ¿Hay un aviso a la vista? vega-tooltip lo cuelga del cuerpo de la página. ECharts lo dibuja
 * dentro del gráfico, por sobre las marcas (su `z` de fábrica es 60); el aviso en HTML, que solo
 * usa la medida de la política, es una capa suelta dentro del hueco.
 */
const tooltipShown = (page: Page, library: Library) =>
  page.evaluate((lib) => {
    if (lib === "vega") return document.querySelector("#vg-tooltip-element.visible") !== null;
    for (const [key, handle] of window.__gallery?.mounted ?? []) {
      if (!key.startsWith("echarts:")) continue;
      const { chart } = handle as unknown as {
        chart: {
          getZr(): {
            storage: { getDisplayList(update: boolean): Array<{ z: number; invisible?: boolean }> };
          };
        };
      };
      const list = chart.getZr().storage.getDisplayList(true);
      if (list.some((element) => element.z >= 60 && !element.invisible)) return true;
    }
    return [...document.querySelectorAll<HTMLElement>(".target > div")].some((element) => {
      const style = getComputedStyle(element);
      return (
        style.position === "absolute" &&
        element.textContent?.trim() !== "" &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        element.querySelector("canvas, svg") === null
      );
    });
  }, library);

/** Recorre el hueco del gráfico con el cursor hasta que aparezca un aviso. */
async function hoverUntilTooltip(page: Page, library: Library) {
  const box = await page.locator(".target").boundingBox();
  if (!box) throw new Error("sin gráfico");
  for (const fy of [0.5, 0.6, 0.4, 0.7, 0.3, 0.8, 0.2, 0.9]) {
    for (let step = 1; step < 24; step++) {
      await page.mouse.move(box.x + (box.width * step) / 24, box.y + box.height * fy);
      await frames(page);
      if (await tooltipShown(page, library)) return true;
    }
  }
  return false;
}

/** Corre una acción y dice si el dibujo cambió. Espera a que la imagen deje de moverse. */
async function changes(page: Page, action: () => Promise<void>) {
  const picture = async () => {
    await page.mouse.move(0, 0);
    let last = await page.locator(".target").screenshot();
    for (let i = 0; i < 20; i++) {
      await frames(page);
      const next = await page.locator(".target").screenshot();
      if (next.equals(last)) return next;
      last = next;
    }
    return last;
  };
  const before = await picture();
  await action();
  await frames(page);
  return !(await picture()).equals(before);
}

async function interaction(browser: Browser, url: string) {
  const open = async (library: Library, chart: ChartId) =>
    (await openGallery(browser, `${url}/?only=${library}:${chart}`)).page;
  const rows: Array<Record<string, string | number>> = [];
  const add = (check: string, results: Record<Library, string>) =>
    rows.push({ comprobación: check, ECharts: results.echarts, "Vega-Lite": results.vega });
  const each = async (check: (library: Library) => Promise<string>) => ({
    echarts: await check("echarts"),
    vega: await check("vega"),
  });
  const yes = (value: boolean) => (value ? "sí" : "no");

  add(
    "Aviso al pasar el cursor (de 12 gráficos)",
    await each(async (library) => {
      const without: string[] = [];
      for (const chart of CHART_IDS) {
        const page = await open(library, chart);
        if (!(await hoverUntilTooltip(page, library))) without.push(chart);
        await page.close();
      }
      return `${CHART_IDS.length - without.length}${without.length ? ` (sin él: ${without.join(", ")})` : ""}`;
    }),
  );

  const at = async (page: Page, fx: number, fy: number) => {
    const box = await page.locator(".target").boundingBox();
    if (!box) throw new Error("sin gráfico");
    return { x: box.x + box.width * fx, y: box.y + box.height * fy };
  };
  const gesture = async (
    library: Library,
    chart: ChartId,
    action: (page: Page) => Promise<void>,
  ) => {
    const page = await open(library, chart);
    const changed = await changes(page, () => action(page));
    await page.close();
    return yes(changed);
  };

  for (const chart of ["line", "scatter", "long"] as const) {
    add(
      `Acercar con la rueda (${chart})`,
      await each((library) =>
        gesture(library, chart, async (page) => {
          const point = await at(page, 0.5, 0.5);
          await page.mouse.move(point.x, point.y);
          await page.mouse.wheel(0, -400);
        }),
      ),
    );
  }

  add(
    "Seleccionar un área (dispersión)",
    await each((library) =>
      gesture(library, "scatter", async (page) => {
        const from = await at(page, 0.3, 0.3);
        const to = await at(page, 0.6, 0.7);
        if (library === "echarts") {
          // El botón de la herramienta de selección: el primero, arriba a la derecha.
          const box = await page.locator(".target").boundingBox();
          if (!box) throw new Error("sin gráfico");
          await page.mouse.click(box.x + box.width - 63, box.y + 23);
        } else {
          await page.keyboard.down("Shift");
        }
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await page.mouse.up();
        if (library === "vega") await page.keyboard.up("Shift");
      }),
    ),
  );

  add(
    "Seleccionar una barra con clic (ranking)",
    await each((library) =>
      gesture(library, "ranking", async (page) => {
        const point = await at(page, 0.4, 0.4);
        await page.mouse.click(point.x, point.y);
      }),
    ),
  );

  add(
    "Paradas de tabulador dentro del gráfico (12 gráficos)",
    await each(async (library) => {
      let stops = 0;
      for (const chart of CHART_IDS) {
        const page = await open(library, chart);
        const seen = new Set<string>();
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          const id = await page.evaluate(() => {
            const active = document.activeElement;
            if (!active?.closest(".target")) return null;
            return `${active.tagName}:${[...document.querySelectorAll("*")].indexOf(active)}`;
          });
          if (id) seen.add(id);
        }
        stops += seen.size;
        await page.close();
      }
      return String(stops);
    }),
  );

  add(
    "Teclado: tabulador, flechas, +, - y Enter cambian el dibujo o abren un aviso (de 12)",
    await each(async (library) => {
      let reacted = 0;
      for (const chart of CHART_IDS) {
        const page = await open(library, chart);
        let tooltip = false;
        const changed = await changes(page, async () => {
          for (const key of ["Tab", "ArrowRight", "ArrowRight", "ArrowDown", "+", "-", "Enter"]) {
            await page.keyboard.press(key);
            await frames(page);
            tooltip ||= await tooltipShown(page, library);
          }
          // El foco puede haber quedado en un botón de la página: se suelta antes de comparar.
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        });
        if (changed || tooltip) reacted += 1;
        await page.close();
      }
      return String(reacted);
    }),
  );
  table("interaction", rows);
}

/**
 * Los nodos con nombre que Chromium entrega a las ayudas técnicas dentro del hueco del gráfico,
 * sin contar los textos sueltos. Se le pide su árbol, no se deduce de los atributos.
 */
async function namedInBrowserTree(page: Page) {
  const session = await page.context().newCDPSession(page);
  const { root } = await session.send("DOM.getDocument", { depth: -1 });
  const { nodeId } = await session.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: ".target",
  });
  const { node } = await session.send("DOM.describeNode", { nodeId, depth: -1 });
  const inside = new Set<number>();
  const walk = (element: typeof node) => {
    inside.add(element.backendNodeId);
    for (const child of element.children ?? []) walk(child);
  };
  walk(node);
  const { nodes } = await session.send("Accessibility.getFullAXTree");
  await session.detach();
  return nodes.filter(
    (entry) =>
      !entry.ignored &&
      inside.has(entry.backendDOMNodeId ?? -1) &&
      !["StaticText", "InlineTextBox"].includes(String(entry.role?.value)) &&
      String(entry.name?.value ?? "").trim() !== "",
  ).length;
}

async function a11y(browser: Browser, url: string) {
  const rows: Array<Record<string, string | number>> = [];
  const samples: Record<string, string> = {};
  for (const renderer of ["canvas", "svg"]) {
    for (const library of LIBRARIES) {
      let described = 0;
      let labelled = 0;
      let exposed = 0;
      for (const chart of CHART_IDS) {
        const { page } = await openGallery(
          browser,
          `${url}/?only=${library}:${chart}&renderer=${renderer}`,
        );
        const found = await page.evaluate(() => {
          const target = document.querySelector(".target");
          if (!target) return [];
          return [target, ...target.querySelectorAll("*")]
            .map((element) => element.getAttribute("aria-label"))
            .filter((value): value is string => Boolean(value?.trim()));
        });
        if (found.length > 0) described += 1;
        labelled += found.length;
        exposed += await namedInBrowserTree(page);
        if (chart === "line") {
          samples[`${library} ${renderer}`] = [
            ...found.slice(0, 4).map((value) => value.slice(0, 300)),
          ].join("\n");
        }
        await page.close();
      }
      rows.push({
        candidata: library,
        dibujo: renderer,
        "gráficos con alguna descripción (de 12)": described,
        "etiquetas aria en total": labelled,
        "nodos con nombre en el árbol de Chromium": exposed,
      });
    }
  }
  table("a11y", rows);
  for (const [name, text] of Object.entries(samples)) console.log(`\n--- ${name} (line)\n${text}`);
}

async function exportImages(browser: Browser, url: string) {
  const rows = [];
  for (const renderer of ["canvas", "svg"]) {
    for (const library of LIBRARIES) {
      const { page, errors } = await openGallery(browser, `${url}/?renderer=${renderer}`);
      const result = await page.evaluate(async (lib) => {
        let png = 0;
        let svg = 0;
        const failures: string[] = [];
        for (const [key, handle] of window.__gallery?.mounted ?? []) {
          if (!key.startsWith(`${lib}:`)) continue;
          try {
            const image = new Image();
            image.src = await handle.toPNG();
            await image.decode();
            if (image.src.startsWith("data:image/png") && image.width > 50) png += 1;
          } catch (error) {
            failures.push(`${key} png: ${String(error)}`);
          }
          try {
            const image = new Image();
            image.src = await handle.toSVG();
            await image.decode();
            if (image.src.startsWith("data:image/svg+xml") && image.width > 50) svg += 1;
          } catch (error) {
            failures.push(`${key} svg: ${String(error)}`);
          }
        }
        return { png, svg, failures };
      }, library);
      rows.push({
        candidata: library,
        "dibujo en pantalla": renderer,
        "PNG que se abren (de 12)": result.png,
        "SVG que se abren (de 12)": result.svg,
      });
      for (const failure of [...errors, ...result.failures]) console.log(failure);
      await page.close();
    }
  }
  table("export", rows);
}

type Mixer = Parameters<ReturnType<ReturnType<typeof scale>>["interpolate"]>[0];

// Vega exporta `interpolate`, pero sus tipos no lo declaran.
const { interpolate } = vegaRuntime as unknown as { interpolate(name: string): Mixer };

/** La escala continua entre los dos extremos, como la mezcla cada librería. */
async function ramp(library: Library, [from, to]: [string, string]) {
  const { color } = await import("echarts");
  const mix =
    library === "echarts"
      ? (t: number) => String(color.lerp(t, [from, to]))
      : // Vega mezcla sus rampas en HCL.
        scale("linear")().domain([0, 1]).range([from, to]).interpolate(interpolate("hcl"));
  return Array.from({ length: 1001 }, (_, step) => String(mix(step / 1000)));
}

/** El aclarado con que ECharts resalta una marca, calculado desde un color del tema. */
async function lifted(tokens: ReturnType<typeof chartTokens>) {
  const { color } = await import("echarts");
  return [...tokens.categorical, ...tokens.sequential].map((value) =>
    String(color.lift(value, -0.1)),
  );
}

async function theme(browser: Browser, url: string) {
  const absurd = absurdTheme();
  const rows = [];
  const detail: Array<Record<string, string>> = [];
  for (const library of LIBRARIES) {
    let changed = 0;
    let cleanAtRest = 0;
    let cleanOnHover = 0;
    for (const chart of CHART_IDS) {
      const address = `${url}/?only=${library}:${chart}&renderer=svg`;
      const factory = await openGallery(browser, address);
      const original = await factory.page.locator(".panel").screenshot();
      await factory.page.close();
      const { page } = await openGallery(browser, address, { theme: absurd });
      if (!original.equals(await page.locator(".panel").screenshot())) changed += 1;
      const tokens = chartTokens(absurd, modeFor(chart, "light"));
      const steps = await ramp(library, tokens.sequential);
      const scope = ".target, #vg-tooltip-element";
      const report = async (moment: string, extra: string[]) => {
        const outside = (await colorsIn(page, scope)).filter(([value]) =>
          outsideTheme(value, tokens, [...steps, ...extra]),
        );
        for (const [value, where] of outside) {
          detail.push({
            candidata: library,
            gráfico: chart,
            momento: moment,
            color: value,
            dónde: where,
          });
        }
        return outside.length === 0;
      };
      if (await report("en reposo", [])) cleanAtRest += 1;
      await hoverUntilTooltip(page, library);
      const derived = library === "echarts" ? await lifted(tokens) : [];
      if (await report("con el cursor encima", derived)) cleanOnHover += 1;
      await page.close();
    }
    rows.push({
      candidata: library,
      "cambian con otro tema (de 12)": changed,
      "en reposo, sin colores de fuera del tema (de 12)": cleanAtRest,
      "con el cursor y el aviso, sin colores de fuera del tema (de 12)": cleanOnHover,
    });
  }
  table("theme", rows);
  if (detail.length > 0) table("theme-outside", detail);
  await rawOklch();
}

/** Un token en `oklch()`, que el esquema del tema permite, mezclado tal cual por cada librería. */
async function rawOklch() {
  // Rojo y azul puros escritos en oklch(): el punto medio correcto en sRGB es un morado.
  const ends = ["oklch(0.628 0.2577 29.23)", "oklch(0.452 0.3132 264.05)"];
  const { color } = await import("echarts");
  const attempt = (mix: () => unknown) => {
    try {
      return String(mix());
    } catch (error) {
      return `falla: ${error instanceof Error ? error.constructor.name : String(error)}`;
    }
  };
  const row = (name: string, range: string[]) => ({
    mezcla: name,
    "ECharts (color.lerp)": attempt(() => color.lerp(0.5, range)),
    "Vega (escala lineal)": attempt(() => scale("linear")().domain([0, 1]).range(range)(0.5)),
  });
  table("theme-oklch", [
    row("Entregado en oklch, sin convertir", ends),
    row("Pasado a hexadecimal por la capa", ends.map(toHex)),
  ]);
}

async function csp(browser: Browser) {
  const site = await serve(SITE, { "content-security-policy": APP_CONTENT_SECURITY_POLICY });
  const rows = [];
  const variants: Array<[string, Library, string]> = [
    ["ECharts con su aviso en HTML, el de fábrica", "echarts", "&htmltooltip=1"],
    ["ECharts con el aviso dibujado en el gráfico (richText), como la galería", "echarts", ""],
    ["Vega-Lite con intérprete y aviso con estilos en archivo", "vega", ""],
    ["Vega-Lite con expresiones compiladas", "vega", "&compiled=1"],
  ];
  try {
    for (const [name, library, query] of variants) {
      let drawn = 0;
      let tooltips = 0;
      const violations = new Map<string, number>();
      for (const chart of CHART_IDS) {
        const page = await browser.newPage({ viewport: DESKTOP });
        await page.addInitScript(() => {
          const list: string[] = [];
          Object.assign(window, { __violations: list });
          document.addEventListener("securitypolicyviolation", (event) => {
            list.push(`${event.violatedDirective} ${event.blockedURI}`);
          });
        });
        await page.goto(`${site.url}/?only=${library}:${chart}${query}`);
        const failures = await page.evaluate(() => window.__gallery?.ready);
        if (failures?.length === 0) {
          drawn += 1;
          if (await hoverUntilTooltip(page, library)) tooltips += 1;
        }
        const list = await page.evaluate(
          () => (window as unknown as { __violations: string[] }).__violations,
        );
        for (const item of list) violations.set(item, (violations.get(item) ?? 0) + 1);
        await page.close();
      }
      rows.push({
        variante: name,
        "dibujados (de 12)": drawn,
        "con aviso al pasar (de 12)": tooltips,
        "violaciones de la política": [...violations.values()].reduce((a, b) => a + b, 0),
        cuáles: [...violations.keys()].join("; ") || "ninguna",
      });
    }
  } finally {
    await site.close();
  }
  table("csp", rows);
}

const asked = process.argv.slice(2);
const wants = (name: string) => asked.length === 0 || asked.includes(name);
const site = await serve(SITE);
const browser = await launch();
try {
  console.log(`Tema: fábrica (${factoryTheme.light.chart1}).`);
  if (wants("weight")) await weight();
  if (wants("draw")) await draw(browser, site.url);
  if (wants("interaction")) await interaction(browser, site.url);
  if (wants("a11y")) await a11y(browser, site.url);
  if (wants("export")) await exportImages(browser, site.url);
  if (wants("theme")) await theme(browser, site.url);
  if (wants("csp")) await csp(browser);
} finally {
  await browser.close();
  await site.close();
}
