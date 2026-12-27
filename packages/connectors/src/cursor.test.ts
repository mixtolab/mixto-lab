import { describe, expect, it } from "vitest";
import { cursorFromBatches } from "./cursor";
import type { ColumnInfo, Row } from "./values";

const COLUMNS: readonly ColumnInfo[] = [
  { name: "n", type: "integer" },
  { name: "nombre", type: "text" },
];

const A: readonly Row[] = [
  [1, "uno"],
  [2, "dos"],
];
const B: readonly Row[] = [[3, "tres"]];

describe("resultado por lotes", () => {
  it("entrega cada lote y después null, las veces que se pida", async () => {
    const cursor = cursorFromBatches(COLUMNS, [A, B]);
    expect(cursor.columns).toBe(COLUMNS);
    expect(await cursor.next()).toEqual(A);
    expect(await cursor.next()).toEqual(B);
    expect(await cursor.next()).toBeNull();
    expect(await cursor.next()).toBeNull();
    await cursor.close();
  });

  it("un resultado sin filas entrega null de inmediato, con sus columnas", async () => {
    const cursor = cursorFromBatches(COLUMNS, []);
    expect(cursor.columns).toEqual(COLUMNS);
    expect(await cursor.next()).toBeNull();
  });

  it("salta los lotes vacíos: un lote siempre trae al menos una fila", async () => {
    const cursor = cursorFromBatches(COLUMNS, [[], A, [], [], B, []]);
    expect(await cursor.next()).toEqual(A);
    expect(await cursor.next()).toEqual(B);
    expect(await cursor.next()).toBeNull();
  });

  it("acepta lotes que llegan de a poco", async () => {
    async function* batches() {
      yield A;
      await Promise.resolve();
      yield B;
    }
    const cursor = cursorFromBatches(COLUMNS, batches());
    expect(await cursor.next()).toEqual(A);
    expect(await cursor.next()).toEqual(B);
    expect(await cursor.next()).toBeNull();
  });

  it("informa lo que la fuente dijo hasta el momento", async () => {
    let bytesRead = 0;
    function* batches() {
      bytesRead += 10;
      yield A;
      bytesRead += 5;
      yield B;
    }
    const cursor = cursorFromBatches(COLUMNS, batches(), { stats: () => ({ bytesRead }) });
    expect(cursor.stats()).toEqual({ bytesRead: 0 });
    await cursor.next();
    expect(cursor.stats()).toEqual({ bytesRead: 10 });
    await cursor.next();
    await cursor.next();
    expect(cursor.stats()).toEqual({ bytesRead: 15 });
    expect(cursorFromBatches(COLUMNS, []).stats()).toEqual({});
  });

  it("cerrar antes de terminar avisa a quien entrega los lotes", async () => {
    let released = 0;
    function* batches() {
      try {
        yield A;
        yield B;
      } finally {
        released += 1;
      }
    }
    const cursor = cursorFromBatches(COLUMNS, batches());
    expect(await cursor.next()).toEqual(A);
    await cursor.close();
    expect(released).toBe(1);
    expect(await cursor.next()).toBeNull();
  });

  it("cerrar sin haber leído nada también suelta todo", async () => {
    let closed = 0;
    const cursor = cursorFromBatches(COLUMNS, [A], {
      onClose: () => {
        closed += 1;
      },
    });
    await cursor.close();
    expect(closed).toBe(1);
    expect(await cursor.next()).toBeNull();
  });

  it("cerrar dos veces no es un error y suelta una sola vez", async () => {
    let released = 0;
    let closed = 0;
    async function* batches() {
      try {
        yield A;
      } finally {
        released += 1;
      }
    }
    const cursor = cursorFromBatches(COLUMNS, batches(), {
      onClose: async () => {
        closed += 1;
      },
    });
    while ((await cursor.next()) !== null);
    await cursor.close();
    await cursor.close();
    expect(released).toBe(1);
    expect(closed).toBe(1);
  });

  it("si la entrega de lotes falla, el error llega a quien lee y cerrar sigue sirviendo", async () => {
    const failure = new Error("se cortó");
    let closed = 0;
    function* batches(): Generator<readonly Row[]> {
      yield A;
      throw failure;
    }
    const cursor = cursorFromBatches(COLUMNS, batches(), {
      onClose: () => {
        closed += 1;
      },
    });
    expect(await cursor.next()).toEqual(A);
    await expect(cursor.next()).rejects.toBe(failure);
    await cursor.close();
    expect(closed).toBe(1);
  });

  it("onClose se llama aunque falle el aviso a quien entrega los lotes", async () => {
    const failure = new Error("no pude soltar");
    let closed = 0;
    const batches: AsyncIterable<readonly Row[]> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: A }),
        return: async () => {
          throw failure;
        },
      }),
    };
    const cursor = cursorFromBatches(COLUMNS, batches, {
      onClose: () => {
        closed += 1;
      },
    });
    await cursor.next();
    await expect(cursor.close()).rejects.toBe(failure);
    expect(closed).toBe(1);
  });
});
