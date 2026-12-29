/**
 * `app/globals.css` es la segunda lista de tokens: la que dice qué clases existen. Aquí se
 * compila de verdad con Tailwind y se compara con las variables que escribe el servidor.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  breakpointScale,
  cellBreakpointScale,
  componentColors,
  factoryTheme,
  fontWeightScale,
  textScale,
} from "@mixto/core";
import { compile } from "tailwindcss";
import { beforeAll, describe, expect, it } from "vitest";
import { kebab, rem, themeCss } from "./theme-css";

const SRC = fileURLToPath(new URL("..", import.meta.url));
/** Las piezas base: las reglas de la app valen igual para ellas (ADR 0161). */
const UI = fileURLToPath(new URL("../../../../packages/ui/src", import.meta.url));
const everything = () => [...sources(SRC), ...sources(UI)];
/** Los widgets y lo que comparten: nombran variables del tema en sus clases (ADR 0186). */
const PACKAGES = fileURLToPath(new URL("../../../../packages", import.meta.url));
const widgetSources = () =>
  readdirSync(PACKAGES)
    .filter((name) => name.startsWith("widget-") || name === "widgets-kit")
    .map((name) => join(PACKAGES, name, "src"))
    .filter((dir) => existsSync(dir))
    .flatMap((dir) => sources(dir));
