/**
 * The files of the factory fonts (ADR 0144 and 0222): that they are there, that they are those of
 * the official distribution, that they carry their license next to them, that they bring what the
 * theme asks of them and that they are named as the theme names them. That the browser draws them
 * is checked by the walkthrough `e2e/letra.spec.ts`.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { factoryTheme, factoryThemeV2, fontWeightScale, NUMERIC_VARIANT } from "@mixto/core";
import { describe, expect, it } from "vitest";

const SRC = resolve(import.meta.dirname);
const LAYOUT = join(SRC, "app", "layout.tsx");

/**
 * What is looked for of Geist's authorship: the notice of its `OFL.txt` and the one the file
 * carries inside are not the same, and both name its holder, which is not written here (it is a
 * platform).
 */
const GEIST_COPYRIGHT = "Copyright (c) 2023";
const GEIST_EMBEDDED = "Copyright 2024 The Geist Project Authors";
const OUTFIT_COPYRIGHT =
  "Copyright 2021 The Outfit Project Authors (https://github.com/Outfitio/Outfit-Fonts)";

/**
 * Each font with the official file that corresponds to it: the two of Geist are those of the
 * `geist` 1.10.0 package (ADR 0222) and that of Outfit, `fonts/variable/Outfit[wght].woff2` of
 * Outfitio/Outfit-Fonts, commit 9027738 (ADR 0144).
 */
const OFFICIAL = {
  Geist: {
    sha256: "67bf41ef6cef0fc7d3e1e5abe1e04e1e1d4ba0792ae2da13658b72c1b6b7c2ef",
    copyright: GEIST_COPYRIGHT,
    embedded: GEIST_EMBEDDED,
  },
  GeistMono: {
    sha256: "a3046bc79f8898944237f1a313717eb814d269de934e00f8ab9501d473f84c6e",
    copyright: GEIST_COPYRIGHT,
    embedded: GEIST_EMBEDDED,
  },
  Outfit: {
    sha256: "d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b",
    copyright: OUTFIT_COPYRIGHT,
    embedded: OUTFIT_COPYRIGHT,
  },
} as const;

type Family = keyof typeof OFFICIAL;
const FAMILIES = Object.keys(OFFICIAL) as Family[];

/** The files the app root gives to `next/font/local`, by the name of their constant. */
function declaredFonts(): Map<string, string> {
  const source = readFileSync(LAYOUT, "utf8");
  return new Map(
    [...source.matchAll(/const (\w+) = localFont\(\{\s*src: "([^"]+)"/g)].map(([, family, src]) => [
      family ?? "",
      resolve(dirname(LAYOUT), src ?? ""),
    ]),
  );
}

function fileOf(family: Family): string {
  const file = declaredFonts().get(family);
  if (!file) throw new Error(`layout.tsx does not declare the local font ${family}`);
  return file;
}

/** The table tags that WOFF2 abbreviates with a number, in the order of its specification. */
const KNOWN_TAGS = (
  "cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp " +
  "hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL " +
  "SVG_ sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar"
)
  .split(" ")
  .map((tag) => tag.replace("_", " "));

/** The tables of a WOFF2, already decompressed. */
function woff2Tables(bytes: Buffer): Map<string, Buffer> {
  const count = bytes.readUInt16BE(12);
  const compressed = bytes.readUInt32BE(20);
  let offset = 48;
  const byte = () => bytes.readUInt8(offset++);
  const base128 = () => {
    let value = 0;
    for (;;) {
      const next = byte();
      value = value * 128 + (next & 127);
      if (next < 128) return value;
    }
  };
  const entries: { tag: string; length: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const flags = byte();
    const index = flags & 63;
    let tag = KNOWN_TAGS[index] ?? `#${index}`;
    if (index === 63) {
      tag = bytes.toString("latin1", offset, offset + 4);
      offset += 4;
    }
    const original = base128();
    const version = flags >> 6;
    // `glyf` and `loca` go transformed except with version 3; the others, the other way round.
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    entries.push({ tag, length: transformed ? base128() : original });
  }
  const data = brotliDecompressSync(bytes.subarray(offset, offset + compressed));
  let at = 0;
  return new Map(
    entries.map(({ tag, length }) => {
      const start = at;
      at += length;
      return [tag, data.subarray(start, at)];
    }),
  );
}

function table(tables: Map<string, Buffer>, tag: string): Buffer {
  const found = tables.get(tag);
  if (!found) throw new Error(`the font has no ${tag} table`);
  return found;
}

