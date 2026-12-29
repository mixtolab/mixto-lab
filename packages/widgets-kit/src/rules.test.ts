/**
 * What no widget nor the piece they share writes in its code (ADR 0173 and 0184): a color, a visible
 * text or a `style` attribute (the content policy blocks it, ADR 0058). Nor the thickness or size of
 * a drawing as an attribute (ADR 0186). That classes do not bring a size of their own is looked at
 * by `apps/web/src/lib/theme-tailwind.test.ts` over the CSS Tailwind compiles, which belongs to the
 * app: a list of class names fell short.
 *
 * The rules live only here and apply to all `packages/widget-*\/src` and to this piece, with their
 * subfolders: a new widget is covered without copying anything. Before, each widget carried a copy
 * of this file and the piece compared the copies, which is warning, not preventing.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findShapes,
  type Parsed,
  parseAll,
  type ShapeOptions,
  withoutComments,
} from "../test/code-shapes";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/;
const PALETTE_CLASS =
  /\b(bg|text|border|ring|fill|stroke|outline|from|to|via|shadow|decoration|divide|accent|caret|placeholder)-(black|white|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b|\b(bg|text|border|fill|stroke)-\[/;
const JSX_TEXT = /(?<!=)>\s*[\p{L}][^<>{}]*</u;
const TEXT_ATTRIBUTE = /\b(aria-label|title|placeholder|alt)="[^"]*\p{L}[^"]*"/u;
const STYLE_ATTRIBUTE = /\bstyle=/;
/**
 * The thickness or size of a drawing written as an attribute: it does not go through any class, so
 * the compiled CSS does not see it. A drawing goes in `viewBox` and takes its size and stroke from
 * theme classes.
 */
const MEASURE_ATTRIBUTE = /\b(strokeWidth|stroke-width|width|height)=/;

/** The rules, and to which files each applies. */
const RULES: readonly (readonly [RegExp, RegExp])[] = [
  [LITERAL_COLOR, /\.tsx?$/],
  [PALETTE_CLASS, /\.tsx?$/],
  [JSX_TEXT, /\.tsx$/],
  [TEXT_ATTRIBUTE, /\.tsx$/],
  [STYLE_ATTRIBUTE, /\.tsx?$/],
];

/** The rule of sizes that are not classes (ADR 0186), in the components. */
const MEASURE_RULES: readonly (readonly [RegExp, RegExp])[] = [[MEASURE_ATTRIBUTE, /\.tsx$/]];

/** The files of `dir` and its subfolders whose name matches `keep`. */
function filesIn(dir: string, keep: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) filesIn(full, keep, out);
    else if (keep.test(entry.name)) out.push(full);
  }
  return out;
}

/** The code files of `dir` and its subfolders, without the test ones. */
const sourceFiles = (dir: string) =>
  filesIn(dir, /\.tsx?$/).filter((file) => !/\.test\.tsx?$/.test(file));

/**
 * The code files of `dir`, read by the compiler, with their name relative to `base`. The same is
 * read only once: the tree serves to remove comments and for the rule.
 */
const parsedCache = new Map<string, Map<string, Parsed>>();
function parsedIn(dir: string, base: string): Map<string, Parsed> {
  const sources = Object.fromEntries(
    sourceFiles(dir).map((file) => [relative(base, file), readFileSync(file, "utf8")]),
  );
  const key = JSON.stringify(sources);
  const cached = parsedCache.get(key);
  if (cached !== undefined) return cached;
  const parsed = parseAll(sources);
  parsedCache.set(key, parsed);
  return parsed;
}

/**
 * Each line of `dir` that breaks a rule, as `file:line: text`. Comments are removed with the tree:
 * a `"/*"` or an `"a//b"` inside a text no longer hide what follows.
 */
function offendersIn(dir: string, base = dir, rules = RULES): string[] {
  return [...parsedIn(dir, base)].flatMap(([name, parsed]) =>
    withoutComments(parsed)
      .split("\n")
      .flatMap((line, i) =>
        rules.some(([rule, only]) => only.test(name) && rule.test(line))
          ? [`${name}:${i + 1}: ${line.trim()}`]
          : [],
      ),
  );
}

