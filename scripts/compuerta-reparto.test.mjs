// The pieces of the split of the test gate (ADR 0301). The gate in parts, from start to end, is
// tested in `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { assign, createSplit, joinSlices } from "./compuerta/reparto.mjs";

let folder;
before(() => {
  folder = mkdtempSync(join(tmpdir(), "compuerta-reparto-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

const REVISIONS = { main: "a", punta: "b" };
const units = [
  { clave: "large", peso: 50 },
  { clave: "x", peso: 10 },
  { clave: "y", peso: 10 },
  { clave: "z", peso: 30 },
];
const empty = () => "nothing";
const withRuns = (ran) =>
  units.map((u) => ({
    ...u,
    correr: async () => {
      ran.push(u.clave);
      return { from: u.clave };
    },
  }));

describe("how the work is handed out", () => {
  it("the heaviest goes first and the load is even, also from one phase to the next", () => {
    const loads = [0, 0];
    assert.deepEqual(assign(units, loads), [0, 1, 1, 1]);
    assert.deepEqual(loads, [50, 50]);
    assign([{ clave: "a", peso: 5 }], loads);
    assert.deepEqual(assign([{ clave: "b", peso: 1 }], loads), [1]);
  });

  it("each unit runs in exactly one part, and joining returns them in order", async () => {
    const target = join(folder, "all");
    const ran = [];
    for (const k of [1, 2, 3]) {
      const split = createSplit({ parte: `${k}/3`, "dejar-en": target }, REVISIONS);
      assert.equal(split.isPart, true);
      await split.run("P", withRuns(ran), { maximo: 1, empty });
    }
    assert.deepEqual(ran.sort(), units.map((u) => u.clave).sort());
    const joined = createSplit({ juntar: target }, REVISIONS);
    assert.equal(joined.slices, 3);
    const read = await joined.run("P", withRuns(ran), { maximo: 1, empty });
    assert.deepEqual(
      read.map((r) => r.from),
      units.map((u) => u.clave),
    );
    assert.equal(ran.length, units.length, "joining ran something again");
  });

  it("without parts, everything runs here", async () => {
    const ran = [];
    const split = createSplit({}, REVISIONS);
    assert.deepEqual([split.isPart, split.slices], [false, 1]);
    await split.run("P", withRuns(ran), { maximo: 2, empty });
    assert.equal(ran.length, units.length);
  });
});

describe("what a part leaves", () => {
  it("sets and output files travel", async () => {
    const output = join(folder, "run.salida.txt");
    writeFileSync(output, "what it said");
    const target = join(folder, "files");
    const part = createSplit({ parte: "1/1", "dejar-en": target }, REVISIONS);
    const unit = {
      clave: "packages/one",
      peso: 1,
      correr: async () => ({ ids: new Set(["t"]), salidas: [output] }),
    };
    await part.run("P", [unit], { maximo: 1, empty });
    rmSync(output);
    const [read] = await createSplit({ juntar: target }, REVISIONS).run("P", [unit], {});
    assert.ok(read.ids.has("t"));
    assert.equal(readFileSync(read.salidas[0], "utf8"), "what it said");
    assert.ok(existsSync(read.salidas[0]));
  });

  it("a missing result, or one from other revisions, is an error", async () => {
    const target = join(folder, "missing");
    const part = createSplit({ parte: "1/2", "dejar-en": target }, REVISIONS);
    await part.run("P", withRuns([]), { maximo: 1, empty });
    const join1 = createSplit({ juntar: target }, REVISIONS);
    await assert.rejects(join1.run("P", withRuns([]), {}), /Ninguna parte dejó el resultado de x/);
    const other = createSplit({ juntar: target }, { main: "a", punta: "other" });
    await assert.rejects(other.run("P", [units[0]], {}), /es de otra corrida/);
    assert.throws(() => createSplit({ juntar: join(folder, "none") }, REVISIONS), /No hay partes/);
  });

  it("the options that do not go together are an error", () => {
    for (const parte of ["0/3", "4/3", "x", "1"]) {
      assert.throws(() => createSplit({ parte, "dejar-en": folder }, REVISIONS), /k\/n/);
    }
    assert.throws(() => createSplit({ parte: "1/2" }, REVISIONS), /van siempre juntos/);
    assert.throws(() => createSplit({ "dejar-en": folder }, REVISIONS), /van siempre juntos/);
    assert.throws(
      () => createSplit({ parte: "1/2", "dejar-en": folder, juntar: folder }, REVISIONS),
      /no van juntos/,
    );
  });
});

describe("a package cut in slices reads as one", () => {
  const run = (extra) => ({
    pruebas: [],
    archivosFallidos: [],
    apagadas: [],
    salidas: [],
    problema: null,
    ...extra,
  });

  it("adds what each slice ran", () => {
    const joined = joinSlices([run({ pruebas: ["a"] }), run({ pruebas: ["b"], salidas: ["s"] })]);
    assert.deepEqual(joined, run({ pruebas: ["a", "b"], salidas: ["s"] }));
  });

  it("the problem of one slice is a problem of the package", () => {
    const joined = joinSlices([
      run({ pruebas: ["a"] }),
      run({ problema: "it died", sinInforme: true }),
      run({ noTermino: { paquete: "p" } }),
    ]);
    assert.equal(joined.problema, "it died");
    assert.equal(joined.sinInforme, true);
    assert.deepEqual(joined.noTermino, { paquete: "p" });
  });
});
