/**
 * The engine's data access door (ADR 0032): what `executeQuery` returns when it receives the
 * decision for whoever asks. It runs against hand-made sessions, to see what is asked of the source
 * and what is read from it. The sales, regions and salaries are made up.
 */
import type {
  ColumnInfo,
  ConnectorSession,
  ExecuteRequest,
  ResultCursor,
  Row,
} from "@mixto/connectors";
import {
  type AccessDecision,
  type AccessSubject,
  type AttributeGrant,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  type DataAccessPolicy,
  decideAccess,
  isAppError,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import { assertConfirmedColumns, openAccessGate } from "./access";
import { executeQuery, type QueryLimits } from "./execute";

const LIMITS: QueryLimits = {
  maxRows: 1000,
  timeoutMs: 5000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

const COLUMNS: readonly ColumnInfo[] = [
  { name: "id", type: "integer" },
  { name: "region", type: "text" },
  { name: "sucursal", type: "integer" },
  { name: "sueldo", type: "decimal" },
  { name: "costo", type: "decimal" },
];

const ROWS: readonly Row[] = [
  [1, "norte", 10, "900.50", "1.5"],
  [2, "sur", 20, "800.00", "2.5"],
  [3, "norte", 20, "700.25", "3.5"],
  [4, null, 10, "600.00", "4.5"],
  [5, "centro", 30, "500.75", "5.5"],
  [6, "sur", 10, "400.00", "6.5"],
];

/** A session that delivers the rows in batches and notes what it was asked and what was read. */
function source(
  options: {
    columns?: readonly ColumnInfo[];
    rows?: readonly Row[];
    batchRows?: number;
    /** After delivering everything, the next batch never arrives. */
    stuckAtEnd?: boolean;
  } = {},
) {
  const seen = { requests: [] as ExecuteRequest[], batchesRead: 0, rowsRead: 0, closed: 0 };
  const columns = options.columns ?? COLUMNS;
  const all = options.rows ?? ROWS;
  const size = options.batchRows ?? 2;
  const session: ConnectorSession = {
    async close() {},
    async execute(request): Promise<ResultCursor> {
      seen.requests.push(request);
      let at = 0;
      return {
        columns,
        next() {
          if (at >= all.length) {
            return options.stuckAtEnd ? new Promise(() => {}) : Promise.resolve(null);
          }
          const batch = all.slice(at, at + size);
          at += batch.length;
          seen.batchesRead += 1;
          seen.rowsRead += batch.length;
          return Promise.resolve(batch);
        },
        stats: () => ({}),
        async close() {
          seen.closed += 1;
        },
      };
    },
  };
  return { session, seen };
}

const run = (
  session: ConnectorSession,
  access: AccessDecision | null,
  limits: Partial<QueryLimits> = {},
) =>
  executeQuery({
    session,
    capabilities: [],
    query: { sql: "select 1", params: [] },
    limits: { ...LIMITS, ...limits },
    access,
  });

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, details: error.details };
  }
  throw new Error("expected an error");
}

const values = (...list: string[]): AttributeGrant => ({ all: false, values: list });
const ALL: AttributeGrant = { all: true };
const who = (
  grants: Record<string, AttributeGrant> = {},
  seesSensitive = false,
): AccessSubject => ({
  grants: new Map(Object.entries(grants)),
  seesSensitive,
});

const BY_REGION: DataAccessPolicy = {
  rows: [{ column: "region", attribute: "region", attributeType: "text", operator: "in" }],
  columns: [],
};
const BY_BRANCH: DataAccessPolicy = {
  rows: [{ column: "sucursal", attribute: "sucursales", attributeType: "number", operator: "in" }],
  columns: [],
};
const CLASSES: DataAccessPolicy = {
  rows: [],
  columns: [
    { column: "sueldo", class: "sensitive" },
    { column: "costo", class: "hidden" },
  ],
};

function decide(policy: DataAccessPolicy, subject: AccessSubject): AccessDecision {
  const decision = decideAccess(policy, subject);
  if (decision === null) throw new Error("expected a decision");
  return decision;
}

const ids = (rows: readonly (readonly unknown[])[]) => rows.map((row) => row[0]);

