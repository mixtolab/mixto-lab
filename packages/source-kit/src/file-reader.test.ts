import { SourceError, type UploadedContent } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { fileOptionsOf } from "./file-options";
import {
  MAX_BATCH_CHARS,
  PARSED_BATCH_ROWS,
  PUSH_CHARS,
  type TextRow,
  textChecked,
  textRows,
} from "./file-reader";
import { uploadedText } from "./testing/csv-text";

const OPTIONS = fileOptionsOf({});

/** The batches of text rows of a file that arrives in chunks of `chunk` bytes. */
async function groups(text: string, chunk: number): Promise<TextRow[][]> {
  const out: TextRow[][] = [];
  const upload = uploadedText("a.csv", text, { chunk });
  for await (const group of textRows(upload, OPTIONS, new AbortController().signal)) {
    out.push(group);
  }
  return out;
}

const rowsOf = (all: TextRow[][]) => all.reduce((sum, group) => sum + group.length, 0);
const charsOf = (group: TextRow[]) => group.reduce((sum, row) => sum + row.chars, 0);

describe("lo que espera sin convertir no depende del tamaño de los trozos", () => {
  // A million rows of one character: two megabytes of file.
  const SHORT_ROWS = 1_000_000;
  const short = `n\n${"7\n".repeat(SHORT_ROWS)}`;
  // The most a piece can bring: rows of two characters.
  const PIECE_ROWS = PUSH_CHARS / 2;

  it("un archivo de filas cortas que llega en un solo trozo sale en lotes de pocas filas", async () => {
    const all = await groups(short, short.length);
    expect(rowsOf(all)).toBe(SHORT_ROWS + 1);
    // Without cutting the chunk, the first batch brought the whole million rows.
    expect(Math.max(...all.map((group) => group.length))).toBeLessThanOrEqual(
      PARSED_BATCH_ROWS + PIECE_ROWS,
    );
    // The first comes out as soon as there are rows: at most those of a piece.
    expect(all[0]?.length).toBeLessThanOrEqual(PIECE_ROWS);
    expect(all[0]?.[0]?.cells).toEqual(["n"]);
  }, 60_000);

  it("da las mismas filas llegue en un solo trozo, en trozos de 64 KB o de 1000 bytes", async () => {
    // A hundred thousand rows are enough to go through many pieces and many batches.
    const text = short.slice(0, 200_002);
    const whole = (await groups(text, text.length)).flat();
    expect(whole).toHaveLength(100_001);
    for (const chunk of [64 * 1024, 1000]) {
      const pieces = await groups(text, chunk);
      expect(Math.max(...pieces.map((group) => group.length))).toBeLessThanOrEqual(
        PARSED_BATCH_ROWS + PIECE_ROWS,
      );
      expect(pieces.flat()).toEqual(whole);
    }
  }, 60_000);

  it("con filas largas el lote se corta por el texto leído, no por las filas", async () => {
    // Rows of 100,000 characters: 2000 rows would be 200 MB waiting.
    const line = `${"x".repeat(99_999)}\n`;
    const text = `c\n${line.repeat(300)}`;
    const all = await groups(text, text.length);
    expect(rowsOf(all)).toBe(301);
    for (const group of all) {
      expect(charsOf(group)).toBeLessThanOrEqual(MAX_BATCH_CHARS + PUSH_CHARS + line.length);
    }
    expect(all.length).toBeGreaterThan(3);
  }, 60_000);

  it("cada fila dice cuánto ocupa en el archivo: la suma es el archivo", async () => {
    const text = `a;b\r\n\r\n1;"dos\r\nlíneas"\r\n\n3;4`;
    for (const chunk of [1, 3, 1024]) {
      const all = await groups(text, chunk);
      expect(all.flat().map((row) => row.cells)).toEqual([
        ["a", "b"],
        ["1", "dos\r\nlíneas"],
        ["3", "4"],
      ]);
      expect(all.flat().reduce((sum, row) => sum + row.chars, 0)).toBe(text.length);
    }
  });
});

describe("la revisión de que un archivo sea texto", () => {
  async function drained(upload: UploadedContent): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for await (const part of upload.stream()) parts.push(part);
    return Buffer.concat(parts);
  }

  it("deja pasar un texto entero, en trozos de cualquier tamaño", async () => {
    const text = `id,nombre\n${"1,Ana\n".repeat(5000)}`;
    for (const chunk of [1, 7, 8192, 100_000]) {
      const out = await drained(textChecked(uploadedText("a.csv", text, { chunk })));
      expect(new TextDecoder().decode(out)).toBe(text);
    }
  });

  it("rechaza lo que no es texto antes de entregar nada", async () => {
    // The start of a compressed workbook: a file that is not text even if it is called .csv.
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
    const upload: UploadedContent = {
      name: "libro.csv",
      size: bytes.byteLength,
      async *stream() {
        yield bytes;
      },
    };
    const received: Uint8Array[] = [];
    let failure: unknown;
    try {
      for await (const part of textChecked(upload).stream()) received.push(part);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SourceError);
    expect(failure instanceof SourceError && failure.errorClass).toBe("configuration");
    expect(received).toEqual([]);
  });

  it("un archivo vacío pasa: lo rechaza después la lectura, por no tener filas", async () => {
    expect((await drained(textChecked(uploadedText("a.csv", "")))).byteLength).toBe(0);
  });

  it("dejar de leer suelta el contenido de abajo", async () => {
    let released = false;
    const upload: UploadedContent = {
      name: "a.csv",
      size: 0,
      async *stream() {
        try {
          for (;;) yield new TextEncoder().encode("id\n1\n".repeat(1000));
        } finally {
          released = true;
        }
      },
    };
    for await (const _part of textChecked(upload).stream()) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(released).toBe(true);
  });
});
