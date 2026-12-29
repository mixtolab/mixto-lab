/**
 * Tinta (ADR 0149) fue el tema de fábrica hasta la versión 2 del tema guardado. Desde la 3 lo es
 * la base nueva (ADR 0198), y Tinta queda como foto fija en `factoryThemeV2`: con ella se completa
 * un tema de la versión 2 para que conserve su aspecto (ADR 0213). La lista de sus valores es la
 * sección «Tinta (elegida)» de `docs/brand/mockup/values.md`; aquí se lee y se compara token por
 * token con la foto, así que si cambia uno de los dos lados esta prueba da rojo.
 *
 * Las medidas (letra, pesos, esquinas) ya no son las de Tinta: son las de la base (ADR 0214), y no
 * forman parte de un tema guardado, así que no hay foto de ellas.
 *
 * El lector es estricto: una fila que no entiende es un error, no una fila que se salta. De cada
 * fila toma la columna «Propuesta», que dice el valor en una de tres formas: en negrita, `igual`
 * (el de la columna «Hoy») o un valor suelto seguido de «(sigue a otro)».
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { factoryThemeV2, THEME_MODES, type ThemeMode } from "./theme";

const DOCUMENT = readFileSync(
  fileURLToPath(new URL("../../../docs/brand/mockup/values.md", import.meta.url)),
  "utf8",
);

const SETTINGS = ["radius", "spacingUnit", "density", "chartFontSize"] as const;

/** Los colores de un modo de Tinta, con los que en la versión 2 seguían a otro ya resueltos. */
const tintaColors = (mode: ThemeMode): Record<string, string> => {
  const base = factoryThemeV2[mode];
  return {
    ...base,
    chartAxis: base.border,
    chartAxisLabel: base.mutedForeground,
    chartGrid: base.muted,
    chartTooltip: base.surface,
    chartTooltipForeground: base.surfaceForeground,
    chartTooltipBorder: base.border,
  };
};
const tinta = { ...factoryThemeV2, light: tintaColors("light"), dark: tintaColors("dark") };

/** El texto que va desde el título `heading` hasta el siguiente de su nivel o de uno más alto. */
function section(text: string, heading: string): string {
  const level = heading.indexOf(" ");
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error(`no section ${heading}`);
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => {
    const marks = /^(#+) /.exec(line)?.[1]?.length;
    return marks !== undefined && marks <= level;
  });
  return after.slice(0, end < 0 ? after.length : end).join("\n");
}

/** Las filas de una tabla por su título de primera columna: cada celda, sin los bordes. */
function table(text: string, firstColumn: string): string[][] {
  const lines = text.split("\n");
  // By its first cell, whatever padding the formatter left in the columns.
  const start = lines.findIndex((line) => line.split("|")[1]?.trim() === firstColumn);
  if (start < 0) throw new Error(`no table ${firstColumn}`);
  const rows: string[][] = [];
  // Después del título viene la línea de guiones.
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
  }
  if (rows.length === 0) throw new Error(`empty table ${firstColumn}`);
  return rows;
}

const VALUE = "(#[0-9a-f]{6}(?:[0-9a-f]{2})?|[0-9]+|[a-z]+)";

function plain(cell: string): string {
  const found = new RegExp(`^\`?${VALUE}\`?$`).exec(cell)?.[1];
  if (found === undefined) throw new Error(`unreadable value: ${cell}`);
  return found;
}

/** El valor que propone una fila `| token | hoy | propuesta |`. */
function proposed(row: string[]): [string, string] {
  const [name = "", today = "", proposal = "", ...rest] = row;
  const token = /^`([A-Za-z0-9]+)`$/.exec(name)?.[1];
  if (token === undefined || rest.length > 0) throw new Error(`unreadable row: ${row.join("|")}`);
  if (proposal === "igual") return [token, plain(today)];
  const bold = /^\*\*(.+)\*\*$/.exec(proposal)?.[1];
  if (bold !== undefined) return [token, plain(bold)];
  const followed = /^(.+) \(sigue a otro\)$/.exec(proposal)?.[1];
  if (followed !== undefined) return [token, plain(followed)];
  throw new Error(`unreadable proposal: ${row.join("|")}`);
}

