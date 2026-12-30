/**
 * Excel workbooks for the tests, built here with made-up data: the same parts a spreadsheet writes
 * (the type index, the relationships, the workbook, its sheets, the shared texts and the styles).
 * That way the connector and app tests build a `.xlsx` without depending on the zip library, which
 * belongs to this package.
 */
import type { UploadedContent } from "@mixto/connectors";
import { zipSync } from "fflate";

/** A number with a spreadsheet format (`yyyy-mm-dd`, `[h]:mm:ss`...). */
export interface FormattedNumber {
  readonly number: number;
  readonly format: string;
}

/** A formula with the result the spreadsheet saved (or without result). */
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
  /** Writes the row with this number (starts at 1). Without saying it, they go consecutively. */
  readonly rowNumbers?: readonly number[];
  readonly hidden?: boolean;
  /** A chart sheet: it has no cells. */
  readonly chart?: boolean;
}

export interface WorkbookOptions {
  /** The workbook counts days from 1904. */
  readonly date1904?: boolean;
  /** The parts are saved as they are, uncompressed. */
  readonly stored?: boolean;
  /** Extra parts, or in place of those this helper builds, with their name in the zip. */
  readonly extraParts?: Readonly<Record<string, string | Uint8Array>>;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";

/**
 * A text written inside XML: special and control characters, escaped. Carriage return too, as the
 * spreadsheet writes it (`_x000D_`): the XML would change it into a line break.
 */
export function xmlText(text: string): string {
  return text
    .replace(/_x([0-9A-Fa-f]{4})_/g, "_x005F_x$1_")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(
      // biome-ignore lint/suspicious/noControlCharactersInRegex: exactly what is escaped
      /[\u0000-\u0008\u000B-\u001F]/g,
      (char) => `_x${char.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}_`,
    );
}

/** The letter of a column: 0 is `A`, 26 is `AA`. */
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

/** Builds a workbook with these sheets. */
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
    // Style 0 is the normal one: the others go after.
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

/** A zip with these parts. To build odd or damaged workbooks in the tests. */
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

/** A workbook as uploaded content, delivered in chunks of `chunkBytes`. */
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
