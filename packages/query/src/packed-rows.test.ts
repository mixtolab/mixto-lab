/**
 * La tabla por columnas (ADR 0189, segunda ronda) da exactamente las mismas celdas que las filas de
 * las que salió, también con lo que una fuente puede mandar fuera de tipo, y suelta su memoria al
 * desprenderla. Los datos son inventados.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  copyForTurn,
  packedBytes,
  packedCells,
  packedWeight,
  packRows,
  packRowsInTurns,
  releasePacked,
  SharedTurns,
  unpackRows,
} from "./packed-rows";
import { resultMemoryBytes } from "./result-memory";

const columns = [
  { name: "a", type: "text" as const },
  { name: "b", type: "float" as const },
  { name: "c", type: "json" as const },
];

/** Lo que el motor lee de una fila: `row[index] ?? null`. */
const cellOf = (row: Row, index: number): CommonValue => row[index] ?? null;

const rows: Row[] = [
  ["texto", 1.5, { clave: [1, "dos", null] }],
  ["\ud800 suelto y \udfff", -0, [true, false]],
  ["😀 y ñ", Number.NaN, "texto en json"],
  ["café", Number.POSITIVE_INFINITY, 7],
  ["", Number.NEGATIVE_INFINITY, null],
  ["texto", 2 ** 60, false],
  [null, null, true],
  [true, "un texto en una columna de números", { "": {} }],
  [{ fuera: "de tipo" }, false],
  [],
  ["más larga", 3, 4, "esto no lo lee el motor"],
  ["x".repeat(5000), 0.1, "ÿ"],
];

function expectSameCells(read: ReturnType<typeof packedCells>, source: readonly Row[]): void {
  expect(read.count).toBe(source.length);
  source.forEach((row, at) => {
    columns.forEach((_, index) => {
      const expected = cellOf(row, index);
      const actual = read.cell(at, index);
      if (typeof expected === "object" && expected !== null) expect(actual).toStrictEqual(expected);
      else expect(Object.is(actual, expected)).toBe(true);
    });
  });
}

describe("la tabla por columnas", () => {
  it("da las mismas celdas que las filas: sustitutos sueltos, -0, NaN, fuera de tipo, filas cortas y largas", () => {
    const packed = packRows({ columns, rows, truncated: false });
    expectSameCells(packedCells(packed), rows);
    // Una columna que no existe se lee como nula, igual que en una fila.
    expect(packedCells(packed).cell(0, 7)).toBeNull();
  });

  it("guarda una vez cada texto distinto de una columna", () => {
    const repeated: Row[] = Array.from({ length: 1000 }, (_, i) => [
      `tienda ${i % 3}${"x".repeat(500)}`,
      i,
      null,
    ]);
    const packed = packRows({ columns, rows: repeated, truncated: true });
    expect(packed.truncated).toBe(true);
    // Tres textos de 508 letras, no mil.
    expect(packed.layout[0]?.entries).toBe(3);
    expect(packed.buffer.byteLength).toBeLessThan(20_000);
    expectSameCells(packedCells(packed), repeated);
  });

  it("se desarma en las mismas filas que se leen de ella, para comparar en el hilo", () => {
    const packed = packRows({ columns, rows, truncated: true });
    const back = unpackRows(packed);
    expect(back.truncated).toBe(true);
    expect(back.columns).toEqual(columns);
    expect(back.rows).toHaveLength(rows.length);
    expectSameCells(packedCells(packed), back.rows);
  });

  it("sin filas", () => {
    const packed = packRows({ columns, rows: [], truncated: false });
    expect(packedCells(packed).count).toBe(0);
  });

  it("la copia de un tramo es otro búfer; desprenderla no toca la del proceso", () => {
    const packed = packRows({ columns, rows, truncated: false });
    const turn = copyForTurn(packed);
    expect(turn.transfer).toBe(turn.packed.buffer);
    expect(turn.transfer).not.toBe(packed.buffer);
    releasePacked(turn.packed);
    expect(turn.transfer.detached).toBe(true);
    expect(turn.transfer.byteLength).toBe(0);
    expect(packed.buffer.detached).toBe(false);
    expectSameCells(packedCells(packed), rows);
    // Leer una tabla ya soltada es un error, nunca una celda vacía.
    expect(() => packedCells(turn.packed).cell(0, 0)).toThrow("already released");
    // Soltarla otra vez no hace nada.
    releasePacked(turn.packed);
  });

  it("viaja a otro hilo transferida, sin copiar", () => {
    const packed = packRows({ columns, rows, truncated: false });
    const turn = copyForTurn(packed);
    const { port1, port2 } = new MessageChannel();
    try {
      port1.postMessage(turn.packed, [turn.transfer]);
      // Transferido: el búfer de quien lo manda queda desprendido.
      expect(turn.transfer.detached).toBe(true);
    } finally {
      port1.close();
      port2.close();
    }
  });
});