function values(text: string, firstColumn: string): Record<string, string> {
  const entries = table(text, firstColumn).map(proposed);
  const result = Object.fromEntries(entries);
  if (Object.keys(result).length !== entries.length) {
    throw new Error(`repeated token in ${firstColumn}`);
  }
  return result;
}

/** El tema que escribe la sección: sus ajustes y sus colores en claro y en oscuro. */
function listed(document: string) {
  const tokens = section(section(document, "## Tinta (elegida)"), "### Tokens del tema v2");
  return {
    settings: values(tokens, "Token"),
    light: values(tokens, "Color en claro"),
    dark: values(tokens, "Color en oscuro"),
  };
}

/** En qué se distingue el tema del código de lo que dice el documento; vacío si son iguales. */
function differences(document: string): string[] {
  const expected = listed(document);
  const found: string[] = [];
  const compare = (where: string, list: Record<string, string>, code: Record<string, string>) => {
    for (const name of new Set([...Object.keys(list), ...Object.keys(code)])) {
      if (list[name] !== code[name]) {
        found.push(`${where}${name}: documento ${list[name]}, código ${code[name]}`);
      }
    }
  };
  compare(
    "",
    expected.settings,
    Object.fromEntries(SETTINGS.map((name) => [name, String(tinta[name])])),
  );
  for (const mode of THEME_MODES) compare(`${mode}.`, expected[mode], tinta[mode]);
  return found;
}

/**
 * El documento con la primera fila de `token` cambiada, en memoria. La primera es la de claro (o la
 * de los ajustes) de Tinta, que va antes que las demás. No depende de la columna «Hoy», que cambia
 * cuando la maqueta se vuelve a generar.
 */
function withRow(token: string, change: (row: string) => string): string {
  const row = new RegExp(`^\\| \`${token}\` *\\|.*\n`, "m").exec(DOCUMENT)?.[0];
  if (row === undefined) throw new Error(`the document has no row for ${token}`);
  return DOCUMENT.replace(row, change(row));
}

/** La fila con otra propuesta. */
const proposing = (proposal: string) => (row: string) =>
  row.replace(/[^|]*\|\n$/, ` ${proposal} |\n`);

describe("la foto del tema de fábrica de la versión 2 es Tinta", () => {
  it("la lista trae todos los colores en cada modo y los cuatro ajustes", () => {
    const expected = listed(DOCUMENT);
    expect(Object.keys(expected.settings).sort()).toEqual([...SETTINGS].sort());
    for (const mode of THEME_MODES) {
      expect(Object.keys(expected[mode]).sort()).toEqual(Object.keys(tinta[mode]).sort());
    }
  });

  it("cada token de la foto es el de la lista, en claro y en oscuro", () => {
    expect(differences(DOCUMENT)).toEqual([]);
  });

  it("un valor distinto en el documento se nota, y dice cuál", () => {
    expect(differences(withRow("primary", proposing("**`#1d1b19`**")))).toEqual([
      "light.primary: documento #1d1b19, código #1d1b18",
    ]);
    expect(differences(withRow("radius", proposing("**3**")))).toEqual([
      "radius: documento 3, código 2",
    ]);
  });

  it("una fila que falta se nota, y una que no se entiende es un error", () => {
    expect(differences(withRow("ring", () => ""))).toEqual([
      "light.ring: documento undefined, código #1d1b18",
    ]);
    expect(() => differences(withRow("ring", proposing("la tinta")))).toThrow(/unreadable/);
  });

  it("la lista dice que el esquema tiene todos los tokens que Tinta pide", () => {
    const missing = section(
      section(DOCUMENT, "## Tinta (elegida)"),
      "### Tokens que el esquema no tiene",
    );
    expect(missing.trim()).toBe("- Ninguno.");
  });
});
