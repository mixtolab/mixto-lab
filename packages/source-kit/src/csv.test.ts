import { SourceError } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  type Cell,
  createCsvParser,
  detectDelimiter,
  MAX_CELL_CHARS,
  MAX_ROW_CELLS,
  MAX_ROW_CHARS,
} from "./csv";

function parse(text: string, delimiter = ",", chunk = text.length || 1): Cell[][] {
  const rows: Cell[][] = [];
  const parser = createCsvParser(delimiter, (cells) => rows.push(cells));
  for (let start = 0; start < text.length; start += chunk) {
    parser.push(text.slice(start, start + chunk));
  }
  parser.end();
  return rows;
}

describe("leer CSV", () => {
  it("lee filas y valores sencillos", () => {
    expect(parse("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("acepta los tres saltos de línea y una última fila sin salto", () => {
    expect(parse("a,b\r\n1,2\r3,4\n5,6")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
      ["5", "6"],
    ]);
  });

  it("un valor sin comillas y vacío es nulo, y con comillas es un texto vacío", () => {
    expect(parse('1,,"",x\n')).toEqual([["1", null, "", "x"]]);
    expect(parse(",\n")).toEqual([[null, null]]);
  });

  it("dentro de las comillas el separador y los saltos de línea son del valor", () => {
    expect(parse('"a,b","línea\r\ndos","di ""hola"""\n')).toEqual([
      ["a,b", "línea\r\ndos", 'di "hola"'],
    ]);
  });

  it("una comilla en medio de un valor sin comillas es un carácter más", () => {
    expect(parse('5" de largo,x\n')).toEqual([['5" de largo', "x"]]);
  });

  it("lo que sigue a una comilla que cierra se lee como valor sin comillas", () => {
    expect(parse('"ab"cd,e\n')).toEqual([["abcd", "e"]]);
  });

  it("salta las líneas en blanco, pero no una fila de un solo texto vacío", () => {
    expect(parse("a\n\n\nb\n")).toEqual([["a"], ["b"]]);
    expect(parse('""\n')).toEqual([[""]]);
  });

  it("da lo mismo cortar el texto donde sea, incluso en medio de un `\\r\\n` o de unas comillas", () => {
    const text = 'id,texto\r\n1,"a ""b""\r\nc"\r\n2,\r\n3,"x,y"\r\n';
    const whole = parse(text);
    for (let chunk = 1; chunk <= text.length; chunk += 1) {
      expect(parse(text, ",", chunk)).toEqual(whole);
    }
    expect(whole).toEqual([
      ["id", "texto"],
      ["1", 'a "b"\r\nc'],
      ["2", null],
      ["3", "x,y"],
    ]);
  });

  it("usa el separador que se le dice", () => {
    expect(parse("a;b,c;d\n", ";")).toEqual([["a", "b,c", "d"]]);
    expect(parse("a\tb\n", "\t")).toEqual([["a", "b"]]);
  });

  it("falla con un valor entre comillas que nunca cierra", () => {
    expect(() => parse('a,"sin cerrar\n1,2\n')).toThrow(SourceError);
  });

  it("falla con un valor más largo que el tope, sin juntarlo entero en memoria", () => {
    const rows: Cell[][] = [];
    const parser = createCsvParser(",", (cells) => rows.push(cells));
    expect(() => {
      parser.push('"');
      for (let i = 0; i < 100; i += 1) parser.push("x".repeat(MAX_CELL_CHARS / 10));
    }).toThrow(SourceError);
  });

  it("falla con una fila de más valores que el tope, sin juntarla entera en memoria", () => {
    // Justo el tope se lee; uno más, no.
    expect(parse(`${",".repeat(MAX_ROW_CELLS - 1)}x\n`)[0]).toHaveLength(MAX_ROW_CELLS);
    expect(() => parse(`${",".repeat(MAX_ROW_CELLS)}x\n`)).toThrow(SourceError);
    // Una línea de puros separadores, de varios megas: se corta en el tope, no al final.
    const rows: Cell[][] = [];
    const parser = createCsvParser(",", (cells) => rows.push(cells));
    let pushed = 0;
    let failure: unknown;
    try {
      for (; pushed < 50; pushed += 1) parser.push(",".repeat(100_000));
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SourceError);
    expect((failure as SourceError).errorClass).toBe("configuration");
    expect((failure as SourceError).sourceMessage).toContain(`more than ${MAX_ROW_CELLS} values`);
    expect(pushed).toBe(0);
    expect(rows).toEqual([]);
  });
});

describe("cuánto ocupa una fila en el archivo", () => {
  /** Lo que el lector dice que ocupó cada fila, leyendo el texto en trozos de `chunk`. */
  function spans(text: string, chunk = text.length || 1): number[] {
    const chars: number[] = [];
    const parser = createCsvParser(",", (_cells, span) => chars.push(span));
    for (let start = 0; start < text.length; start += chunk) {
      parser.push(text.slice(start, start + chunk));
    }
    parser.end();
    return chars;
  }

  /** Una fila de valores de un millón de caracteres y un último valor de `last`, con su salto. */
  const rowOf = (millions: number, last: number) =>
    `${`${"x".repeat(MAX_CELL_CHARS)},`.repeat(millions)}${"y".repeat(last)}\n`;

  it("cada fila dice cuánto texto ocupó, con sus separadores, comillas y salto", () => {
    expect(spans('a,b\n"x,""y""",2\r\nfin')).toEqual([4, 13, 3]);
  });

  it("las líneas en blanco se le cuentan a la fila que sigue: la suma es el archivo", () => {
    const text = 'a,b\r\n\r\n\n"uno\r\ndos",2\r\n\n\nfin,3\r\n\r\n';
    expect(spans(text)).toEqual([5, 3 + 14, 2 + 7]);
    for (const chunk of [1, 2, 3, 5, 7, text.length]) {
      const total = spans(text, chunk).reduce((sum, chars) => sum + chars, 0);
      // La línea en blanco del final no es de ninguna fila. Y si el trozo parte el `\r\n` de
      // la última fila, su `\n` tampoco: se le habría contado a la fila siguiente.
      expect(total).toBeLessThanOrEqual(text.length - 2);
      expect(total).toBeGreaterThanOrEqual(text.length - 3);
    }
  });

  it("una fila que ocupa justo el tope se lee, y con un carácter más no", () => {
    // Ocho valores de un millón, sus comas, un noveno valor y el salto.
    const fits = rowOf(8, MAX_ROW_CHARS - 8 * (MAX_CELL_CHARS + 1) - 1);
    expect(fits.length).toBe(MAX_ROW_CHARS);
    expect(spans(fits, 64 * 1024)).toEqual([MAX_ROW_CHARS]);

    const over = rowOf(8, MAX_ROW_CHARS - 8 * (MAX_CELL_CHARS + 1));
    let failure: unknown;
    try {
      spans(over, 64 * 1024);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SourceError);
    expect((failure as SourceError).errorClass).toBe("configuration");
    expect((failure as SourceError).sourceMessage).toContain(
      `longer than ${MAX_ROW_CHARS} characters`,
    );
  }, 60_000);

  it("falla con una fila más larga que el tope sin esperar a que termine", () => {
    // Nueve valores de un millón: la fila nunca termina, y el lector no la sigue juntando.
    const parser = createCsvParser(",", () => undefined);
    const value = `${"x".repeat(MAX_CELL_CHARS)},`;
    expect(() => {
      for (let i = 0; i < 20; i += 1) parser.push(value);
    }).toThrow(SourceError);
  }, 60_000);

  it("las líneas en blanco no cuentan para el tope de una fila", () => {
    const blank = "\n".repeat(MAX_ROW_CHARS + 10);
    expect(spans(`a,b\n${blank}1,2\n`)).toEqual([4, MAX_ROW_CHARS + 10 + 4]);
  }, 60_000);
});

describe("el separador de un archivo", () => {
  it("no elige un separador que parte una fila en más valores que el tope", () => {
    const wide = `${"|".repeat(MAX_ROW_CELLS + 10)}\na,b\nc,d\n`;
    expect(detectDelimiter(wide)).toBe(",");
  });

  it("elige el que parte todas las filas en el mismo número de valores", () => {
    expect(detectDelimiter("a,b,c\n1,2,3\n4,5,6\n")).toBe(",");
    expect(detectDelimiter("a;b;c\n1;2;3\n4;5;6\n")).toBe(";");
    expect(detectDelimiter("a\tb\tc\n1\t2\t3\n")).toBe("\t");
    expect(detectDelimiter("a|b\n1|2\n")).toBe("|");
  });

  it("no se deja engañar por otro carácter dentro de comillas o de un valor", () => {
    expect(detectDelimiter('a;b\n"1,5";2\n"2,5";3\n')).toBe(";");
    expect(detectDelimiter("a,b\n1;2,x\n")).toBe(",");
  });

  it("cuenta la última fila aunque no termine en salto de línea", () => {
    // Un archivo de una sola fila, o cuya última fila no lleva salto, también dice su separador.
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectDelimiter("a;b;c")).toBe(";");
    expect(detectDelimiter("a|b|c")).toBe("|");
    expect(detectDelimiter("a\tb\n1\t2\n3\t4")).toBe("\t");
  });

  it("una muestra cortada, o con comillas sin cerrar al final, no cambia el separador", () => {
    // Entera pero con comillas que no se cierran: las filas de antes dicen el separador.
    expect(detectDelimiter('a;b\n"1,5";2\n"2,5";3\n"3,')).toBe(";");
    // Cortada: su última fila está a medias y no cuenta.
    expect(detectDelimiter('a;b\n"1,5";2\n"2', false)).toBe(";");
    // Cortada y con filas enteras antes, no cuenta la que quedó a medias.
    expect(detectDelimiter("a\tb\n1\t2\n3", false)).toBe("\t");
    expect(detectDelimiter("a;b\n1;2\n3;4;5;6;7;8", false)).toBe(";");
    // Cortada y sin ninguna fila entera: la que hay a medias es lo único con que decidir.
    expect(detectDelimiter("a\tb\tc", false)).toBe("\t");
  });

  it("con una sola columna, la coma", () => {
    expect(detectDelimiter("a\nb\nc\n")).toBe(",");
  });
});