describe("una columna de textos casi todos distintos", () => {
  it("deja el diccionario: guarda cada texto en el orden de las filas, una vez cada uno, y lee lo mismo", () => {
    // 2.000 filas: el diccionario se deja al pasar de 500 textos distintos (una cuarta parte).
    const distinct: Row[] = Array.from({ length: 2000 }, (_, i) => [
      i % 5 === 0 ? null : `código ${i} ${"y".repeat(i % 40)}`,
      i,
      null,
    ]);
    const packed = packRows({ columns, rows: distinct, truncated: false });
    const texts = distinct.filter((row) => typeof row[0] === "string");
    expect(packed.layout[0]?.entries).toBe(texts.length);
    expectSameCells(packedCells(packed), distinct);
  });

  it("con textos que se repiten y después dejan de repetirse, el diccionario se deja a medio camino y se lee lo mismo", () => {
    const mixed: Row[] = Array.from({ length: 4000 }, (_, i) => [
      i < 1000 ? `tienda ${i % 3}` : `único ${i} \ud800 ñ`,
      null,
      null,
    ]);
    const packed = packRows({ columns, rows: mixed, truncated: false });
    expect(packed.layout[0]?.entries).toBe(4000);
    expectSameCells(packedCells(packed), mixed);
  });

  it("una columna que repite pocos textos guarda su diccionario aunque tenga muchas filas", () => {
    const repeated: Row[] = Array.from({ length: 4000 }, (_, i) => [`t${i % 300}`, null, null]);
    expect(packRows({ columns, rows: repeated, truncated: false }).layout[0]?.entries).toBe(300);
  });
});

