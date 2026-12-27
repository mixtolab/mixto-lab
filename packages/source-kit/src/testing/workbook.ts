/**
 * Libros de Excel para las pruebas, armados aquí con datos inventados: las mismas partes que
 * escribe una planilla (el índice de tipos, las relaciones, el libro, sus hojas, los textos
 * compartidos y los estilos). Así las pruebas de los conectores y de la app arman un `.xlsx` sin
 * depender de la librería de zip, que es de este paquete.
 */
import type { UploadedContent } from "@mixto/connectors";
import { zipSync } from "fflate";

/** Un número con un formato de la planilla (`yyyy-mm-dd`, `[h]:mm:ss`...). */
export interface FormattedNumber {
  readonly number: number;
  readonly format: string;
}

/** Una fórmula con el resultado que la planilla guardó (o sin resultado). */
export interface Formula {
  readonly formula: string;
  readonly cached: number | string | null;
}

export type WorkbookCell =
  | null
  | string
  | number
  | boolean
  | FormattedNumber
  | Formula
  | { readonly inline: string }
  | { readonly error: string };

export interface WorkbookSheet {
  readonly name: string;
  readonly rows: readonly (readonly WorkbookCell[])[];
  /** Escribe la fila con este número (empieza en 1). Sin decirlo, van seguidas. */
  readonly rowNumbers?: readonly number[];
  readonly hidden?: boolean;
  /** Una hoja de gráficos: no tiene celdas. */
  readonly chart?: boolean;
}