/** Each form of raw HTML, code or built address in `dir`, as `file:line: form`. */
function shapesIn(dir: string, base = dir, options: ShapeOptions = {}): string[] {
  return [...parsedIn(dir, base)].flatMap(([name, parsed]) =>
    findShapes(parsed, options).map(({ line, shape }) => `${name}:${line}: ${shape}`),
  );
}

/** The forms the rule finds in a single file written here. */
function shapesOf(code: string, options: ShapeOptions = {}): string[] {
  const parsed = parseAll({ "probe.tsx": code }).get("probe.tsx");
  if (parsed === undefined) throw new Error("no se leyó el archivo de prueba");
  return findShapes(parsed, options).map(({ line, shape }) => `${line}: ${shape}`);
}

/** The `src` folders of each widget of the repo (also the test ones) and that of this piece. */
const WIDGET_SOURCES = readdirSync(PACKAGES)
  .filter((name) => name.startsWith("widget-"))
  .map((name) => join(PACKAGES, name, "src"))
  .filter((dir) => existsSync(dir));

describe("el código de los widgets y de la pieza que comparten", () => {
  it("mira esta pieza y cada widget del repo", () => {
    expect(sourceFiles(SRC).map((file) => relative(SRC, file))).toEqual(
      expect.arrayContaining(["delta.tsx", "figure.tsx"]),
    );
    const names = WIDGET_SOURCES.map((dir) => relative(PACKAGES, dir));
    expect(names).toEqual(
      expect.arrayContaining([
        join("widget-kpi-card", "src"),
        join("widget-kpi-row", "src"),
        join("widget-goal-gauge", "src"),
      ]),
    );
  });

  it("no escribe un color, un texto visible ni el atributo style", () => {
    const found = [SRC, ...WIDGET_SOURCES].flatMap((dir) => offendersIn(dir, PACKAGES));
    expect(found).toEqual([]);
  });

  it("no escribe el grosor ni el tamaño de un dibujo como atributo (ADR 0186)", () => {
    const found = [SRC, ...WIDGET_SOURCES].flatMap((dir) =>
      offendersIn(dir, PACKAGES, MEASURE_RULES),
    );
    expect(found).toEqual([]);
  });

  it("no lee HTML crudo, no corre un texto como código ni arma una dirección (ADR 0208)", () => {
    const found = [SRC, ...WIDGET_SOURCES].flatMap((dir) => shapesIn(dir, PACKAGES));
    expect(found).toEqual([]);
  });

  it("el texto, la sección y las pestañas no escriben ninguna dirección (ADR 0208)", () => {
    const dirs = WIDGET_SOURCES.filter((dir) =>
      /^widget-(text|section|tabs)$/.test(relative(PACKAGES, join(dir, ".."))),
    );
    expect(dirs).toHaveLength(3);
    const found = dirs.flatMap((dir) => shapesIn(dir, PACKAGES, { noUrls: true }));
    expect(found).toEqual([]);
    expect(shapesOf('<a href="https://ejemplo.test">x</a>', { noUrls: true })).toEqual([
      "1: una dirección (href)",
    ]);
  });

  /**
   * The 18 forms of the review probe (`sondeo-regla.mjs`), and others of the same family. With the
   * previous rule, over the text, 14 of the 18 passed.
   */
  it("la regla ve cada forma por lo que es, no por cómo se escribió", () => {
    const shapes: readonly [string, string][] = [
      ["Function sin new", "const f = Function(text); f();"],
      ["globalThis eval armado", 'globalThis["ev" + "al"](text);'],
      ["setTimeout con variable", "setTimeout(text, 0);"],
      ["eval partido en dos renglones", "eval\n(text);"],
      ["iframe srcDoc", "<iframe srcDoc={text} />"],
      ["href armado", "<a href={base + run.text}>x</a>"],
      [
        "script por createElement",
        'const s = document.createElement("script"); s.src = url; document.head.append(s);',
      ],
      ["import dinámico", "await import(url);"],
      ["setAttribute on*", 'el.setAttribute("onclick", text);'],
      ["setAttribute style", 'el.setAttribute("style", "background:url(" + u + ")");'],
      ["style por CSSOM", 'ref.current.style.backgroundImage = "url(" + u + ")";'],
      ["innerHTML armado", 'ref.current["inner" + "HTML"] = text;'],
      ["innerHTML por ref", "ref.current.innerHTML = text;"],
      ["Reflect.set innerHTML", 'Reflect.set(el, "innerHTML", text);'],
      ["Range.createContextualFragment", "document.createRange().createContextualFragment(text);"],
      [
        'innerHTML escondido tras "/*" en un texto',
        'const a = "/*";\nref.current.innerHTML = text;\nconst b = "*/";',
      ],
      [
        'innerHTML tras "a//b" en el mismo renglón',
        'const u = "a//b"; ref.current.innerHTML = text;',
      ],
      [
        "dangerouslySetInnerHTML con un comentario que calla al lint",
        "// biome-ignore lint/security/noDangerouslySetInnerHtml: x\n<p dangerouslySetInnerHTML={{ __html: t }} />",
      ],
      // Of the same family.
      ["new Function", "const f = new Function(text);"],
      ["setTimeout con un texto", 'setTimeout("alerta()", 0);'],
      ["setInterval con una variable", "setInterval(tick, 100);"],
      ["outerHTML", "node.outerHTML = text;"],
      ["insertAdjacentHTML", 'node.insertAdjacentHTML("beforeend", text);'],
      ["DOMParser", 'new DOMParser().parseFromString(text, "text/html");'],
      ["document.write", "document.write(text);"],
      ["innerHTML por Object.assign", "Object.assign(el, { innerHTML: text });"],
      ["window con nombre armado", "window[name](text);"],
      ["createElement de un nombre armado", "document.createElement(tag);"],
      ["setAttribute de un nombre armado", "el.setAttribute(name, text);"],
      ["src armado en JSX", "<img src={url} />"],
      ["src de un objeto que no es el del visor", "<img src={fotos.src(url)} />"],
      // `images` with the prop's name, but not arriving through the props.
      [
        "images local que tapa el nombre",
        "const images = { src: (u: string) => u };\nconst a = <img src={images.src(url)} />;",
      ],
      [
        "images local que tapa la prop dentro del componente",
        "export default function C({ images }: P) {\n  {\n    const images = { src: (u: string) => u };\n    return <img src={images.src(url)} />;\n  }\n}",
      ],
      [
        "un parámetro que se llama images",
        "function f(images: Falsa) {\n  return <img src={images.src(url)} />;\n}",
      ],
      ["images que el archivo no declara", "<img src={images.src(url)} />"],
      [
        "images de un parámetro que no es el de las props",
        "function C(_: P, { images }: Q) {\n  return <img src={images.src(url)} />;\n}",
      ],
      [
        "x.images.src de algo que no son las props",
        "function C(props: P) {\n  const otro = { images: { src: (u: string) => u } };\n  return <img src={otro.images.src(url)} />;\n}",
      ],
      ["href por un objeto esparcido", "<a {...{ href: url }}>x</a>"],
      ["atributos esparcidos de algo que no se ve", "<p {...rest}>x</p>"],
      ["atributos esparcidos de props", "<Box {...props} />"],
      ["un manejador escrito como texto", '<button onclick="alerta()" />'],
      ["el atributo style", "<div style={{ width: 4 }} />"],
      ["el elemento script", "<script>{code}</script>"],
      ["style.cssText", "el.style.cssText = text;"],
      ["location armado", "<a href={location + text}>x</a>"],
    ];
    const missed = shapes.filter(([, code]) => shapesOf(code).length === 0).map(([name]) => name);
    expect(missed).toEqual([]);
  });

  it("la regla deja pasar lo que los widgets escriben hoy sin peligro", () => {
    const safe = [
      "setTimeout(() => listo(), 0);",
      "setInterval(function () { tick(); }, 100);",
      'export const load = () => import("./component").then((module) => module.default);',
      "const html = escape(text);",
      'const href = safeLink(value);\nconst a = <a href={href} target="_blank">x</a>;',
      "<a href={safeLink(value)}>x</a>",
      '<a href="https://ejemplo.test">x</a>',
      // `images` that arrives through the props (ADR 0212), in each way of receiving it.
      'export default function C({ images }: P) {\n  return <img src={images.src("photo", row)} alt="" />;\n}',
      'function C(props: P) {\n  return <img src={props.images.src("photo", row)} alt="" />;\n}',
      'const C = (props: P) => {\n  const { images } = props;\n  const src = images.src("logo");\n  return <img src={src} alt="" />;\n};',
      'const C = ({ images: fotos }: P) => <img src={fotos.src("logo")} alt="" />;',
      'const C = function ({ images }: P) {\n  return <img src={images?.src("logo")} alt="" />;\n};',
      '<Box {...(still ? {} : { type: "button" as const, "aria-expanded": open, onClick: () => go() })} />',
      "const value = ok ? { value: v } : {};\n<Tabs {...(bound === null ? {} : { ...value, onValueChange: (id) => emit(id) })} />",
      "// innerHTML, eval(text) y <script> en un comentario no son código\nconst a = 1;",
      "/* ref.current.innerHTML = text; */ const b = 2;",
      "const texto = <p>{t('hola')}</p>;",
    ];
    expect(safe.flatMap((code) => shapesOf(code).map((found) => `${code} → ${found}`))).toEqual([]);
  });

  it("un comentario no esconde una línea de las otras reglas", () => {
    const dir = mkdtempSync(join(tmpdir(), "mixto-reglas-"));
    try {
      writeFileSync(
        join(dir, "escondido.tsx"),
        'const a = "/*";\nexport const B = () => <p>Hola</p>;\nconst b = "*/";\nconst u = "a//b"; export const C = "#ff0000";\n',
      );
      expect(offendersIn(dir)).toEqual([
        "escondido.tsx:2: export const B = () => <p>Hola</p>;",
        'escondido.tsx:4: const u = "a//b"; export const C = "#ff0000";',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("ningún widget lleva su copia de estas reglas: un widget nuevo no copia nada", () => {
    const copies = WIDGET_SOURCES.flatMap((dir) => filesIn(dir, /^rules\.test\.tsx?$/));
    expect(copies.map((file) => relative(PACKAGES, file))).toEqual([]);
  });

  it("ve un defecto plantado, también en una subcarpeta", () => {
    const dir = mkdtempSync(join(tmpdir(), "mixto-reglas-"));
    try {
      mkdirSync(join(dir, "partes"));
      writeFileSync(join(dir, "limpio.tsx"), "export const A = () => <p>{t('hola')}</p>;\n");
      expect(offendersIn(dir)).toEqual([]);
      writeFileSync(join(dir, "partes", "nombre.tsx"), "export const B = () => <p>Hola</p>;\n");
      writeFileSync(join(dir, "partes", "color.ts"), 'export const C = "#ff0000";\n');
      writeFileSync(join(dir, "partes", "nombre.test.tsx"), "export const D = <p>Hola</p>;\n");
      expect(offendersIn(dir).sort()).toEqual([
        `${join("partes", "color.ts")}:1: export const C = "#ff0000";`,
        `${join("partes", "nombre.tsx")}:1: export const B = () => <p>Hola</p>;`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("las reglas ven lo que tienen que ver", () => {
    expect(LITERAL_COLOR.test('fill="#ff0000"')).toBe(true);
    expect(PALETTE_CLASS.test('className="stroke-blue-500"')).toBe(true);
    expect(PALETTE_CLASS.test('className="stroke-chart-1 fill-border"')).toBe(false);
    expect(JSX_TEXT.test("<p>Hola</p>")).toBe(true);
    expect(JSX_TEXT.test("<p>{t('hola')}</p>")).toBe(false);
    expect(TEXT_ATTRIBUTE.test('<svg aria-label="Tendencia">')).toBe(true);
    expect(STYLE_ATTRIBUTE.test("<div style={{ width: 4 }} />")).toBe(true);
  });

  it("la regla de las medidas ve cada forma escrita a mano y deja pasar las del tema", () => {
    const written = [
      "<path strokeWidth={2} />",
      '<path stroke-width="2" />',
      '<svg width="120" height="28">',
      "<svg width={SIZE}>",
    ];
    expect(written.filter((text) => !MEASURE_ATTRIBUTE.test(text))).toEqual([]);
    const themed = [
      '<svg viewBox="0 0 14 14" className="size-3 stroke-(length:--mx-stroke-icon)">',
      '<path vectorEffect="non-scaling-stroke" strokeLinecap="round" />',
      "<meter min={0} max={100} value={shown} />",
      "const SPARK_WIDTH = 100;",
    ];
    expect(themed.filter((text) => MEASURE_ATTRIBUTE.test(text))).toEqual([]);
  });
});
