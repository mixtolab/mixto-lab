/** The files folder, the paged service and the configuration: what does not ask for a database. */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiService, listen } from "./api-service";
import { resolveConfig, SCHEMA_VERSION } from "./config";
import { parseConfigDocument } from "./config-document";
import { csvLine, writeCsv } from "./csv-sink";
import { MANIFEST_FILE } from "./folder";
import { parseManifest } from "./generate";
import { writeJson } from "./json-sink";
import { runInMemory, SHORT_CONFIG, TEST_CONFIG } from "./testing/run";
import { writeXlsx } from "./xlsx-sink";

let work: string;
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "mixto-referencia-"));
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

describe("archivos", () => {
  it("un nulo es un campo vacío, un texto vacío va entre comillas y los espacios se guardan", () => {
    expect(csvLine([null, "", " a ", 'b"c', "d,e", "f\ng", true, 7])).toBe(
      ',""," a ","b""c","d,e","f\ng",true,7\n',
    );
  });

  it("no escribe sobre una carpeta con contenido y no deja nada a medias", async () => {
    const target = join(work, "ocupada");
    await writeCsv(SHORT_CONFIG, target);
    await writeFile(join(target, "ajeno.txt"), "no tocar");
    await expect(writeCsv(SHORT_CONFIG, target)).rejects.toThrow("ya tiene contenido");
    expect(await readFile(join(target, "ajeno.txt"), "utf8")).toBe("no tocar");
    expect((await readdir(work)).filter((name) => name.includes(".parcial-"))).toEqual([]);
  });

  it("de dos corridas a la misma carpeta, una la toma entera y la otra falla sin dejar restos", async () => {
    const target = join(work, "disputada");
    // Both pass the first look: neither goes on until the other is also generating.
    let waiting = 0;
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrive = async (): Promise<void> => {
      waiting += 1;
      if (waiting === 2) release();
      await both;
    };
    const results = await Promise.allSettled(
      ["uno", "dos"].map((seed) =>
        writeCsv({ ...SHORT_CONFIG, seed }, target, { onStart: arrive }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = results.find((r) => r.status === "fulfilled");
    const stored = parseManifest(await readFile(join(target, MANIFEST_FILE), "utf8"));
    expect(stored).toEqual(winner?.status === "fulfilled" ? winner.value : null);
    const loser = results.find((r) => r.status === "rejected");
    expect(String(loser?.status === "rejected" ? loser.reason : "")).toContain(
      "ya tiene contenido",
    );
    expect((await readdir(work)).filter((name) => name.includes(".parcial-"))).toEqual([]);
  });
});

describe("servicio por páginas", () => {
  const TOKEN = "ficha-inventada-de-prueba";
  const get = (path: string, token = TOKEN, method = "GET") =>
    new Request(`http://servicio.invalid${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });

  it("entrega por páginas todas las filas de una tabla, una vez cada una", async () => {
    const service = await createApiService(SHORT_CONFIG, { token: TOKEN });
    const expected = (await runInMemory(SHORT_CONFIG)).records("trafico");
    const received: unknown[] = [];
    for (let page = 1; ; page += 1) {
      const body = (await service
        .handle(get(`/v1/tablas/trafico?page=${page}&limit=997`))
        .json()) as {
        datos: unknown[];
        total: number;
      };
      expect(body.total).toBe(expected.length);
      if (body.datos.length === 0) break;
      received.push(...body.datos);
    }
    expect(received).toEqual(expected);
  });

  it("pide la ficha, es de solo lectura y rechaza lo que no sirve", async () => {
    const service = await createApiService(SHORT_CONFIG, { token: TOKEN });
    const status = (request: Request) => service.handle(request).status;
    expect(status(get("/v1"))).toBe(200);
    expect(status(get("/v1/tablas/trafico", "otra"))).toBe(401);
    expect(status(new Request("http://servicio.invalid/"))).toBe(401);
    expect(status(get("/v1/tablas/trafico", TOKEN, "POST"))).toBe(405);
    expect(status(get("/v1/tablas/clientes"))).toBe(404);
    expect(status(get("/v1/trafico"))).toBe(404);
    expect(status(get("/tablas/trafico"))).toBe(404);
    expect(status(get("/v1/tablas/trafico?limit=10001"))).toBe(400);
    expect(status(get("/v1/tablas/trafico?page=0"))).toBe(400);
  });

  it("no guarda en memoria más filas que su tope, y no parte sin ficha", async () => {
    await expect(createApiService(SHORT_CONFIG, { token: TOKEN, maxRows: 100 })).rejects.toThrow(
      "pasan de 100 filas",
    );
    await expect(createApiService(SHORT_CONFIG, { token: "" })).rejects.toThrow(
      "no puede ir vacía",
    );
  });

  it("sirve por HTTP solo en este equipo", async () => {
    const service = await createApiService(SHORT_CONFIG, { token: TOKEN });
    // Port 0 is chosen by the system.
    const server = await listen(service, 0);
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("sin dirección");
      expect(address.address).toBe("127.0.0.1");
      const response = await fetch(
        `http://127.0.0.1:${address.port}/v1/tablas/presupuestos?limit=2`,
        {
          headers: { authorization: `Bearer ${TOKEN}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      const body = (await response.json()) as { datos: unknown[] };
      expect([response.status, body.datos.length]).toEqual([200, 2]);
    } finally {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    }
  });
});

describe("configuración", () => {
  const document = { schemaVersion: SCHEMA_VERSION, ...TEST_CONFIG, size: "chico" };

  it("lee el documento y entiende un tamaño por su nombre", () => {
    expect(parseConfigDocument(JSON.stringify(document))).toEqual(TEST_CONFIG);
  });

  it.each([
    [{ ...document, schemaVersion: 2 }, "Versión de configuración no conocida: 2"],
    [{ ...document, semilla: "x" }, "Claves que no existen: semilla"],
    [{ ...document, size: "enorme" }, '"enorme" no es un tamaño'],
    [{ ...document, clock: undefined }, "clock: falta"],
  ])("rechaza un documento que no sirve", (value, message) => {
    expect(() => parseConfigDocument(JSON.stringify(value))).toThrow(message);
  });

  it.each([
    [{ seed: "" }, "seed"],
    [{ from: "2022-02-30" }, "Fecha no válida"],
    [{ cutoff: "2026-11-01 10:00" }, "Instante no válido"],
    [{ cutoff: "2022-11-05T00:00:00Z" }, "los días de historia"],
    [{ cutoff: "2050-01-01T00:00:00Z" }, "los días de historia"],
    [{ currencyDecimals: 4 }, "currencyDecimals"],
    [{ size: { ...TEST_CONFIG.size, stores: 9 } }, "size.stores"],
    [
      {
        clock: {
          offsetMinutes: 0,
          daylight: {
            offsetMinutes: 60,
            starts: { month: 3, week: -1, weekday: 6, hour: 0 },
            ends: { month: 10, week: -1, weekday: 6, hour: 3 },
          },
        },
      },
      "starts.hour",
    ],
  ] as const)("rechaza %j", (change, message) => {
    expect(() => resolveConfig({ ...TEST_CONFIG, ...change })).toThrow(message);
  });

  it("los decimales de la moneda cambian cómo se escriben los importes", async () => {
    const { records } = await runInMemory({ ...SHORT_CONFIG, currencyDecimals: 0 });
    expect(records("venta_lineas").every((l) => /^-?\d+$/.test(String(l.importe_neto)))).toBe(true);
  });
});

describe("JSON y Excel", () => {
  it("escriben un archivo por tabla pedida, con el manifiesto de toda la corrida", async () => {
    const tables = ["monedas", "tipos_cambio"] as const;
    const json = join(work, "json");
    const books = join(work, "libros");
    const manifest = await writeJson(SHORT_CONFIG, json, { tables });
    expect(await writeXlsx(SHORT_CONFIG, books, { tables })).toEqual(manifest);
    expect((await readdir(json)).sort()).toEqual([
      MANIFEST_FILE,
      "monedas.ndjson",
      "monedas.schema.json",
      "tipos_cambio.ndjson",
      "tipos_cambio.schema.json",
    ]);
    expect((await readdir(books)).sort()).toEqual([
      MANIFEST_FILE,
      "monedas.xlsx",
      "tipos_cambio.xlsx",
    ]);
    const lines = (await readFile(join(json, "tipos_cambio.ndjson"), "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(manifest.tables.tipos_cambio.rows);
    expect(Object.keys(JSON.parse(lines[0] ?? "{}"))).toEqual(["fecha", "moneda", "por_unidad"]);
  });

  it("el JSON trae las mismas filas y valores de la venta en el exterior", async () => {
    const tables = ["sucursales_exterior", "tipos_cambio", "pedidos_exterior"] as const;
    const folder = join(work, "json-exterior");
    await writeJson(SHORT_CONFIG, folder, { tables });
    const { records } = await runInMemory(SHORT_CONFIG);
    for (const table of tables) {
      const lines = (await readFile(join(folder, `${table}.ndjson`), "utf8")).trimEnd().split("\n");
      expect(
        lines.map((line) => JSON.parse(line)),
        table,
      ).toEqual(records(table));
    }
  });

  it("dos corridas escriben los mismos libros, byte a byte", async () => {
    const tables = ["sucursales_exterior"] as const;
    const [one, two] = [join(work, "libro-uno"), join(work, "libro-dos")];
    // The zip keeps the time of each part: with the clock time, the bytes would change from one day
    // to another.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 1) });
    try {
      await writeXlsx(SHORT_CONFIG, one, { tables });
      vi.setSystemTime(new Date(2026, 0, 2));
      await writeXlsx(SHORT_CONFIG, two, { tables });
    } finally {
      vi.useRealTimers();
    }
    const bytes = (folder: string) => readFile(join(folder, "sucursales_exterior.xlsx"));
    expect(await bytes(two)).toEqual(await bytes(one));
  });
});