/** The range of the weight axis of a variable font. */
function weightAxis(tables: Map<string, Buffer>): { min: number; max: number } {
  const fvar = table(tables, "fvar");
  const [start, count, size] = [fvar.readUInt16BE(4), fvar.readUInt16BE(8), fvar.readUInt16BE(10)];
  for (let i = 0; i < count; i += 1) {
    const at = start + i * size;
    if (fvar.toString("latin1", at, at + 4) !== "wght") continue;
    return { min: fvar.readInt32BE(at + 4) / 65536, max: fvar.readInt32BE(at + 12) / 65536 };
  }
  throw new Error("the font has no weight axis");
}

/** The OpenType substitution features, like `tnum` (figures of the same width). */
function substitutionFeatures(tables: Map<string, Buffer>): string[] {
  const gsub = table(tables, "GSUB");
  const list = gsub.readUInt16BE(6);
  return Array.from({ length: gsub.readUInt16BE(list) }, (_, i) =>
    gsub.toString("latin1", list + 2 + i * 6, list + 6 + i * 6),
  );
}

/**
 * A text of the `name` table (Windows platform, UTF-16): 0 is the authorship and 13 the license.
 */
function fontName(tables: Map<string, Buffer>, id: number): string {
  const name = table(tables, "name");
  const strings = name.readUInt16BE(4);
  for (let i = 0; i < name.readUInt16BE(2); i += 1) {
    const at = 6 + i * 12;
    if (name.readUInt16BE(at) !== 3 || name.readUInt16BE(at + 6) !== id) continue;
    const start = strings + name.readUInt16BE(at + 10);
    const text = Buffer.from(name.subarray(start, start + name.readUInt16BE(at + 8)));
    return text.swap16().toString("utf16le");
  }
  throw new Error(`the font has no name ${id}`);
}

const firstFamily = (stack: string) => stack.split(",")[0];

describe("los archivos de las letras de fábrica", () => {
  it("la raíz declara exactamente las tres, con el nombre con que el tema las nombra", () => {
    expect([...declaredFonts().keys()].sort()).toEqual([...FAMILIES].sort());
    expect(firstFamily(factoryTheme.fontSans)).toBe("Geist" satisfies Family);
    expect(firstFamily(factoryTheme.fontMono)).toBe("GeistMono" satisfies Family);
    // Outfit is that of Tinta: converted themes keep it (ADR 0213).
    expect(firstFamily(factoryThemeV2.fontSans)).toBe("Outfit" satisfies Family);
  });

  it.each(FAMILIES)("%s está, es un WOFF2 y es el de la distribución oficial", (family) => {
    const file = fileOf(family);
    expect(existsSync(file), file).toBe(true);
    const bytes = readFileSync(file);
    expect(bytes.toString("latin1", 0, 4)).toBe("wOF2");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(OFFICIAL[family].sha256);
  });

  it.each(FAMILIES)(
    "%s trae su licencia al lado; y adentro, que es lo que viaja en la imagen, el aviso y su referencia",
    (family) => {
      const file = fileOf(family);
      const license = readFileSync(join(dirname(file), "OFL.txt"), "utf8");
      expect(license).toContain(OFFICIAL[family].copyright);
      expect(license).toContain("SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007");
      // The Geist distribution writes «AND» where that of Outfit writes «&».
      expect(license).toMatch(/PERMISSION (&|AND) CONDITIONS/);
      const tables = woff2Tables(readFileSync(file));
      expect(fontName(tables, 0)).toContain(OFFICIAL[family].embedded);
      expect(fontName(tables, 13)).toContain("SIL Open Font License, Version 1.1");
    },
  );

  it("ningún archivo de letra de la app va sin licencia en su carpeta", () => {
    const fonts = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) =>
      /\.(woff2?|ttf|otf)$/i.test(path),
    );
    expect(fonts.length).toBeGreaterThan(0);
    const unlicensed = fonts.filter((path) => !existsSync(join(SRC, dirname(path), "OFL.txt")));
    expect(unlicensed).toEqual([]);
  });

  it.each(FAMILIES)(
    "%s tiene todos los pesos del tema y las cifras del mismo ancho que usan las tablas",
    (family) => {
      const tables = woff2Tables(readFileSync(fileOf(family)));
      const axis = weightAxis(tables);
      for (const [name, weight] of Object.entries(fontWeightScale)) {
        expect(weight, name).toBeGreaterThanOrEqual(axis.min);
        expect(weight, name).toBeLessThanOrEqual(axis.max);
      }
      expect(NUMERIC_VARIANT).toBe("tabular-nums");
      // The code one is fixed width: all its figures already measure the same, without a separate
      // feature.
      if (family !== "GeistMono") expect(substitutionFeatures(tables)).toContain("tnum");
    },
  );
});