describe("armar la tabla por tandas", () => {
  /** Un reloj que avanza 1 ms cada vez que se lo mira, y cuenta cuántas veces se lo mira por tanda. */
  function turnsOf(sliceMs: number) {
    let clock = 0;
    let reads = 0;
    const slices: number[] = [];
    return {
      slices,
      turns: {
        sliceMs,
        now: () => {
          reads += 1;
          clock += 1;
          return clock;
        },
        yieldTurn: async () => {
          slices.push(reads);
          reads = 0;
        },
      },
    };
  }
  const many: Row[] = Array.from({ length: 20_000 }, (_, i) => [
    i % 2 === 0 ? `texto ${i}` : `t${i % 7}`,
    i / 3,
    i % 11 === 0 ? { clave: i } : null,
  ]);

  it("ninguna tanda pasa su tope: cede el turno entre una y otra, y la tabla es la misma que de una vez", async () => {
    const { slices, turns } = turnsOf(3);
    const packed = await packRowsInTurns({ columns, rows: many, truncated: false }, turns);
    // Cada tanda mira el reloj al empezar y después de cada bloque: con un tope de 3 ms, a lo más
    // cuatro lecturas (empezar y tres bloques de 512 filas). La primera cesión es antes de empezar.
    expect(slices[0]).toBe(0);
    expect(slices.length).toBeGreaterThan(10);
    for (const reads of slices) expect(reads).toBeLessThanOrEqual(4);
    const once = packRows({ columns, rows: many, truncated: false });
    expect(Buffer.from(packed.buffer).equals(Buffer.from(once.buffer))).toBe(true);
    expect(packed.layout).toStrictEqual(once.layout);
    expect(packed.others).toStrictEqual(once.others);
    expectSameCells(packedCells(packed), many);
  });

  it("quien deja de esperar corta el armado entre tanda y tanda, con su razón", async () => {
    const stop = new AbortController();
    let turns = 0;
    const reason = new Error("ya no espera");
    const packing = packRowsInTurns(
      { columns, rows: many, truncated: false },
      {
        signal: stop.signal,
        sliceMs: 1,
        now: (() => {
          let clock = 0;
          return () => (clock += 1);
        })(),
        yieldTurn: async () => {
          turns += 1;
          if (turns === 3) stop.abort(reason);
        },
      },
    );
    await expect(packing).rejects.toBe(reason);
    expect(turns).toBe(3);
  });

  it("si las filas cambian entre el plan y el llenado, falla en vez de escribir fuera de su lugar", async () => {
    const changing: Row[] = Array.from({ length: 2000 }, (_, i) => [`t${i % 4}`, null, null]);
    let turns = 0;
    const packing = packRowsInTurns(
      { columns, rows: changing, truncated: false },
      {
        sliceMs: 1,
        now: (() => {
          let clock = 0;
          return () => (clock += 1);
        })(),
        yieldTurn: async () => {
          turns += 1;
          // El plan son 4 bloques de 512 filas: después de él, una columna sin números recibe uno.
          if (turns === 5) changing[1999] = ["t0", 7, null];
        },
      },
    );
    await expect(packing).rejects.toThrow("The rows changed while they were being packed");
  });

  it("varios armados a la vez comparten el turno: en cada vuelta del bucle corre la tanda de uno solo", async () => {
    // Las vueltas del bucle, a mano: lo que se deja para la próxima vuelta espera aquí.
    let deferred: (() => void)[] = [];
    const shared = new SharedTurns((run) => {
      deferred.push(run);
    });
    const started: string[] = [];
    const packOf = (name: string) => {
      let clock = 0;
      return packRowsInTurns(
        { columns, rows: many, truncated: false },
        {
          sliceMs: 3,
          now: () => (clock += 1),
          yieldTurn: async () => {
            await shared.next();
            started.push(name);
          },
        },
      );
    };
    let finished = 0;
    const packings = ["a", "b", "c"].map((name) =>
      packOf(name).then((packed) => {
        finished += 1;
        return packed;
      }),
    );
    const perTurn: number[] = [];
    while (finished < packings.length) {
      const before = started.length;
      // Una vuelta: corre lo que se dejó para ella; lo que se deje mientras tanto, para la próxima.
      const now = deferred;
      deferred = [];
      for (const run of now) run();
      // Lo que sigue a cada turno corre en microtareas: se vacían antes de mirar.
      await new Promise((resolve) => setImmediate(resolve));
      perTurn.push(started.length - before);
      if (perTurn.length > 10_000) throw new Error("The packings never finished");
    }
    expect(Math.max(...perTurn)).toBe(1);
    // Por turnos, uno tras otro: ninguno espera a que otro termine entero.
    expect(started.slice(0, 6)).toStrictEqual(["a", "b", "c", "a", "b", "c"]);
    const once = packRows({ columns, rows: many, truncated: false });
    for (const packed of await Promise.all(packings)) {
      expect(Buffer.from(packed.buffer).equals(Buffer.from(once.buffer))).toBe(true);
    }
  });
});

describe("lo que pesa un pedido con su tabla", () => {
  const flags = [{ name: "a", type: "boolean" as const }];

  it("nunca menos que sus filas, ni menos que la tabla más lo de afuera", () => {
    const cases: Row[][] = [
      Array.from({ length: 10_000 }, (_, i) => [`texto ${i}`]),
      Array.from({ length: 10_000 }, (_, i) => [i % 2 === 0]),
      Array.from({ length: 10_000 }, (_, i) => [i % 3 === 0 ? { k: [i] } : null]),
    ];
    for (const source of cases) {
      const packed = packRows({ columns: flags, rows: source, truncated: false });
      const rowsBytes = resultMemoryBytes({ rows: source });
      const weight = packedWeight(packed, rowsBytes);
      const others = packed.others.length === 0 ? 0 : resultMemoryBytes({ rows: [packed.others] });
      expect(weight).toBeGreaterThanOrEqual(rowsBytes);
      expect(weight).toBeGreaterThanOrEqual(packedBytes(packed) + others);
    }
  });

  it("cuando la tabla pesa más que las filas (muchas columnas casi vacías), pesa la tabla", () => {
    // 300 columnas y filas de una celda: la tabla reserva una marca por fila en cada columna.
    const wide = Array.from({ length: 300 }, (_, i) => ({ name: `c${i}`, type: "float" as const }));
    const sparse: Row[] = Array.from({ length: 2000 }, (_, i) => [i]);
    const packed = packRows({ columns: wide, rows: sparse, truncated: false });
    const rowsBytes = resultMemoryBytes({ rows: sparse });
    expect(packedBytes(packed)).toBeGreaterThan(rowsBytes);
    expect(packedWeight(packed, rowsBytes)).toBe(packedBytes(packed));
  });
});
