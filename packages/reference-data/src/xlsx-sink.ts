/**
 * Libros de Excel: un `.xlsx` por tabla, con una hoja que lleva el nombre de la tabla. Se escribe
 * por trozos, así la memoria no crece con las filas. Las fechas son celdas de fecha de la
 * planilla; los instantes van como texto, porque la planilla no guarda la zona. Una hoja admite
 * 1.048.576 filas: una tabla que no cabe detiene la corrida con su nombre.
 */
import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Zip, ZipDeflate } from "fflate";
import type { Config } from "./config";
import { type FolderOptions, writeFolder } from "./folder";
import { generate, type Manifest } from "./generate";
import { type ColumnType, type Row, TABLES, type TableName, type Value } from "./schema";
import { dayNumber, parseDate } from "./time";

/** Las filas de datos que caben en una hoja, sin contar la de los nombres. */
export const MAX_SHEET_ROWS = 1_048_575;

/** El día 0 de la planilla. Desde marzo de 1900 la cuenta es exacta. */
const SHEET_EPOCH = dayNumber(1899, 12, 30);
const FIRST_EXACT_DAY = dayNumber(1900, 3, 1);
/** El índice del formato de fecha en `styles.xml`. */
const DATE_STYLE = 1;
/**
 * La hoja de estilos entera que pide una planilla: una letra, los dos rellenos reservados, un
 * borde y dos formatos de celda, el normal y el de fecha.
 */
const STYLES = [
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>',
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>',
  '<fills count="2"><fill><patternFill patternType="none"/></fill>',
  '<fill><patternFill patternType="gray125"/></fill></fills>',
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>',
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
].join("");
/** La fecha de cada parte del zip, fija: con la misma configuración salen los mismos bytes. */
const PART_DATE = new Date(2000, 0, 1);

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/** Los caracteres que el XML no admite, y el retorno de carro, como los escribe la planilla. */
function xmlText(text: string): string {
  return text
    .replace(/_x([0-9A-Fa-f]{4})_/g, "_x005F_x$1_")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(
      // biome-ignore lint/suspicious/noControlCharactersInRegex: justo lo que se escapa
      /[\u0000-\u0008\u000B-\u001F]/g,
      (char) => `_x${char.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}_`,
    );
}

function columnName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : `${columnName(Math.floor(index / 26) - 1)}${letter}`;
}

const textCell = (at: string, text: string): string =>
  `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;

function cell(at: string, type: ColumnType, value: Value): string {
  if (value === null) return "";
  if (type === "boolean") return `<c r="${at}" t="b"><v>${value ? 1 : 0}</v></c>`;
  if (type === "integer" || type === "decimal" || type === "numeric") {
    return `<c r="${at}"><v>${value}</v></c>`;
  }
  if (type === "date") {
    const day = parseDate(String(value));
    if (day >= FIRST_EXACT_DAY) {
      return `<c r="${at}" s="${DATE_STYLE}"><v>${day - SHEET_EPOCH}</v></c>`;
    }
  }
  return textCell(at, String(value));
}

function staticParts(sheet: string): [string, string][] {
  return [
    [
      "[Content_Types].xml",
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPES}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPES}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPES}.styles+xml"/></Types>`,
    ],
    [
      "_rels/.rels",
      `<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets><sheet name="${xmlText(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${RELS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ["xl/styles.xml", `<styleSheet xmlns="${MAIN}">${STYLES}</styleSheet>`],
  ];
}

/** Un libro a medio escribir. */
class Workbook {
  private readonly file: number;
  private readonly zip: Zip;
  private readonly sheet: ZipDeflate;
  private readonly encoder = new TextEncoder();
  private rows = 0;
  private open = true;

  constructor(
    path: string,
    private readonly table: TableName,
  ) {
    this.file = openSync(path, "wx");
    this.zip = new Zip((error, chunk) => {
      if (error) throw error;
      let written = 0;
      while (written < chunk.length) written += writeSync(this.file, chunk, written);
    });
    for (const [name, xml] of staticParts(table)) {
      this.part(name).push(this.encoder.encode(HEAD + xml), true);
    }
    this.sheet = this.part("xl/worksheets/sheet1.xml");
    this.push(`${HEAD}<worksheet xmlns="${MAIN}"><sheetData>`);
    this.line(TABLES[table].columns.map((c, i) => textCell(`${columnName(i)}1`, c.name)));
  }

  private part(name: string): ZipDeflate {
    const part = new ZipDeflate(name, { level: 6 });
    part.mtime = PART_DATE;
    this.zip.add(part);
    return part;
  }

  private push(xml: string): void {
    this.sheet.push(this.encoder.encode(xml));
  }

  private line(cells: readonly string[]): void {
    this.rows += 1;
    this.push(`<row r="${this.rows}">${cells.join("")}</row>`);
  }

  add(rows: readonly Row[]): void {
    if (this.rows - 1 + rows.length > MAX_SHEET_ROWS) {
      throw new Error(
        `La tabla "${this.table}" no cabe en una hoja (${MAX_SHEET_ROWS} filas): usa un tamaño menor o no la pidas`,
      );
    }
    const { columns } = TABLES[this.table];
    for (const row of rows) {
      const at = this.rows + 1;
      this.line(columns.map((c, i) => cell(`${columnName(i)}${at}`, c.type, row[i] ?? null)));
    }
  }

  finish(): void {
    this.sheet.push(this.encoder.encode("</sheetData></worksheet>"), true);
    this.zip.end();
    this.close();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    closeSync(this.file);
  }
}

export function writeXlsx(
  config: Config,
  directory: string,
  options: FolderOptions = {},
): Promise<Manifest> {
  return writeFolder(directory, options, async (work, tables) => {
    const books = new Map<TableName, Workbook>();
    try {
      for (const name of tables) books.set(name, new Workbook(join(work, `${name}.xlsx`), name));
      const manifest = await generate(config, {
        async write(table, rows) {
          books.get(table)?.add(rows);
        },
      });
      for (const book of books.values()) book.finish();
      return manifest;
    } finally {
      for (const book of books.values()) book.close();
    }
  });
}
