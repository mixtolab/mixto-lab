/**
 * Interface rules checked by reading the code:
 * - the two languages have exactly the same keys and no empty text;
 * - no component writes a color of its own (all come from the saved theme);
 * - none builds a button by hand: they come from `@mixto/ui` (ADR 0240);
 * - no call to `Logo` passes it a color (ADR 0143);
 * - no component writes visible text outside the language keys.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import es from "../messages/es.json";

const SRC = fileURLToPath(new URL(".", import.meta.url));

function leaves(value: unknown, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      for (const [path, leaf] of leaves(v, prefix ? `${prefix}.${k}` : k)) out.set(path, leaf);
    }
  } else {
    out.set(prefix, value);
  }
  return out;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Removes comments so as not to confuse documentation with code. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const files = sourceFiles(SRC).map((file) => ({
  file: relative(SRC, file),
  text: withoutComments(readFileSync(file, "utf8")),
}));

describe("textos en dos idiomas", () => {
  it("español e inglés tienen las mismas claves y ninguna vacía", () => {
    const esKeys = leaves(es);
    const enKeys = leaves(en);
    expect([...enKeys.keys()].sort()).toEqual([...esKeys.keys()].sort());
    for (const [key, value] of [...esKeys, ...enKeys]) {
      expect(typeof value, key).toBe("string");
      expect(String(value).trim(), key).not.toBe("");
    }
  });
});

describe("colores solo desde el tema", () => {
  const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/;
  // Color classes that do not come from the theme: the Tailwind palette and the named colors.
  const PALETTE_CLASS =
    /\b(bg|text|border|ring|fill|stroke|outline|from|to|via|shadow|decoration|divide|accent|caret|placeholder)-(black|white|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b|\b(bg|text|border)-\[#/;

  /**
   * The mark of another company is drawn with its own colors, in light and in dark: they are not ours
   * to theme. Only these, and only there (ADR 0383).
   */
  const MARKS_OF_OTHERS: Readonly<Record<string, RegExp>> = {
    "components/sign-in/provider-mark.tsx": /fill="#(EA4335|4285F4|FBBC05|34A853)"/g,
  };

  it("ningún archivo escribe un color", () => {
    const offenders = files.flatMap(({ file, text }) => {
      const mark = MARKS_OF_OTHERS[file];
      return (mark ? text.replace(mark, "") : text)
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => LITERAL_COLOR.test(line) || PALETTE_CLASS.test(line))
        .map(({ line, i }) => `${file}:${i + 1}: ${line.trim()}`);
    });
    expect(offenders).toEqual([]);
  });

  it("la regla detecta un color escrito a mano", () => {
    expect(LITERAL_COLOR.test('style={{ color: "#ff0000" }}')).toBe(true);
    expect(LITERAL_COLOR.test("background: rgb(0 0 0)")).toBe(true);
    expect(PALETTE_CLASS.test('className="bg-blue-500 p-2"')).toBe(true);
    expect(PALETTE_CLASS.test('className="text-white"')).toBe(true);
    expect(PALETTE_CLASS.test('className="bg-primary text-primary-foreground"')).toBe(false);
  });
});