const globals = readFileSync(join(SRC, "app/globals.css"), "utf8");
const compiledTheme = themeCss(factoryTheme);
const declared = new Set([...compiledTheme.matchAll(/(--mx-[a-z0-9-]+):/g)].map((m) => m[1]));

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Un compilador de Tailwind con `globals.css`. Acumula las clases que se le piden. */
async function newCompiler() {
  const require = createRequire(import.meta.url);
  return compile(globals, {
    loadStylesheet: async (id) => {
      const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
}

let build: (candidates: string[]) => string;

beforeAll(async () => {
  const compiler = await newCompiler();
  build = (candidates) => compiler.build(candidates);
});

/** Un texto entre comillas, del tipo que sea. */
const QUOTED = /(["'`])(?:(?!\1)[^\\]|\\.)*\1/g;

/** Si la clase produce una regla propia. */
const exists = (css: string, name: string) =>
  css.includes(`.${name.replace(/[:/]/g, (c) => `\\${c}`)} {`) ||
  css.includes(`.${name.replace(/[:/]/g, (c) => `\\${c}`)}{`);

describe("clases de Tailwind y variables del tema", () => {
  it("toda variable que nombra la app la escribe el tema", () => {
    const used = everything()
      .filter((path) => !path.endsWith("theme-css.ts"))
      .flatMap((path) =>
        [...readFileSync(path, "utf8").matchAll(/var\((--mx-[a-z0-9-]+)\)/g)].map(
          (m) => m[1] ?? "",
        ),
      );
    expect(used.length).toBeGreaterThan(50);
    expect([...new Set(used)].filter((name) => !declared.has(name))).toEqual([]);
  });

  it("toda variable del tema que nombra un widget la escribe el tema", () => {
    const files = widgetSources();
    expect(files.map((path) => path.slice(PACKAGES.length + 1))).toEqual(
      expect.arrayContaining([
        join("widgets-kit", "src", "figure.tsx"),
        join("widget-kpi-card", "src", "component.tsx"),
      ]),
    );
    // En una clase la variable va sin `var(`: `stroke-(length:--mx-stroke-spark)`.
    const used = files.flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/(--mx-[a-z0-9-]*[a-z0-9])/g)].map((m) => m[1] ?? ""),
    );
    expect(used).toEqual(
      expect.arrayContaining(["--mx-stroke-spark", "--mx-stroke-icon", "--mx-layout-column-min"]),
    );
    expect([...new Set(used)].filter((name) => !declared.has(name))).toEqual([]);
  });

  it("cada rol de texto, peso y color de componente tiene su clase, atada a su variable", () => {
    const expected = [
      ...Object.keys(textScale).map((n) => [`text-${kebab(n)}`, `--mx-text-${kebab(n)}`]),
      ...Object.keys(fontWeightScale).map((n) => [`font-${n}`, `--mx-weight-${n}`]),
      ...Object.keys(componentColors).map((n) => [`bg-${kebab(n)}`, `--mx-${kebab(n)}`]),
      ["h-control", "--mx-control-height"],
      ["h-control-small", "--mx-control-small-height"],
      ["px-control-x", "--mx-control-padding-x"],
      ["h-touch", "--mx-touch-height"],
      ["h-table-row", "--mx-table-row-height"],
      ["p-card", "--mx-card-padding"],
      ["p-4", "--mx-space-unit"],
      ["rounded-theme", "--mx-radius"],
      ["rounded-theme-small", "--mx-radius-small"],
      ["rounded-theme-large", "--mx-radius-large"],
      ["rounded-pill", "--mx-radius-pill"],
      ["rounded-panel", "--mx-radius-panel"],
      ["shadow-raised", "--mx-shadow-raised"],
      ["shadow-floating", "--mx-shadow-floating"],
      ["layer-sticky", "--mx-layer-sticky"],
      ["layer-nav", "--mx-layer-nav"],
      ["layer-overlay", "--mx-layer-overlay"],
      ["layer-popover", "--mx-layer-popover"],
      ["numeric", "--mx-numeric"],
      ["border-b-thick", "--mx-border-thick"],
      ["animate-pulse", "--mx-duration-pulse"],
      ["transition-colors", "--mx-duration-base"],
      ["font-heading", "--mx-font-heading"],
    ] as const;
    for (const [name, variable] of expected) {
      const css = build([name]);
      expect(exists(css, name), name).toBe(true);
      expect(css, name).toContain(`var(${variable}`);
      expect(declared, variable).toContain(variable);
    }
  });

  it("el paso de texto con espaciado entre letras lo lleva en su clase", () => {
    const css = build(["text-display"]);
    expect(css).toContain("var(--mx-text-display-tracking");
    expect(compiledTheme).toContain("--mx-text-display-tracking:-0.035em;");
  });

  it("las escalas propias de Tailwind no existen", () => {
    const banned = [
      "text-sm",
      "text-lg",
      "text-2xl",
      "font-medium",
      "font-bold",
      "rounded-md",
      "rounded-lg",
      "shadow-md",
      "shadow-lg",
      "bg-blue-500",
      "text-white",
      "ease-in-out",
    ];
    const css = build(banned);
    expect(banned.filter((name) => exists(css, name))).toEqual([]);
  });

  it("el pulso de carga sigue teniendo su animación", () => {
    const css = build(["animate-pulse"]);
    expect(css).toContain("@keyframes pulse");
    expect(css).toContain("pulse var(--mx-duration-pulse) var(--mx-ease-pulse) infinite");
  });

  it("los puntos de quiebre son los de la escala", () => {
    const found = Object.fromEntries(
      [...globals.matchAll(/--breakpoint-([a-z0-9]+):\s*([\d.]+rem);/g)].map((m) => [m[1], m[2]]),
    );
    expect(found).toEqual(
      Object.fromEntries(Object.entries(breakpointScale).map(([n, px]) => [n, rem(px)])),
    );
  });
  it("los puntos de quiebre de la celda son los de la escala, y cada uno tiene su variante", () => {
    const found = Object.fromEntries(
      [...globals.matchAll(/--container-cell-([a-z0-9]+):\s*([\d.]+rem);/g)].map((m) => [
        m[1],
        m[2],
      ]),
    );
    const scale = Object.entries(cellBreakpointScale);
    expect(found).toEqual(Object.fromEntries(scale.map(([n, px]) => [n, rem(px)])));
    for (const [name, px] of scale) {
      const css = build([`@cell-${name}:text-display`]);
      expect(css, name).toContain(`@container (width >= ${rem(px)})`);
    }
  });
});

describe("los componentes leen solo semánticos y de componente", () => {
  // Lo que Tailwind genera sin pasar por el tema, y por eso no se puede borrar desde él.
  const BY_HAND =
    /(?<![\w-])(text-(xs|sm|base|lg|xl|[2-9]xl)|font-(thin|light|normal|medium|semibold|bold|black)|rounded(-(xs|sm|md|lg|xl|2xl|3xl|full))?(?![\w-])|shadow-(2xs|xs|sm|md|lg|xl|2xl)|z-\d+|z-\[|duration-\d+|delay-\d+|leading-[\w[]+|tracking-[\w[]+|tabular-nums|border(-[trblxy])?-[248])(?![\w-])|(?<![\w-])(text|rounded|shadow|font|duration|ease|z)-\[/;

  const offenders = (text: string) =>
    (text.match(QUOTED) ?? []).filter((literal) => BY_HAND.test(literal));

  it("ningún componente escribe un tamaño, un peso, una capa o una duración a mano", () => {
    const found = everything()
      .filter((path) => /\.tsx?$/.test(path))
      .flatMap((path) =>
        offenders(readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")).map(
          (literal) => `${path}: ${literal}`,
        ),
      );
    expect(found).toEqual([]);
  });

  it("la regla detecta cada forma", () => {
    for (const name of [
      "text-sm",
      "sm:font-medium",
      "rounded",
      "rounded-full",
      "z-50",
      "p-1 z-10",
      "duration-200",
      "leading-tight",
      "tabular-nums",
      "text-[13px]",
      "border-b-2",
    ]) {
      expect(offenders(`"${name}"`), name).toHaveLength(1);
    }
    for (const name of ["text-body", "rounded-theme", "layer-nav", "border-b", "font-strong"]) {
      expect(offenders(`"${name}"`), name).toEqual([]);
    }
  });
});

/**
 * Ningún widget escribe una medida (ADR 0186). No se mira una lista de nombres de clase: se compilan
 * con Tailwind todas las clases que escriben los widgets y la pieza común, y se mira el CSS que sale.
 * Una medida que no viene del tema se ve ahí sea cual sea la clase que la trajo: un largo escrito,
 * una variable que no es del tema (los anchos de contenedor de Tailwind), un grosor de trazo que no
 * es una variable, o una consulta de contenedor o de ventana con un ancho que no está en la escala.
 */
describe("los widgets no escriben medidas: se mira el CSS que compilan sus clases (ADR 0186)", () => {
  /** Un largo con cualquier unidad de largo de CSS, también las de contenedor y de ventana. */
  const LENGTH =
    /(?<![\w.])-?(?:\d+\.?\d*|\.\d+)(?:px|cm|mm|q|in|pt|pc|r?em|r?ex|r?cap|r?ch|r?ic|r?lh|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))(?![\w-])/gi;
  /** Las variables que una clase de widget puede leer: las del tema, la unidad y las de Tailwind. */
  const THEME_VARIABLE = /^--(mx|tw)-|^--spacing$/;
  /**
   * La única clase cuyos píxeles se aceptan: `sr-only` esconde a la vista y deja el texto al lector
   * de pantalla con un cuadro de 1 px. No es una medida de la página.
   */
  const EXEMPT = new Set([".sr-only"]);
  const cellWidths = new Set(Object.values(cellBreakpointScale).map(rem));
  const windowWidths = new Set(Object.values(breakpointScale).map(rem));
  const cellNames = new Set(Object.keys(cellBreakpointScale).map((name) => `cell-${name}`));

  const withoutComments = (text: string) =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  /** Las clases que puede haber en un archivo: cada palabra de cada texto entre comillas. */
  const candidatesIn = (text: string) =>
    (withoutComments(text).match(QUOTED) ?? [])
      .flatMap((literal) => literal.slice(1, -1).split(/\s+|\$\{|\}/))
      .map((word) => word.replace(/^["'`]+|["'`]+$/g, ""))
      .filter((word) => word.length > 0);

  /** Lo de dentro de `@layer utilities { … }`: solo las clases pedidas, sin la base ni el tema. */
  function utilities(css: string): string {
    const start = css.indexOf("@layer utilities {");
    if (start < 0) return "";
    let depth = 0;
    for (let i = css.indexOf("{", start); i < css.length; i++) {
      if (css[i] === "{") depth++;
      if (css[i] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, i);
    }
    throw new Error("unclosed utilities layer");
  }

  /** Cada medida escrita a mano en estas clases, dicha por dónde se vio. */
  async function measureOffenders(candidates: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    // Un punto de quiebre de contenedor (`@sm:`, `@max-3xs:`, `@min-[10rem]:`, `@cell-xl:`) tiene
    // que ser uno de la celda; uno que no está en la escala no genera nada y no se vería en el CSS.
    for (const candidate of candidates) {
      for (const [, name = ""] of candidate.matchAll(
        /(?:^|:)@(?:min-|max-)?([^:/]+)(?:\/[^:]*)?:/g,
      )) {
        if (!cellNames.has(name))
          found.push(`${candidate}: @${name} no está en cellBreakpointScale`);
      }
    }
    const css = utilities((await newCompiler()).build([...candidates]));
    for (const [, kind = "", condition = ""] of css.matchAll(/@(container|media)\s*([^{]*)\{/g)) {
      const widths = kind === "container" ? cellWidths : windowWidths;
      for (const [length] of condition.matchAll(LENGTH)) {
        if (!widths.has(length)) found.push(`@${kind} ${condition.trim()}`);
      }
    }
    for (const [, rawSelector = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = rawSelector.trim();
      if (selector.startsWith("@") || EXEMPT.has(selector)) continue;
      for (const declaration of body.split(";").map((d) => d.trim())) {
        if (declaration === "") continue;
        // Un largo de cero (`m-0`, `inset-0`) no es una medida.
        const lengths = [...declaration.matchAll(LENGTH)].map(([length]) => length);
        if (lengths.some((length) => Number.parseFloat(length) !== 0)) {
          found.push(`${selector} { ${declaration} }`);
        }
        for (const [, variable = ""] of declaration.matchAll(/var\((--[\w-]+)/g)) {
          if (!THEME_VARIABLE.test(variable)) found.push(`${selector} { ${declaration} }`);
        }
        if (/^stroke-width\s*:(?!\s*var\(--[\w-]+\)$)/.test(declaration)) {
          found.push(`${selector} { ${declaration} }`);
        }
      }
    }
    return [...new Set(found)];
  }

  it("mira las clases de cada widget y de la pieza común, y ninguna trae una medida propia", async () => {
    const files = widgetSources().filter((path) => /\.tsx?$/.test(path));
    const candidates = [
      ...new Set(files.flatMap((path) => candidatesIn(readFileSync(path, "utf8")))),
    ];
    // Que de verdad ve las clases de los widgets: algunas que están desde la tarea 12.
    expect(candidates).toEqual(expect.arrayContaining(["@container", "font-figure", "fill-none"]));
    expect(await measureOffenders(candidates)).toEqual([]);
    // Y las que leen las escalas nuevas salen con su variable o su ancho de celda.
    const css = utilities((await newCompiler()).build(candidates));
    expect(css).toContain("stroke-width: var(--mx-stroke-spark)");
    expect(css).toContain(`@container (width >= ${rem(cellBreakpointScale.md)})`);
    expect(css).toContain("var(--mx-layout-column-min)");
  });

  it.each([
    // Las de antes.
    "grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))]",
    "w-px",
    "before:w-px",
    "gap-px",
    "stroke-2",
    "stroke-[1.25]",
    "stroke-[1.25px]",
    "border-b",
    "border-2",
    "border-l-2",
    "ring-1",
    "outline-2",
    "divide-x-2",
    "max-w-xs",
    "w-3xs",
    "max-w-[.5em]",
    "translate-y-[-0.5rem]",
    "@3xs:block",
    "@sm:block",
    "@min-[10rem]:block",
    "@max-[20rem]:hidden",
    // Las que la revisión vio pasar por la regla de nombres.
    "@max-3xs:block",
    "@max-sm:block",
    "@min-xs:block",
    "md:@max-3xs:block",
    "basis-xs",
    "columns-xs",
    "w-(--container-3xs)",
    "ring-offset-2",
    "outline-offset-2",
    "w-[3cqw]",
    "h-[10dvh]",
    "mt-[2lh]",
    "w-[5mm]",
    // Un punto de quiebre de celda que no está en la escala: no genera nada.
    "@cell-xl:block",
    "@max-cell-xl:hidden",
  ])("da rojo con %s", async (candidate) => {
    expect(await measureOffenders([candidate])).not.toEqual([]);
  });

  it("deja pasar lo que sale del tema", async () => {
    expect(
      await measureOffenders([
        "grid-cols-[repeat(auto-fit,minmax(min(100%,var(--mx-layout-column-min)),1fr))]",
        "stroke-(length:--mx-stroke-spark)",
        "stroke-(length:--mx-border-thick)",
        "stroke-(length:--spacing)",
        "before:w-(--mx-border-thin)",
        "@container",
        "@cell-sm:text-display-small",
        "@cell-md:text-display",
        "@max-cell-sm:hidden",
        "md:text-display",
        "max-w-44",
        "max-h-20",
        "min-h-7",
        "size-3",
        "p-0.5",
        "-ml-4",
        "inset-0.5",
        "w-1/2",
        "sr-only",
        "stroke-current",
        "stroke-chart-1",
      ]),
    ).toEqual([]);
  });
});
