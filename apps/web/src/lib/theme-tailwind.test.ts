/**
 * `app/globals.css` is the second list of tokens: the one that says which classes exist. Here it is
 * really compiled with Tailwind and compared with the variables the server writes.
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
/** The base pieces: the app rules apply the same to them (ADR 0161). */
const UI = fileURLToPath(new URL("../../../../packages/ui/src", import.meta.url));
const everything = () => [...sources(SRC), ...sources(UI)];
/** The widgets and what they share: they name theme variables in their classes (ADR 0186). */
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

/** A Tailwind compiler with `globals.css`. It accumulates the classes asked of it. */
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

/** A text between quotes, of whatever type. */
const QUOTED = /(["'`])(?:(?!\1)[^\\]|\\.)*\1/g;

/** Whether the class produces a rule of its own. */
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
    // In a class the variable goes without `var(`: `stroke-(length:--mx-stroke-spark)`.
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

  // Without it, a text with no size of its own is drawn with that of the browser: 16 px.
  it("the page says the size of a text that does not say its own", () => {
    const rules = [...build([]).matchAll(/(?:^|[\s}])body\s*\{([^}]*)\}/g)].map((m) => m[1] ?? "");
    const said = rules.join(";");
    expect(said).toMatch(/font-size:\s*var\(--mx-text-body\)/);
    expect(said).toMatch(/line-height:\s*var\(--mx-text-body-line\)/);
  });

  it("el paso de texto con espaciado entre letras lo lleva en su clase", () => {
    const css = build(["text-display"]);
    expect(css).toContain("var(--mx-text-display-tracking");
    expect(compiledTheme).toContain("--mx-text-display-tracking:-0.02em;");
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
  // What Tailwind generates without going through the theme, and so cannot be erased from it.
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
 * No widget writes a size (ADR 0186). A list of class names is not looked at: all the classes the
 * widgets and the common piece write are compiled with Tailwind, and the CSS that comes out is looked
 * at. A size that does not come from the theme is seen there whatever class brought it: a written
 * length, a variable that is not of the theme (Tailwind's container widths), a stroke width that is
 * not a variable, or a container or viewport query with a width that is not on the scale.
 */
describe("los widgets no escriben medidas: se mira el CSS que compilan sus clases (ADR 0186)", () => {
  /** A length with any CSS length unit, also the container and viewport ones. */
  const LENGTH =
    /(?<![\w.])-?(?:\d+\.?\d*|\.\d+)(?:px|cm|mm|q|in|pt|pc|r?em|r?ex|r?cap|r?ch|r?ic|r?lh|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))(?![\w-])/gi;
  /** The variables a widget class can read: the theme ones, the unit and Tailwind's. */
  const THEME_VARIABLE = /^--(mx|tw)-|^--spacing$/;
  /**
   * The only class whose pixels are accepted: `sr-only` hides from view and leaves the text to the
   * screen reader with a 1 px box. It is not a page size.
   */
  const EXEMPT = new Set([".sr-only"]);
  const cellWidths = new Set(Object.values(cellBreakpointScale).map(rem));
  const windowWidths = new Set(Object.values(breakpointScale).map(rem));
  const cellNames = new Set(Object.keys(cellBreakpointScale).map((name) => `cell-${name}`));

  const withoutComments = (text: string) =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  /** The classes there can be in a file: each word of each text between quotes. */
  const candidatesIn = (text: string) =>
    (withoutComments(text).match(QUOTED) ?? [])
      .flatMap((literal) => literal.slice(1, -1).split(/\s+|\$\{|\}/))
      .map((word) => word.replace(/^["'`]+|["'`]+$/g, ""))
      .filter((word) => word.length > 0);

  /**
   * What is inside `@layer utilities { … }`: only the requested classes, without the base or the
   * theme.
   */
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

  /** Each hand-written size in these classes, said by where it was seen. */
  async function measureOffenders(candidates: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    // A container breakpoint (`@sm:`, `@max-3xs:`, `@min-[10rem]:`, `@cell-2xl:`) has to be one of
    // the cell's; one that is not on the scale generates nothing and would not be seen in the CSS.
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
        // A zero length (`m-0`, `inset-0`) is not a size.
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
    // That it really sees the widget classes: some that have been there since task 12.
    expect(candidates).toEqual(expect.arrayContaining(["@container", "font-figure", "fill-none"]));
    expect(await measureOffenders(candidates)).toEqual([]);
    // And those that read the new scales come out with their variable or their cell width.
    const css = utilities((await newCompiler()).build(candidates));
    expect(css).toContain("stroke-width: var(--mx-stroke-spark)");
    expect(css).toContain(`@container (width >= ${rem(cellBreakpointScale.md)})`);
    expect(css).toContain("var(--mx-layout-column-min)");
  });

  it("a class that names a radius of the theme is one the theme has", async () => {
    // One it does not have generates nothing: the corner comes out square and nobody is told.
    const named = (text: string) =>
      candidatesIn(text)
        .map((word) => word.split(":").at(-1) ?? "")
        .filter((word) => /^rounded(?:-[a-z]{1,2})?-theme(?:-|$)/.test(word));
    const asked = [
      ...new Set(
        [...widgetSources(), ...everything()].flatMap((path) => named(readFileSync(path, "utf8"))),
      ),
    ];
    expect(asked).toContain("rounded-theme-small");
    expect(named('"p-1 hover:rounded-theme-medium"')).toEqual(["rounded-theme-medium"]);
    const css = (await newCompiler()).build([...asked, "rounded-theme-medium"]);
    expect(asked.filter((name) => !exists(css, name))).toEqual([]);
    expect(exists(css, "rounded-theme-medium")).toBe(false);
  });

  it.each([
    // The previous ones.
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
    // Those the review saw pass through the name rule.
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
    // A cell breakpoint that is not on the scale: it generates nothing. Its name is one no scale will
    // have, and not the next one of this scale, which the day it exists is no longer an example.
    "@cell-none:block",
    "@max-cell-none:hidden",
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