export interface WorkbookOptions {
  /** El libro cuenta los días desde 1904. */
  readonly date1904?: boolean;
  /** Las partes van guardadas tal cual, sin comprimir. */
  readonly stored?: boolean;
  /** Partes de más, o en lugar de las que arma esta ayuda, con su nombre en el zip. */
  readonly extraParts?: Readonly<Record<string, string | Uint8Array>>;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";

/**
 * Un texto escrito dentro de XML: los caracteres especiales y los de control, escapados. El retorno
 * de carro también, como lo escribe la planilla (`_x000D_`): el XML lo cambiaría por un salto.
 */
export function xmlText(text: string): string {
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

/** La letra de una columna: la 0 es `A`, la 26 es `AA`. */
export function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

const isFormatted = (cell: WorkbookCell): cell is FormattedNumber =>
  typeof cell === "object" && cell !== null && "format" in cell;
const isFormula = (cell: WorkbookCell): cell is Formula =>
  typeof cell === "object" && cell !== null && "formula" in cell;

/** Arma un libro con estas hojas. */
export function workbookBytes(
  sheets: readonly WorkbookSheet[],
  options: WorkbookOptions = {},
): Uint8Array {
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const shared = (text: string) => {
    let index = stringIndex.get(text);
    if (index === undefined) {
      index = strings.length;
      strings.push(text);
      stringIndex.set(text, index);
    }
    return index;
  };
  const formats: string[] = [];
  const styleOf = (format: string) => {
    let index = formats.indexOf(format);
    if (index < 0) {
      index = formats.length;
      formats.push(format);
    }
    // El estilo 0 es el normal: los demás van después.
    return index + 1;
  };
  const space = (text: string) => (text.trim() === text ? "" : ' xml:space="preserve"');

  const cellXml = (cell: WorkbookCell, reference: string): string => {
    if (cell === null) return "";
    if (typeof cell === "string") return `<c r="${reference}" t="s"><v>${shared(cell)}</v></c>`;
    if (typeof cell === "number") return `<c r="${reference}"><v>${cell}</v></c>`;
    if (typeof cell === "boolean") return `<c r="${reference}" t="b"><v>${cell ? 1 : 0}</v></c>`;
    if (isFormatted(cell)) {
      return `<c r="${reference}" s="${styleOf(cell.format)}"><v>${cell.number}</v></c>`;
    }
    if (isFormula(cell)) {
      const type = typeof cell.cached === "string" ? ' t="str"' : "";
      const cached = cell.cached === null ? "" : `<v>${xmlText(String(cell.cached))}</v>`;
      return `<c r="${reference}"${type}><f>${xmlText(cell.formula)}</f>${cached}</c>`;
    }
    if ("inline" in cell) {
      return `<c r="${reference}" t="inlineStr"><is><t${space(cell.inline)}>${xmlText(cell.inline)}</t></is></c>`;
    }
    return `<c r="${reference}" t="e"><v>${xmlText(cell.error)}</v></c>`;
  };

  const parts: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  const put = (name: string, xml: string) => {
    parts[name] = encoder.encode(xml);
  };

  sheets.forEach((sheet, index) => {
    if (sheet.chart === true) {
      put(
        `xl/chartsheets/sheet${index + 1}.xml`,
        `${XML_HEAD}<chartsheet xmlns="${MAIN}" xmlns:r="${RELS}"><sheetViews><sheetView workbookViewId="0"/></sheetViews></chartsheet>`,
      );
      return;
    }
    const rows = sheet.rows
      .map((row, rowIndex) => {
        const number = sheet.rowNumbers?.[rowIndex] ?? rowIndex + 1;
        const cells = row
          .map((cell, column) => cellXml(cell, `${columnLetters(column)}${number}`))
          .join("");
        return `<row r="${number}">${cells}</row>`;
      })
      .join("");
    put(
      `xl/worksheets/sheet${index + 1}.xml`,
      `${XML_HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RELS}"><sheetData>${rows}</sheetData></worksheet>`,
    );
  });

  const sheetList = sheets
    .map((sheet, index) => {
      const state = sheet.hidden === true ? ' state="hidden"' : "";
      return `<sheet name="${xmlText(sheet.name)}" sheetId="${index + 1}"${state} r:id="rId${index + 1}"/>`;
    })
    .join("");
  const workbookPr = options.date1904 === true ? '<workbookPr date1904="1"/>' : "<workbookPr/>";
  put(
    "xl/workbook.xml",
    `${XML_HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELS}">${workbookPr}<sheets>${sheetList}</sheets></workbook>`,
  );

  const sheetRels = sheets
    .map((sheet, index) =>
      sheet.chart === true
        ? `<Relationship Id="rId${index + 1}" Type="${RELS}/chartsheet" Target="chartsheets/sheet${index + 1}.xml"/>`
        : `<Relationship Id="rId${index + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join("");
  const base = sheets.length;
  put(
    "xl/_rels/workbook.xml.rels",
    `${XML_HEAD}<Relationships xmlns="${PACKAGE_RELS}">${sheetRels}<Relationship Id="rId${base + 1}" Type="${RELS}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId${base + 2}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`,
  );

  const items = strings.map((text) => `<si><t${space(text)}>${xmlText(text)}</t></si>`).join("");
  put(
    "xl/sharedStrings.xml",
    `${XML_HEAD}<sst xmlns="${MAIN}" count="${strings.length}" uniqueCount="${strings.length}">${items}</sst>`,
  );

  const numFmts = formats
    .map((code, index) => `<numFmt numFmtId="${164 + index}" formatCode="${xmlText(code)}"/>`)
    .join("");
  const xfs = formats
    .map((_, index) => `<xf numFmtId="${164 + index}" fontId="0" applyNumberFormat="1"/>`)
    .join("");
  put(
    "xl/styles.xml",
    `${XML_HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="${formats.length}">${numFmts}</numFmts><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="${formats.length + 1}"><xf numFmtId="0" fontId="0"/>${xfs}</cellXfs></styleSheet>`,
  );

  const overrides = sheets
    .map((sheet, index) =>
      sheet.chart === true
        ? `<Override PartName="/xl/chartsheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml"/>`
        : `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  put(
    "[Content_Types].xml",
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`,
  );
  put(
    "_rels/.rels",
    `${XML_HEAD}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );

  for (const [name, content] of Object.entries(options.extraParts ?? {})) {
    parts[name] = typeof content === "string" ? encoder.encode(content) : content;
  }
  return zipBytes(parts, { stored: options.stored === true });
}

/** Un zip con estas partes. Para armar libros raros o dañados en las pruebas. */
export function zipBytes(
  parts: Readonly<Record<string, string | Uint8Array>>,
  options: { readonly stored?: boolean } = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(parts)) {
    entries[name] = typeof content === "string" ? encoder.encode(content) : content;
  }
  return zipSync(entries, { level: options.stored === true ? 0 : 6 });
}

/** Un libro como contenido subido, entregado en trozos de `chunkBytes`. */
export function uploadedWorkbook(
  name: string,
  bytes: Uint8Array,
  chunkBytes = 64 * 1024,
): UploadedContent {
  return {
    name,
    size: bytes.byteLength,
    async *stream() {
      for (let from = 0; from < bytes.byteLength; from += chunkBytes) {
        yield bytes.slice(from, from + chunkBytes);
      }
    },
  };
}