describe("botones solo desde las piezas comunes", () => {
  // The height of a control next to the padding of a button, in the same class string.
  const BOTON_A_MANO =
    /(["'`])(?=[^"'`]*\bh-control\b)(?=[^"'`]*\bbg-(primary|danger)(?![\w/-]))[^"'`]*\1/;

  it("ningún archivo copia las clases de un botón", () => {
    const offenders = files.filter(({ text }) => BOTON_A_MANO.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("la regla detecta un botón copiado y deja pasar un campo", () => {
    expect(BOTON_A_MANO.test('className="inline-flex h-control bg-danger px-4"')).toBe(true);
    expect(BOTON_A_MANO.test('className="h-control border bg-background"')).toBe(false);
    expect(BOTON_A_MANO.test("className={buttonDanger}")).toBe(false);
  });
});

describe("textos visibles solo desde las claves de idioma", () => {
  // Loose text between JSX tags: `>Hola<` or `> Guardar cambios <`. A type arrow (`=> Promise<S>`)
  // is not text.
  const JSX_TEXT = /(?<!=)>\s*[\p{L}][^<>{}]*</u;
  // Visible attributes with fixed text.
  const TEXT_ATTRIBUTE = /\b(aria-label|title|placeholder|alt)="[^"]*\p{L}[^"]*"/u;

  it("ningún componente escribe texto visible", () => {
    const offenders = files
      .filter(({ file }) => file.endsWith(".tsx"))
      .flatMap(({ file, text }) =>
        text
          .split("\n")
          .map((line, i) => ({ line, i }))
          .filter(({ line }) => JSX_TEXT.test(line) || TEXT_ATTRIBUTE.test(line))
          .map(({ line, i }) => `${file}:${i + 1}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });

  it("la regla detecta texto suelto y deja pasar los tipos", () => {
    expect(JSX_TEXT.test("<p>Hola</p>")).toBe(true);
    expect(JSX_TEXT.test("<span> Guardar cambios </span>")).toBe(true);
    expect(JSX_TEXT.test("action: (s: S, f: FormData) => Promise<S>;")).toBe(false);
    expect(TEXT_ATTRIBUTE.test('<img alt="Logo" />')).toBe(true);
  });

  it("la regla detecta un texto escrito a mano", () => {
    expect(JSX_TEXT.test("<p>Hola mundo</p>")).toBe(true);
    expect(TEXT_ATTRIBUTE.test('<button aria-label="Cerrar">')).toBe(true);
    expect(JSX_TEXT.test("<p>{t('hola')}</p>")).toBe(false);
    expect(TEXT_ATTRIBUTE.test("<button aria-label={t('close')}>")).toBe(false);
  });
});

/**
 * The classes a call to `Logo` may pass: size and place. It is a list of what is admitted, not of
 * what is forbidden: a class that is not here (a color, a fill, an opacity, a value in brackets)
 * gives red without anyone having had to foresee it.
 */
const CLASE_DE_TAMANO_O_LUGAR =
  /^((sm|md|lg|xl|2xl):)?(hidden|block|(h|w|size|m[xytrbl]?)-(\d+(\.5)?|auto)|self-(start|center|end))$/;

/** The only way to import the logo and to write a call: the rest cannot be checked. */
const IMPORTA_LOGO = 'import { Logo } from "@/components/logo";';
const LLAMADA_A_LOGO = /^<Logo(\s+variant="(full|symbol)")?(\s+className="([^"{}]*)")?\s*\/>/;

/**
 * What a file does with the logo and is not admitted. Outside its import, the name `Logo` may only
 * appear in a call written whole: without spreading attributes, without `style`, without computed
 * classes and without passing the component to another name.
 */
function faltasDelLogo(text: string): string[] {
  const faltas: string[] = [];
  const resto = text.replaceAll(IMPORTA_LOGO, "");
  if (/["'][^"'\n]*\/logo["']/.test(resto)) faltas.push("importa el logo de otra forma");
  for (const uso of resto.matchAll(/\bLogo\b/g)) {
    const desde = resto.slice(uso.index - 1);
    const llamada = LLAMADA_A_LOGO.exec(desde);
    if (!llamada) {
      faltas.push(`uso que no se puede revisar: ${desde.slice(0, 60).split("\n")[0]}`);
      continue;
    }
    for (const clase of (llamada[4] ?? "").split(/\s+/).filter(Boolean)) {
      if (!CLASE_DE_TAMANO_O_LUGAR.test(clase)) faltas.push(`clase no admitida: ${clase}`);
    }
  }
  return faltas;
}

describe("el logo va sin color en cada llamada", () => {
  const usos = files.filter(
    ({ file, text }) => file !== join("components", "logo.tsx") && /\bLogo\b/.test(text),
  );

  it("encuentra las pantallas que lo usan", () => {
    expect(usos.map(({ file }) => file).sort()).toEqual(
      expect.arrayContaining([
        join("app", "(public)", "layout.tsx"),
        join("components", "shell", "app-shell.tsx"),
      ]),
    );
  });

  it("ninguna llamada le pasa un color ni nada que no sea tamaño y lugar", () => {
    const offenders = usos.flatMap(({ file, text }) =>
      faltasDelLogo(text).map((falta) => `${file}: ${falta}`),
    );
    expect(offenders).toEqual([]);
  });

  it("la regla reconoce lo que tiene que reconocer", () => {
    expect(faltasDelLogo(`${IMPORTA_LOGO}\n<Logo />`)).toEqual([]);
    expect(faltasDelLogo('<Logo variant="symbol" className="ml-2 h-8 lg:hidden" />')).toEqual([]);
    for (const mala of [
      '<Logo className="h-8 text-primary" />',
      '<Logo className="h-8 text-foreground" />',
      '<Logo className="h-8 fill-primary" />',
      '<Logo className="h-8 dark:text-primary" />',
      '<Logo className="h-8 opacity-50" />',
      '<Logo className="h-8 [color:red]" />',
      "<Logo className={color} />",
      '<Logo style={{ color: "red" }} />',
      "<Logo {...props} />",
      '<Logo className="h-8" color="red" />',
      "createElement(Logo, props)",
      "const Marca = Logo;",
      'import { Logo as Marca } from "@/components/logo";',
      'import * as marca from "../logo";',
      'export * from "./logo";',
    ]) {
      expect(faltasDelLogo(mala), mala).not.toEqual([]);
    }
  });
});
