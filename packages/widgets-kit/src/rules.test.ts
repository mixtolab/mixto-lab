/**
 * Lo que ningún widget ni la pieza que comparten escriben en su código (ADR 0173 y 0184): un color,
 * un texto visible o un atributo `style` (la política de contenido lo bloquea, ADR 0058). Tampoco
 * el grosor o el tamaño de un dibujo como atributo (ADR 0186). Que las clases no traigan una medida
 * propia lo mira `apps/web/src/lib/theme-tailwind.test.ts` sobre el CSS que compila Tailwind, que es
 * de la app: una lista de nombres de clase se quedaba corta.
 *
 * Las reglas viven solo aquí y se aplican a todo `packages/widget-*\/src` y a esta pieza, con sus
 * subcarpetas: un widget nuevo queda cubierto sin copiar nada. Antes cada widget
 * llevaba una copia de este archivo y la pieza comparaba las copias, que es avisar, no evitar.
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
 * El grosor o el tamaño de un dibujo escrito como atributo: no pasa por ninguna clase, así que el
 * CSS compilado no lo ve. Un dibujo va en `viewBox` y toma su tamaño y su trazo de clases del tema.
 */
const MEASURE_ATTRIBUTE = /\b(strokeWidth|stroke-width|width|height)=/;

/** Las reglas, y a qué archivos se aplica cada una. */
const RULES: readonly (readonly [RegExp, RegExp])[] = [
  [LITERAL_COLOR, /\.tsx?$/],
  [PALETTE_CLASS, /\.tsx?$/],
  [JSX_TEXT, /\.tsx$/],
  [TEXT_ATTRIBUTE, /\.tsx$/],
  [STYLE_ATTRIBUTE, /\.tsx?$/],
];

/** La regla de las medidas que no son clases (ADR 0186), en los componentes. */
const MEASURE_RULES: readonly (readonly [RegExp, RegExp])[] = [[MEASURE_ATTRIBUTE, /\.tsx$/]];

/** Los archivos de `dir` y de sus subcarpetas cuyo nombre calza con `keep`. */
function filesIn(dir: string, keep: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) filesIn(full, keep, out);
    else if (keep.test(entry.name)) out.push(full);
  }
  return out;
}

/** Los archivos de código de `dir` y sus subcarpetas, sin los de prueba. */
const sourceFiles = (dir: string) =>
  filesIn(dir, /\.tsx?$/).filter((file) => !/\.test\.tsx?$/.test(file));

/**
 * Los archivos de código de `dir`, leídos por el compilador, con su nombre relativo a `base`. Lo
 * mismo se lee una sola vez: el árbol sirve para quitar los comentarios y para la regla.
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
 * Cada línea de `dir` que rompe una regla, como `archivo:línea: texto`. Los comentarios se quitan
 * con el árbol: un `"/*"` o un `"a//b"` dentro de un texto ya no esconden lo que sigue.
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

/** Cada forma de HTML crudo, código o dirección armada en `dir`, como `archivo:línea: forma`. */
function shapesIn(dir: string, base = dir, options: ShapeOptions = {}): string[] {
  return [...parsedIn(dir, base)].flatMap(([name, parsed]) =>
    findShapes(parsed, options).map(({ line, shape }) => `${name}:${line}: ${shape}`),
  );
}

/** Las formas que halla la regla en un solo archivo escrito aquí. */
function shapesOf(code: string, options: ShapeOptions = {}): string[] {
  const parsed = parseAll({ "probe.tsx": code }).get("probe.tsx");
  if (parsed === undefined) throw new Error("no se leyó el archivo de prueba");
  return findShapes(parsed, options).map(({ line, shape }) => `${line}: ${shape}`);
}

/** Las carpetas `src` de cada widget del repo (también los de prueba) y la de esta pieza. */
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
   * Las 18 formas del sondeo de la revisión (`sondeo-regla.mjs`), y otras de la misma
   * familia. Con la regla de antes, sobre el texto, pasaban 14 de las 18.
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
      // De la misma familia.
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
      // `images` con el nombre de la prop, pero que no llega por las props.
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
      // `images` que llega por las props (ADR 0212), en cada forma de recibirla.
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