describe("sin decisión de acceso", () => {
  it("el resultado sale entero y al conector se le pide lo de siempre", async () => {
    const { session, seen } = source();
    const result = await run(session, null, { maxRows: 4 });
    expect(result.columns).toEqual(COLUMNS);
    expect(result.rows).toEqual(ROWS.slice(0, 4));
    expect(result).toMatchObject({ truncated: true, truncatedBy: "rows" });
    expect(seen.requests[0]?.limits).toMatchObject({ maxRows: 5, maxBatchRows: 5 });
  });

  it("quien ejecuta tiene que decir la decisión: olvidarla no compila ni corre", async () => {
    const { session, seen } = source();
    const forgotten = {
      session,
      capabilities: [],
      query: { sql: "select 1", params: [] },
      limits: LIMITS,
    };
    // @ts-expect-error `access` is missing: "no policy" is said with `null`, not by staying silent.
    const error = await failure(executeQuery(forgotten));
    expect(error).toEqual({ code: "internal", details: { reason: "access_decision_missing" } });
    // Nothing was ever asked of the source.
    expect(seen.requests).toHaveLength(0);
  });
});

describe("política de fila", () => {
  it("entrega solo las filas de los valores de la persona", async () => {
    const { session } = source();
    const norte = await run(session, decide(BY_REGION, who({ region: values("norte") })));
    expect(ids(norte.rows)).toEqual([1, 3]);
    expect(norte.columns).toEqual(COLUMNS);
    const dos = await run(session, decide(BY_REGION, who({ region: values("sur", "centro") })));
    expect(ids(dos.rows)).toEqual([2, 5, 6]);
    expect(dos).toMatchObject({ truncated: false, truncatedBy: null, stats: { rows: 3 } });
  });

  it("un valor nulo no pasa nunca; con el comodín pasan todas, también la del nulo", async () => {
    const { session } = source();
    const some = await run(session, decide(BY_REGION, who({ region: values("norte", "sur") })));
    expect(ids(some.rows)).not.toContain(4);
    const all = await run(session, decide(BY_REGION, who({ region: ALL })));
    expect(ids(all.rows)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("un número se compara por su valor, venga como entero o como decimal", async () => {
    const { session } = source();
    const result = await run(session, decide(BY_BRANCH, who({ sucursales: values("20.0", "30") })));
    expect(ids(result.rows)).toEqual([2, 3, 5]);
    const decimals = source({
      columns: [
        { name: "id", type: "integer" },
        { name: "sucursal", type: "decimal" },
      ],
      rows: [
        [1, "20.00"],
        [2, "20.5"],
        [3, "9007199254740993"],
      ],
    });
    const exact = decide(BY_BRANCH, who({ sucursales: values("20", "9007199254740993") }));
    expect(ids((await run(decimals.session, exact)).rows)).toEqual([1, 3]);
  });

  it("varias políticas se suman", async () => {
    const both: DataAccessPolicy = { rows: [...BY_REGION.rows, ...BY_BRANCH.rows], columns: [] };
    const { session } = source();
    const result = await run(
      session,
      decide(both, who({ region: values("norte", "sur"), sucursales: values("10") })),
    );
    expect(ids(result.rows)).toEqual([1, 6]);
  });

  it("sin valor en el atributo no recibe ni lee ninguna fila, pero sí las columnas", async () => {
    const { session, seen } = source();
    const result = await run(session, decide(BY_REGION, who()));
    expect(result.rows).toEqual([]);
    expect(result.columns).toEqual(COLUMNS);
    expect(result).toMatchObject({ truncated: false, stats: { rows: 0 } });
    expect(seen.batchesRead).toBe(0);
    expect(seen.closed).toBe(1);
  });

  it("los límites cuentan solo lo que la persona recibe", async () => {
    // Twenty rows from the south and, at the end, two from the north.
    const rows = [
      ...Array.from({ length: 20 }, (_, n) => [n + 1, "sur", 10, "1", "1"]),
      [21, "norte", 10, "1", "1"],
      [22, "norte", 10, "1", "1"],
    ];
    const norte = decide(BY_REGION, who({ region: values("norte") }));

    // With a cap of two rows the two from the north arrive, and the result does not come out cut:
    // that there are twenty rows they do not see changes nothing.
    const exact = source({ rows });
    const two = await run(exact.session, norte, { maxRows: 2 });
    expect(ids(two.rows)).toEqual([21, 22]);
    expect(two).toMatchObject({ truncated: false, truncatedBy: null });

    // With a cap of one, it comes out cut because there is another row they do see.
    const one = await run(source({ rows }).session, norte, { maxRows: 1 });
    expect(ids(one.rows)).toEqual([21]);
    expect(one).toMatchObject({ truncated: true, truncatedBy: "rows" });

    // The connector's row cap counts before filtering: with a filter it is not set.
    expect(exact.seen.requests[0]?.limits.maxRows).toBe(Number.MAX_SAFE_INTEGER);
    expect(exact.seen.requests[0]?.limits.maxBatchRows).toBe(1000);
  });

  it("un resultado no sale cortado por filas que la persona no ve", async () => {
    // The two from the north come first and then there are twenty from the south. With a cap of
    // two, whoever only sees the north already has all their own: telling them "there is more"
    // would be telling them they exist.
    const rows = [
      [1, "norte", 10, "1", "1"],
      [2, "norte", 10, "1", "1"],
      ...Array.from({ length: 20 }, (_, n) => [n + 3, "sur", 10, "1", "1"]),
    ];
    const { session, seen } = source({ rows });
    const result = await run(session, decide(BY_REGION, who({ region: values("norte") })), {
      maxRows: 2,
    });
    expect(ids(result.rows)).toEqual([1, 2]);
    expect(result).toMatchObject({ truncated: false, truncatedBy: null });
    // To know it one had to read to the end.
    expect(seen.rowsRead).toBe(rows.length);

    // The same with size: a foreign row that would not fit does not cut the result.
    const wide = [
      [1, "norte", 10, "1", "1"],
      [2, "sur", 10, "x".repeat(2000), "1"],
    ];
    const bySize = await run(
      source({
        rows: wide,
        columns: COLUMNS.map((c) => ({ ...c, type: c.type === "decimal" ? "text" : c.type })),
      }).session,
      decide(BY_REGION, who({ region: values("norte") })),
      { maxResultBytes: 400 },
    );
    expect(ids(bySize.rows)).toEqual([1]);
    expect(bySize.truncated).toBe(false);
  });

  it("el tamaño del resultado cuenta solo las filas que salen", async () => {
    const rows = [
      ...Array.from({ length: 50 }, (_, n) => [n + 1, "sur", 10, "1", "1"]),
      [51, "norte", 10, "1", "1"],
    ];
    const { session } = source({ rows });
    const result = await run(session, decide(BY_REGION, who({ region: values("norte") })), {
      maxResultBytes: 400,
    });
    expect(ids(result.rows)).toEqual([51]);
    expect(result.truncated).toBe(false);
  });

  it("sin filtro que deje filas afuera, el conector recibe el tope de siempre", async () => {
    const { session, seen } = source();
    await run(session, decide(BY_REGION, who({ region: ALL })), { maxRows: 3 });
    await run(session, decide(CLASSES, who()), { maxRows: 3 });
    expect(seen.requests.map((request) => request.limits.maxRows)).toEqual([4, 4]);
  });

  it("el tiempo sigue cortando mientras se leen filas que no salen", async () => {
    const { session, seen } = source({ stuckAtEnd: true });
    const error = await failure(
      run(session, decide(BY_REGION, who({ region: values("nadie") })), { timeoutMs: 80 }),
    );
    expect(error.details).toMatchObject({ errorClass: "timeout", limit: "time", max: 80 });
    expect(seen.rowsRead).toBe(ROWS.length);
    expect(seen.closed).toBe(1);
  });
});

describe("clase de columna", () => {
  it("la oculta no llega a nadie; la sensible llega vacía a quien no tiene el permiso", async () => {
    const { session } = source();
    const plain = await run(session, decide(CLASSES, who()));
    expect(plain.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "region", type: "text" },
      { name: "sucursal", type: "integer" },
      { name: "sueldo", type: "decimal", nullable: true, masked: true },
    ]);
    expect(plain.rows[0]).toEqual([1, "norte", 10, null]);
    expect(plain.rows.every((row) => row.length === 4 && row[3] === null)).toBe(true);
    expect(JSON.stringify(plain)).not.toMatch(/900\.50|1\.5"|costo/);

    const cleared = await run(session, decide(CLASSES, who({}, true)));
    expect(cleared.columns.map((column) => column.name)).toEqual([
      "id",
      "region",
      "sucursal",
      "sueldo",
    ]);
    expect(cleared.columns.some((column) => column.masked)).toBe(false);
    expect(cleared.rows[0]).toEqual([1, "norte", 10, "900.50"]);
    expect(JSON.stringify(cleared)).not.toMatch(/costo/);
  });

  it("una política de fila puede mirar una columna oculta o sensible sin entregarla", async () => {
    const policy: DataAccessPolicy = {
      rows: BY_REGION.rows,
      columns: [
        { column: "region", class: "hidden" },
        { column: "sucursal", class: "sensitive" },
      ],
    };
    const { session } = source();
    const result = await run(session, decide(policy, who({ region: values("sur") })));
    expect(result.columns.map((column) => column.name)).toEqual([
      "id",
      "sucursal",
      "sueldo",
      "costo",
    ]);
    expect(result.rows).toEqual([
      [2, null, "800.00", "2.5"],
      [6, null, "400.00", "6.5"],
    ]);
  });

  it("dos columnas con el mismo nombre se tratan igual", async () => {
    const columns: ColumnInfo[] = [
      { name: "id", type: "integer" },
      { name: "sueldo", type: "decimal" },
      { name: "region", type: "text" },
      { name: "sueldo", type: "decimal" },
      { name: "region", type: "text" },
    ];
    const rows = [
      [1, "10", "norte", "11", "norte"],
      [2, "20", "norte", "21", "sur"],
    ];
    const policy: DataAccessPolicy = {
      rows: BY_REGION.rows,
      columns: [{ column: "sueldo", class: "sensitive" }],
    };
    const { session } = source({ columns, rows });
    const result = await run(session, decide(policy, who({ region: values("norte") })));
    // The second row has a region that is not theirs in one of the two columns.
    expect(result.rows).toEqual([[1, null, "norte", null, "norte"]]);
    expect(result.columns.filter((column) => column.masked)).toHaveLength(2);
  });

  it("el tamaño del resultado se cuenta sobre lo que sale, no sobre lo que se leyó", async () => {
    const wide = "x".repeat(500);
    const columns: ColumnInfo[] = [
      { name: "id", type: "integer" },
      { name: "costo", type: "text" },
    ];
    const rows = Array.from({ length: 5 }, (_, n) => [n + 1, wide]);
    const { session } = source({ columns, rows });
    const result = await run(session, decide(CLASSES_ONLY_COST, who()), { maxResultBytes: 200 });
    expect(result.rows).toEqual([[1], [2], [3], [4], [5]]);
    expect(result.truncated).toBe(false);
    expect(result.stats.resultBytes).toBeLessThan(200);
  });
});

const CLASSES_ONLY_COST: DataAccessPolicy = {
  rows: [],
  columns: [{ column: "costo", class: "hidden" }],
};

describe("una política que no calza con el resultado no entrega nada", () => {
  it("falta una columna que la política nombra", async () => {
    const renamed = COLUMNS.map((column) =>
      column.name === "sueldo" ? { ...column, name: "pago" } : column,
    );
    for (const subject of [who(), who({}, true)]) {
      const { session, seen } = source({ columns: renamed });
      const error = await failure(run(session, decide(CLASSES, subject)));
      expect(error).toEqual({
        code: "conflict",
        details: {
          reason: "access_policy_not_applicable",
          problem: "column_missing",
          columns: ["sueldo"],
        },
      });
      expect(seen.batchesRead).toBe(0);
      expect(seen.closed).toBe(1);
    }
  });

  it("el nombre se busca exacto: otra forma de escribirlo es otra columna", async () => {
    const upper = COLUMNS.map((column) =>
      column.name === "region" ? { ...column, name: "Region" } : column,
    );
    const { session } = source({ columns: upper });
    const error = await failure(run(session, decide(BY_REGION, who({ region: ALL }))));
    expect(error.details).toMatchObject({ problem: "column_missing", columns: ["region"] });
  });

  it("la columna de una política de fila tiene un tipo que no se compara, también con el comodín", async () => {
    const cases: [DataAccessPolicy, ColumnInfo["type"]][] = [
      [BY_REGION, "integer"],
      [BY_REGION, "json"],
      [BY_BRANCH, "text"],
      [BY_BRANCH, "float"],
      [BY_BRANCH, "date"],
    ];
    for (const [policy, type] of cases) {
      const column = policy.rows[0]?.column ?? "";
      const columns = COLUMNS.map((c) => (c.name === column ? { ...c, type } : c));
      for (const subject of [
        who({ region: values("norte"), sucursales: values("10") }),
        who({ region: ALL, sucursales: ALL }),
      ]) {
        const { session, seen } = source({ columns, rows: [] });
        const error = await failure(run(session, decide(policy, subject)));
        expect(error.details).toEqual({
          reason: "access_policy_not_applicable",
          problem: "column_type",
          columns: [column],
        });
        expect(seen.batchesRead).toBe(0);
      }
    }
  });
});

describe("la puerta, sola", () => {
  it("dice si deja filas afuera y si hay algo que leer", () => {
    const filtered = openAccessGate(decide(BY_REGION, who({ region: values("norte") })), COLUMNS);
    expect(filtered).toMatchObject({ readsRows: true, filtersRows: true });
    const all = openAccessGate(decide(BY_REGION, who({ region: ALL })), COLUMNS);
    expect(all).toMatchObject({ readsRows: true, filtersRows: false });
    const none = openAccessGate(decide(BY_REGION, who()), COLUMNS);
    expect(none).toMatchObject({ readsRows: false, filtersRows: false });
    expect(none.admit([1, "norte", 10, "1", "1"])).toBeNull();
  });

  it("sin clases, la fila que pasa sale tal cual", () => {
    const gate = openAccessGate(decide(BY_REGION, who({ region: values("norte") })), COLUMNS);
    const row = [1, "norte", 10, "1", "1"];
    expect(gate.admit(row)).toBe(row);
    expect(gate.admit([2, "sur", 10, "1", "1"])).toBeNull();
  });

  it("una decisión que usa una columna que el resultado no trae no deja pasar nada, aunque no la exija", () => {
    // The decision always comes from `decideAccess`, which demands each column it names. The door
    // does not trust: if someone builds a decision by hand and forgets, a filter on a column that
    // is not there cannot be left unapplied.
    const bare = { masked: [], hidden: [], required: [], compared: [] };
    const forgetful: AccessDecision[] = [
      {
        ...bare,
        rows: { kind: "filtered", filters: [{ column: "zona", type: "text", values: ["norte"] }] },
      },
      { ...bare, rows: { kind: "all" }, masked: ["salario"] },
      { ...bare, rows: { kind: "all" }, hidden: ["margen"] },
    ];
    for (const decision of forgetful) {
      let thrown: unknown;
      try {
        openAccessGate(decision, COLUMNS);
      } catch (error) {
        thrown = error;
      }
      expect(isAppError(thrown) && thrown.details).toMatchObject({
        reason: "access_policy_not_applicable",
        problem: "column_missing",
      });
    }
    // The same with the type: a text filter on a column of numbers.
    let mistyped: unknown;
    try {
      openAccessGate(
        {
          ...bare,
          rows: {
            kind: "filtered",
            filters: [{ column: "sucursal", type: "text", values: ["10"] }],
          },
        },
        COLUMNS,
      );
    } catch (error) {
      mistyped = error;
    }
    expect(isAppError(mistyped) && mistyped.details).toMatchObject({
      problem: "column_type",
      columns: ["sucursal"],
    });
  });
});

describe("las columnas que el dataset guarda con otro nombre (ADR 0349)", () => {
  const long = "l".repeat(DATASET_COLUMN_NAME_MAX_LENGTH);
  const bare = { masked: [], hidden: [], required: [], compared: [] };
  const all = { kind: "all" } as const;
  const text = (name: string): ColumnInfo => ({ name, type: "text" });

  it("una columna sin nombre, o de solo espacios, se alcanza con el nombre de su posición", () => {
    for (const unnamed of ["", "   "]) {
      const gate = openAccessGate({ ...bare, rows: all, masked: ["column_2"] }, [
        text("id"),
        text(unnamed),
      ]);
      expect(gate.admit(["1", "secreto"])).toEqual(["1", null]);
      expect(gate.columns[1]).toMatchObject({ name: unnamed, masked: true });
    }
  });

  it("un nombre de más de 300 caracteres se alcanza cortado, sin partir un par", () => {
    for (const [source, stored] of [
      [`${long}resto`, long],
      [`${long.slice(1)}😀`, long.slice(1)],
    ] as const) {
      const gate = openAccessGate({ ...bare, rows: all, hidden: [stored] }, [
        text("id"),
        text(source),
      ]);
      expect(gate.columns.map((column) => column.name)).toEqual(["id"]);
      expect(gate.admit(["1", "secreto"])).toEqual(["1"]);
    }
  });

  it("dos columnas que responden al mismo nombre se protegen las dos", () => {
    const columns = [text("column_2"), text(""), text(`${long}a`), text(`${long}b`)];
    const gate = openAccessGate({ ...bare, rows: all, masked: ["column_2", long] }, columns);
    expect(gate.admit(["a", "b", "c", "d"])).toEqual([null, null, null, null]);
  });

  it("una política por el nombre exacto de la fuente sigue protegiendo la misma columna", () => {
    const gate = openAccessGate({ ...bare, rows: all, masked: ["  "] }, [text("id"), text("  ")]);
    expect(gate.admit(["1", "secreto"])).toEqual(["1", null]);
  });

  it("un filtro de filas también llega a la columna sin nombre", () => {
    const gate = openAccessGate(
      {
        ...bare,
        rows: {
          kind: "filtered",
          filters: [{ column: "column_1", type: "text", values: ["norte"] }],
        },
      },
      [text(""), text("monto")],
    );
    expect(gate.admit(["norte", "1"])).toEqual(["norte", "1"]);
    expect(gate.admit(["sur", "1"])).toBeNull();
  });

  it("la columna sin nombre que se corre de lugar sale con el que dice su posición en la fuente", () => {
    const gate = openAccessGate({ ...bare, rows: all, hidden: ["column_1"] }, [
      text(""),
      text("region"),
      text(""),
    ]);
    expect(gate.columns.map((column) => column.name)).toEqual(["region", "column_3"]);
    expect(gate.admit(["x", "norte", "y"])).toEqual(["norte", "y"]);
  });

  it("si en esa posición ya no hay una columna sin nombre, no se entrega nada", () => {
    expect(() =>
      openAccessGate({ ...bare, rows: all, masked: ["column_2"] }, [text("id"), text("total")]),
    ).toThrow("cannot be applied");
  });

  it("a name that says a place holds only for the result it was confirmed for", () => {
    const decision = {
      ...bare,
      rows: all,
      masked: ["column_2"],
      positional: [{ column: "column_2", among: ["id", "column_2"] }],
    };
    const gate = openAccessGate(decision, [text("id"), text("")]);
    expect(gate.admit(["1", "secret"])).toEqual(["1", null]);
    // One more column, one less, another name and another order: another may be in the place.
    for (const columns of [
      [text("id"), text(""), text("")],
      [text("new"), text("")],
      [text(""), text("")],
    ]) {
      expect(() => openAccessGate(decision, columns)).toThrow(
        expect.objectContaining({
          code: "conflict",
          details: {
            reason: "access_policy_not_applicable",
            problem: "column_unconfirmed",
            columns: ["column_2"],
          },
        }),
      );
    }
  });

  it("what nobody has confirmed is cut without needing to know what the result brings", () => {
    const positional = [
      { column: "column_1", among: ["column_1", "column_2"] },
      { column: "column_2", among: null },
    ];
    expect(() => assertConfirmedColumns({ positional })).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ problem: "column_unconfirmed", columns: ["column_2"] }),
      }),
    );
    expect(() => assertConfirmedColumns({ positional: positional.slice(0, 1) })).not.toThrow();
    expect(() => assertConfirmedColumns({}, [text("id")])).not.toThrow();
  });
});
