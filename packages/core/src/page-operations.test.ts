import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STRUCTURE_PROBLEM_REASONS } from "./documents-problems";
import { seededRandom } from "./formula/random-formulas";
import {
  PAGE_MAX_BYTES,
  PAGE_MAX_LEVELS,
  PAGE_PROBLEM_REASONS,
  type Page,
  type PageWidget,
  pageDocument,
  validatePage,
} from "./page-document";
import {
  applyPageChange,
  diffPages,
  PAGE_CHANGE_MAX_BYTES,
  PAGE_CHANGE_MAX_WIDGETS,
  PAGE_CHANGE_PROBLEM_SCOPES,
  PAGE_DIFF_WIDGET_MAX_OPERATIONS,
  PAGE_HEADER_KEYS,
  PAGE_NAMED_MAPS,
  PAGE_OPERATION_KINDS,
  PAGE_OPERATION_PROBLEM_REASONS,
  PAGE_PATH_NOT_ALLOWED_CAUSES,
  type PageChange,
  type PageChangeProblem,
  type PageOperation,
  type PageOperationKind,
  pageChangeJsonSchema,
  sameJson,
} from "./page-operations";

const fixturePath = (name: string): string =>
  fileURLToPath(new URL(`../fixtures/page/${name}.json`, import.meta.url));

function load(name: string): Page {
  const raw: unknown = JSON.parse(readFileSync(fixturePath(name), "utf8"));
  const validation = validatePage(raw);
  if (!validation.ok) throw new Error(`el ejemplo ${name} no valida`);
  return validation.page;
}

/**
 * Freezes the whole value: if applying a change touched what it receives, the test fails with an
 * error.
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** As it really travels between the screen and the server: written as JSON and read back. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("falta un valor en la prueba");
  return value;
}

const five = deepFreeze(load("v1-five-widgets"));
const allParts = deepFreeze(load("v1-all-parts"));
const empty = deepFreeze(load("v1-empty"));
const measured = deepFreeze(load("v8-page-measures"));

const change = (...operations: PageOperation[]): PageChange => ({ operations });

/** Applies a change that has to get in, and checks the way there, back and there again. */
function accepted(page: Page, input: unknown): { page: Page; inverse: PageChange } {
  const result = applyPageChange(page, deepFreeze(input));
  if (!result.ok) throw new Error(`se rechazó: ${JSON.stringify(result.problems)}`);
  // Nothing of what comes out is lost on writing it as JSON, and the inverse holds after the trip.
  expect(sameJson(wire(result.page), result.page)).toBe(true);
  expect(sameJson(wire(result.inverse), result.inverse)).toBe(true);
  const back = applyPageChange(wire(result.page), wire(result.inverse));
  if (!back.ok) throw new Error(`la inversa se rechazó: ${JSON.stringify(back.problems)}`);
  expect(sameJson(back.page, page)).toBe(true);
  const again = applyPageChange(back.page, back.inverse);
  if (!again.ok) throw new Error(`rehacer se rechazó: ${JSON.stringify(again.problems)}`);
  expect(sameJson(again.page, result.page)).toBe(true);
  return { page: result.page, inverse: result.inverse };
}

function rejected(page: Page, input: unknown): readonly PageChangeProblem[] {
  const result = applyPageChange(page, deepFreeze(input));
  if (result.ok) throw new Error("se aceptó un cambio que no debía entrar");
  expect(result.problems.length).toBeGreaterThan(0);
  return result.problems;
}

const widget = (page: Page, id: string): PageWidget =>
  must(page.widgets.find((candidate) => candidate.id === id));

const ids = (page: Page): string[] => page.widgets.map((candidate) => candidate.id);

/** The first free row of the root, in the three screen sizes. */
function freeRow(page: Page): number {
  let row = 0;
  for (const candidate of page.widgets) {
    for (const box of [candidate.layout.phone, candidate.layout.tablet, candidate.layout.desktop]) {
      row = Math.max(row, box.y + box.h);
    }
  }
  return row;
}

/** A copy of a widget with another `id`, in a free row of the root. */
function copyOf(page: Page, source: PageWidget, id: string, row = freeRow(page)): PageWidget {
  const box = { x: 0, y: row, w: 4, h: 2 };
  return { ...source, id, layout: { phone: box, tablet: box, desktop: box } };
}

describe("las operaciones, cada una con su inversa", () => {
  it("cada mapa con nombre de la raíz tiene sus tres operaciones", () => {
    const kinds: readonly string[] = PAGE_OPERATION_KINDS;
    for (const kind of Object.keys(PAGE_NAMED_MAPS)) {
      for (const verb of ["add", "set", "remove"]) expect(kinds).toContain(`${kind}.${verb}`);
    }
    expect(PAGE_OPERATION_KINDS).toHaveLength(19);
  });

  it("page.set crea y reemplaza, y page.unset saca", () => {
    const set = accepted(five, change({ op: "page.set", path: "/title", value: "Ventas del mes" }));
    expect(set.page.title).toBe("Ventas del mes");
    expect(set.inverse).toEqual(change({ op: "page.set", path: "/title", value: "Ventas" }));

    const created = accepted(
      five,
      change({ op: "page.set", path: "/description", value: "Datos inventados" }),
    );
    expect(created.page.description).toBe("Datos inventados");
    expect(created.inverse).toEqual(change({ op: "page.unset", path: "/description" }));

    const unset = accepted(created.page, change({ op: "page.unset", path: "/description" }));
    expect(unset.page.description).toBeUndefined();
    expect(unset.inverse).toEqual(
      change({ op: "page.set", path: "/description", value: "Datos inventados" }),
    );
  });

  it("page.set baja por la cabecera sin crear partes intermedias", () => {
    const problems = rejected(
      five,
      change({ op: "page.set", path: "/settings/maxWidth", value: "wide" }),
    );
    expect(problems).toEqual([
      {
        scope: "operation",
        operation: 0,
        path: "/path",
        reason: "path_not_found",
        params: { missing: "/settings" },
      },
    ]);
    const whole = accepted(
      five,
      change(
        { op: "page.set", path: "/settings", value: {} },
        { op: "page.set", path: "/settings/maxWidth", value: "wide" },
      ),
    );
    expect(whole.page.settings).toEqual({ maxWidth: "wide" });
    expect(whole.inverse).toEqual(
      change(
        { op: "page.unset", path: "/settings/maxWidth" },
        { op: "page.unset", path: "/settings" },
      ),
    );
  });

  it("dataset y variable: agregar, cambiar y quitar", () => {
    const id = "0195f3a0-7c1e-7a10-8b2c-4d5e6f708199";
    const added = accepted(five, change({ op: "dataset.add", name: "metas", value: { id } }));
    expect(added.page.datasets.metas).toEqual({ id });
    expect(added.inverse).toEqual(change({ op: "dataset.remove", name: "metas" }));

    const other = "0195f3a0-7c1e-7a10-8b2c-4d5e6f70819a";
    const set = accepted(
      added.page,
      change({ op: "dataset.set", name: "metas", value: { id: other } }),
    );
    expect(set.inverse).toEqual(change({ op: "dataset.set", name: "metas", value: { id } }));

    const removed = accepted(set.page, change({ op: "dataset.remove", name: "metas" }));
    expect(removed.page.datasets.metas).toBeUndefined();
    expect(removed.inverse).toEqual(
      change({ op: "dataset.add", name: "metas", value: { id: other } }),
    );

    const variable = { type: "text", default: null };
    const withVariable = accepted(
      five,
      change({ op: "variable.add", name: "busqueda", value: variable }),
    );
    const changed = accepted(
      withVariable.page,
      change({ op: "variable.set", name: "busqueda", value: { type: "text", default: "norte" } }),
    );
    expect(changed.inverse).toEqual(
      change({ op: "variable.set", name: "busqueda", value: variable }),
    );
    const gone = accepted(changed.page, change({ op: "variable.remove", name: "busqueda" }));
    expect(sameJson(gone.page, five)).toBe(true);
  });

  it("widget.add y widget.remove guardan el lugar en la lista", () => {
    const added = accepted(
      five,
      change({ op: "widget.add", widget: copyOf(five, widget(five, "w1"), "w9"), before: "w3" }),
    );
    expect(ids(added.page)).toEqual(["w1", "w2", "w9", "w3", "w4", "w5"]);
    expect(added.inverse).toEqual(change({ op: "widget.remove", id: "w9" }));

    const removed = accepted(added.page, change({ op: "widget.remove", id: "w9" }));
    expect(ids(removed.page)).toEqual(ids(five));
    expect(removed.inverse.operations).toMatchObject([{ op: "widget.add", before: "w3" }]);

    const last = accepted(five, change({ op: "widget.remove", id: "w5" }));
    expect(last.inverse.operations).toMatchObject([{ op: "widget.add", before: null }]);
  });

  it("widget.reorder cambia el orden y vuelve", () => {
    const moved = accepted(five, change({ op: "widget.reorder", id: "w5", before: "w1" }));
    expect(ids(moved.page)).toEqual(["w5", "w1", "w2", "w3", "w4"]);
    expect(moved.inverse).toEqual(change({ op: "widget.reorder", id: "w5", before: null }));

    const end = accepted(five, change({ op: "widget.reorder", id: "w2", before: null }));
    expect(ids(end.page)).toEqual(["w1", "w3", "w4", "w5", "w2"]);
    expect(end.inverse).toEqual(change({ op: "widget.reorder", id: "w2", before: "w3" }));

    const same = accepted(five, change({ op: "widget.reorder", id: "w2", before: "w2" }));
    expect(ids(same.page)).toEqual(ids(five));
  });

  it("widget.set y widget.unset por ruta, también dentro de una lista", () => {
    const title = accepted(
      five,
      change({ op: "widget.set", id: "w1", path: "/title", value: "Venta" }),
    );
    expect(widget(title.page, "w1").title).toBe("Venta");
    expect(title.inverse).toEqual(
      change({ op: "widget.set", id: "w1", path: "/title", value: "Venta neta" }),
    );

    const noTitle = accepted(five, change({ op: "widget.unset", id: "w1", path: "/title" }));
    expect(widget(noTitle.page, "w1").title).toBeUndefined();
    expect(noTitle.inverse).toEqual(
      change({ op: "widget.set", id: "w1", path: "/title", value: "Venta neta" }),
    );

    const option = accepted(
      five,
      change(
        { op: "widget.set", id: "w1", path: "/options/columnas", value: [{ a: 1 }, { a: 2 }] },
        { op: "widget.set", id: "w1", path: "/options/columnas/1/a", value: 3 },
      ),
    );
    expect(widget(option.page, "w1").options.columnas).toEqual([{ a: 1 }, { a: 3 }]);
    expect(option.inverse).toEqual(
      change(
        { op: "widget.set", id: "w1", path: "/options/columnas/1/a", value: 2 },
        { op: "widget.unset", id: "w1", path: "/options/columnas" },
      ),
    );
  });

  it("una clave con `/` o `~` se nombra con su escape", () => {
    // An option cannot be named that way, and the rejection shows that the escape was read: the key
    // that reached the page is `a/b~c`, not the path text.
    const problems = rejected(
      five,
      change(
        { op: "widget.set", id: "w1", path: "/options/mapa", value: {} },
        { op: "widget.set", id: "w1", path: "/options/mapa/a~1b~0c", value: 1 },
      ),
    );
    expect(problems).toMatchObject([
      {
        scope: "page",
        operation: null,
        path: "/widgets/0/options/mapa/a~1b~0c",
        reason: "bad_name",
        widget: "w1",
      },
    ]);
  });
});

describe("un cambio entra completo o no entra", () => {
  const first = widget(five, "w1").layout;
  const second = widget(five, "w2").layout;

  it("intercambiar dos widgets pasa por un cruce y entra", () => {
    const swapped = accepted(
      five,
      change(
        { op: "widget.set", id: "w1", path: "/layout", value: second },
        { op: "widget.set", id: "w2", path: "/layout", value: first },
      ),
    );
    expect(widget(swapped.page, "w1").layout).toEqual(second);
    expect(widget(swapped.page, "w2").layout).toEqual(first);
  });

  it("la mitad del intercambio se rechaza con el problema de la página y el `id`", () => {
    const problems = rejected(
      five,
      change({ op: "widget.set", id: "w1", path: "/layout", value: second }),
    );
    expect(problems.every((found) => found.scope === "page" && found.operation === null)).toBe(
      true,
    );
    expect(problems.map((found) => found.reason)).toContain("overlap");
    expect(problems.some((found) => found.widget === "w1" || found.widget === "w2")).toBe(true);
  });

  it("quitar una variable y sus usos entra junto, y sola no", () => {
    const alone = rejected(five, change({ op: "variable.remove", name: "periodo" }));
    expect(alone.map((found) => found.reason)).toContain("unknown_variable");

    const uses: PageOperation[] = five.widgets.flatMap((candidate) =>
      Object.entries(candidate.data?.params ?? {})
        .filter(([, value]) => value.kind === "variable" && value.name === "periodo")
        .map(([name]) => ({
          op: "widget.set" as const,
          id: candidate.id,
          path: `/data/params/${name}`,
          value: { kind: "value", value: null },
        })),
    );
    expect(uses.length).toBeGreaterThan(0);
    const together = accepted(five, change({ op: "variable.remove", name: "periodo" }, ...uses));
    expect(together.page.variables.periodo).toBeUndefined();
  });

  it("si una operación falla, las anteriores no quedan", () => {
    const problems = rejected(
      five,
      change(
        { op: "page.set", path: "/title", value: "Otro" },
        { op: "widget.remove", id: "no_existe" },
      ),
    );
    expect(problems).toEqual([
      {
        scope: "operation",
        operation: 1,
        path: "/id",
        reason: "not_found",
        params: { kind: "widget", name: "no_existe" },
      },
    ]);
    expect(five.title).toBe("Ventas");
  });

  it("una lista vacía vale y no cambia nada", () => {
    const same = accepted(five, { operations: [] });
    expect(sameJson(same.page, five)).toBe(true);
    expect(same.inverse).toEqual({ operations: [] });
  });
});

describe("los rechazos dicen qué operación y por qué", () => {
  const one = (input: unknown): PageChangeProblem => must(rejected(five, input)[0]);

  it("una operación que no existe", () => {
    expect(one({ operations: [{ op: "widget.rename", id: "w1" }] })).toEqual({
      scope: "operation",
      operation: 0,
      path: "/op",
      reason: "unknown_operation",
      params: { op: "widget.rename" },
    });
    expect(one({ operations: [{ id: "w1" }] })).toMatchObject({ path: "/op", reason: "required" });
    expect(one({ operations: ["widget.remove"] })).toMatchObject({ reason: "not_an_object" });
  });

  it("lo que ya existe y lo que no existe", () => {
    const w1 = widget(five, "w1");
    expect(one(change({ op: "widget.add", widget: w1, before: null }))).toEqual({
      scope: "operation",
      operation: 0,
      path: "/widget/id",
      reason: "already_exists",
      params: { kind: "widget", name: "w1" },
    });
    expect(one(change({ op: "widget.add", widget: copyOf(five, w1, "w9"), before: "w8" }))).toEqual(
      {
        scope: "operation",
        operation: 0,
        path: "/before",
        reason: "not_found",
        params: { kind: "widget", name: "w8" },
      },
    );
    expect(one(change({ op: "widget.reorder", id: "w1", before: "w8" }))).toMatchObject({
      path: "/before",
      reason: "not_found",
    });
    expect(one(change({ op: "widget.set", id: "w8", path: "/title", value: "x" }))).toMatchObject({
      path: "/id",
      reason: "not_found",
    });
    expect(
      one(change({ op: "variable.add", name: "periodo", value: { type: "text", default: null } })),
    ).toEqual({
      scope: "operation",
      operation: 0,
      path: "/name",
      reason: "already_exists",
      params: { kind: "variable", name: "periodo" },
    });
    expect(one(change({ op: "variable.remove", name: "otra" }))).toMatchObject({
      reason: "not_found",
      params: { kind: "variable", name: "otra" },
    });
    expect(one(change({ op: "dataset.set", name: "otro", value: {} }))).toMatchObject({
      reason: "not_found",
      params: { kind: "dataset", name: "otro" },
    });
  });

  it("una ruta que no se puede seguir", () => {
    expect(
      one(change({ op: "widget.set", id: "w1", path: "/data/extra/totals/shape", value: {} })),
    ).toEqual({
      scope: "operation",
      operation: 0,
      path: "/path",
      reason: "path_not_found",
      params: { missing: "/data/extra" },
    });
    expect(one(change({ op: "widget.unset", id: "w1", path: "/visibleWhen" }))).toMatchObject({
      reason: "path_not_found",
      params: { missing: "/visibleWhen" },
    });
    expect(
      one(change({ op: "widget.set", id: "w1", path: "/data/slots/value/5", value: "x" })),
    ).toMatchObject({ reason: "path_not_found", params: { missing: "/data/slots/value/5" } });
    expect(
      one(change({ op: "widget.set", id: "w1", path: "/title/largo", value: 1 })),
    ).toMatchObject({ reason: "path_not_found", params: { missing: "/title/largo" } });
    // The place after the last of a list does not exist: one does not add there.
    expect(widget(five, "w1").data?.slots.value).toHaveLength(1);
    expect(
      one(change({ op: "widget.set", id: "w1", path: "/data/slots/value/1", value: "x" })),
    ).toMatchObject({ reason: "path_not_found", params: { missing: "/data/slots/value/1" } });
    expect(one(change({ op: "widget.set", id: "w1", path: "title", value: "x" }))).toEqual({
      scope: "operation",
      operation: 0,
      path: "/path",
      reason: "bad_format",
      params: { format: "json_pointer" },
    });
    expect(one(change({ op: "widget.set", id: "w1", path: "/a~2", value: "x" }))).toMatchObject({
      reason: "bad_format",
    });
  });

  it("una ruta que no se cambia así dice con qué operación sí", () => {
    const cause = (op: PageOperation) => one(change(op)).params;
    expect(one(change({ op: "widget.set", id: "w1", path: "/id", value: "w9" }))).toEqual({
      scope: "operation",
      operation: 0,
      path: "/path",
      reason: "path_not_allowed",
      params: { cause: "identity" },
    });
    expect(cause({ op: "widget.set", id: "w1", path: "", value: {} })).toEqual({ cause: "root" });
    expect(cause({ op: "page.unset", path: "" })).toEqual({ cause: "root" });
    expect(cause({ op: "page.set", path: "/widgets/0/title", value: "x" })).toEqual({
      cause: "other_operation",
      use: "widget.set",
    });
    expect(cause({ op: "page.set", path: "/variables/periodo", value: {} })).toEqual({
      cause: "other_operation",
      use: "variable.set",
    });
    expect(cause({ op: "page.set", path: "/models", value: {} })).toEqual({
      cause: "other_operation",
      use: "model.set",
    });
    expect(cause({ op: "page.unset", path: "/datasets" })).toEqual({
      cause: "other_operation",
      use: "dataset.set",
    });
    expect(cause({ op: "page.set", path: "/schemaVersion", value: 9 })).toEqual({
      cause: "reserved",
    });
    expect(cause({ op: "widget.unset", id: "w1", path: "/data/slots/value/0" })).toEqual({
      cause: "list_item",
    });
  });

  it("los problemas de forma salen todos, cada uno con su operación", () => {
    const problems = rejected(five, {
      operations: [
        { op: "page.set", path: "/title" },
        { op: "widget.remove", id: "w1", extra: true },
        { op: "variable.add", name: "Con Mayúscula", value: {} },
        { op: "widget.add", widget: { type: "text" }, before: null },
        { op: "widget.reorder", id: "w1" },
      ],
    });
    expect(problems.map((found) => [found.operation, found.path, found.reason])).toEqual([
      [0, "/value", "required"],
      [1, "/extra", "unknown_key"],
      [2, "/name", "bad_format"],
      [3, "/widget/id", "required"],
      [4, "/before", "required"],
    ]);
  });

  it("lo que no es un cambio", () => {
    expect(one(null)).toEqual({
      scope: "change",
      operation: null,
      path: "",
      reason: "not_an_object",
      params: {},
    });
    expect(one([])).toMatchObject({ reason: "not_an_object" });
    expect(one({})).toMatchObject({ path: "/operations", reason: "required" });
    expect(one({ operations: {} })).toMatchObject({ path: "/operations", reason: "wrong_type" });
    expect(rejected(five, { operations: [], base: 3 })).toEqual([
      { scope: "change", operation: null, path: "/base", reason: "unknown_key", params: {} },
    ]);
    const cycle: { operations: unknown[] } = { operations: [] };
    cycle.operations.push(cycle);
    const result = applyPageChange(five, cycle);
    // A cycle is endless nesting: it is cut at the level cap.
    expect(result).toMatchObject({
      ok: false,
      problems: [{ scope: "change", reason: "too_deep" }],
    });
  });

  it("un cambio que anida demasiado se rechaza sin caer", () => {
    let value: unknown = 1;
    for (let level = 0; level < PAGE_MAX_LEVELS + 20; level += 1) value = [value];
    expect(
      one({ operations: [{ op: "widget.set", id: "w1", path: "/options/a", value }] }),
    ).toMatchObject({ scope: "change", operation: null, reason: "too_deep" });
    let deep: unknown = 1;
    for (let level = 0; level < 50_000; level += 1) deep = { a: deep };
    const result = applyPageChange(five, { operations: [deep] });
    expect(result).toMatchObject({ ok: false, problems: [{ reason: "too_deep" }] });
  });

  it("una página que llega con su número de versión no se toca", () => {
    const raw: unknown = JSON.parse(readFileSync(fixturePath("v1-five-widgets"), "utf8"));
    const withVersion = raw as Page;
    expect(rejected(withVersion, { operations: [] })).toEqual([
      { scope: "page", operation: null, path: "/schemaVersion", reason: "unknown_key", params: {} },
    ]);
  });
});

describe("nada de lo que llega se ejecuta ni contamina", () => {
  it("`__proto__` en una ruta se rechaza antes de tocar nada", () => {
    for (const path of ["/__proto__/polluted", "/options/__proto__", "/options/__proto__/x"]) {
      const problems = rejected(five, change({ op: "widget.set", id: "w1", path, value: true }));
      expect(problems).toMatchObject([
        { reason: "path_not_allowed", params: { cause: "reserved" } },
      ]);
    }
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("`__proto__` como clave de un valor lo rechaza la revisión de la página", () => {
    const value: unknown = JSON.parse('{"__proto__": {"polluted": true}}');
    const problems = rejected(
      five,
      change({ op: "widget.set", id: "w1", path: "/options/x", value }),
    );
    expect(problems).toMatchObject([
      {
        scope: "page",
        operation: null,
        reason: "unknown_key",
        path: "/widgets/0/options/x/__proto__",
      },
    ]);
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });

  it("`__proto__` como clave de un widget que se agrega no se pierde en silencio", () => {
    const box = { x: 0, y: freeRow(five), w: 4, h: 2 };
    const text = JSON.stringify({
      ...widget(five, "w1"),
      id: "w9",
      layout: { phone: box, tablet: box, desktop: box },
    }).replace(/^\{/, '{"__proto__":{"polluted":true},');
    const added: unknown = JSON.parse(text);
    const problems = rejected(five, {
      operations: [{ op: "widget.add", widget: added, before: null }],
    });
    expect(problems).toMatchObject([
      { scope: "page", reason: "unknown_key", path: "/widgets/5/__proto__", widget: "w9" },
    ]);
    // And such a key in the operation or in the change is rejected where it is.
    const inOperation: unknown = JSON.parse(
      '{"operations":[{"op":"widget.remove","id":"w5","__proto__":{"a":1}}]}',
    );
    expect(rejected(five, inOperation)).toMatchObject([
      { scope: "operation", operation: 0, path: "/__proto__", reason: "unknown_key" },
    ]);
    const inChange: unknown = JSON.parse('{"operations":[],"__proto__":{"a":1}}');
    expect(rejected(five, inChange)).toMatchObject([
      { scope: "change", path: "/__proto__", reason: "unknown_key" },
    ]);
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });

  it("lo que no existe en JSON se rechaza diciendo dónde, y no se pierde en silencio", () => {
    const set = (value: unknown): unknown => ({
      operations: [{ op: "widget.set", id: "w1", path: "/options/x", value }],
    });
    const sparse: unknown[] = [1];
    sparse[2] = 3;
    const notJson: readonly unknown[] = [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      new Date(0),
      () => 1,
      Symbol("x"),
      10n,
      new Map(),
    ];
    for (const value of notJson) {
      expect(rejected(five, set(value))).toEqual([
        {
          scope: "change",
          operation: null,
          path: "/operations/0/value",
          reason: "not_json",
          params: {},
        },
      ]);
    }
    expect(rejected(five, set({ a: [1, { b: undefined }] }))).toMatchObject([
      { scope: "change", path: "/operations/0/value/a/1/b", reason: "not_json" },
    ]);
    expect(rejected(five, set(sparse))).toMatchObject([
      { scope: "change", path: "/operations/0/value/1", reason: "not_json" },
    ]);
    // The screen's case: a recipe that builds `value` with a title that does not exist.
    const none: { title?: string } = {};
    const title = none.title;
    expect(
      rejected(five, {
        operations: [{ op: "widget.set", id: "w1", path: "/title", value: title }],
      }),
    ).toMatchObject([{ scope: "change", path: "/operations/0/value", reason: "not_json" }]);
  });

  it("una página que llega con algo que no es JSON no se toca", () => {
    const withUndefined = { ...five, description: undefined } as unknown as Page;
    expect(rejected(withUndefined, { operations: [] })).toEqual([
      { scope: "page", operation: null, path: "/description", reason: "not_json", params: {} },
    ]);
    let deep: unknown = 1;
    for (let level = 0; level < PAGE_MAX_LEVELS + 20; level += 1) deep = [deep];
    const tooDeep = { ...five, settings: deep } as unknown as Page;
    expect(rejected(tooDeep, { operations: [] })).toMatchObject([
      { scope: "page", operation: null, reason: "too_deep", params: { maximum: PAGE_MAX_LEVELS } },
    ]);
    const huge = { ...five, description: "a".repeat(PAGE_MAX_BYTES) } as unknown as Page;
    expect(rejected(huge, { operations: [] })).toEqual([
      {
        scope: "page",
        operation: null,
        path: "",
        reason: "document_too_large",
        params: { maximum: PAGE_MAX_BYTES },
      },
    ]);
  });

  it("una página que llega con un `id` repetido no admite cambios", () => {
    const twice = { ...five, widgets: [...five.widgets, widget(five, "w2")] };
    expect(rejected(twice, change({ op: "widget.remove", id: "w2" }))).toEqual([
      {
        scope: "page",
        operation: null,
        path: "/widgets/5/id",
        reason: "duplicate_id",
        params: { id: "w2" },
      },
    ]);
  });
});

describe("el costo de un cambio sigue a su peso", () => {
  const bare = (id: string, before: string | null): unknown => ({
    op: "widget.add",
    widget: { id },
    before,
  });
  const room = PAGE_CHANGE_MAX_WIDGETS - five.widgets.length;

  it("70.000 altas se rechazan en la que pasa el tope de widgets, no al final", () => {
    const operations: unknown[] = [];
    for (let i = 0; i < 70_000; i += 1) operations.push(bare(`a${i}`, null));
    expect(JSON.stringify({ operations }).length).toBeLessThan(PAGE_CHANGE_MAX_BYTES);
    expect(rejected(five, { operations })).toEqual([
      {
        scope: "operation",
        operation: room,
        path: "/widget",
        reason: "too_many",
        params: { maximum: PAGE_CHANGE_MAX_WIDGETS, inclusive: true },
      },
    ]);
  });

  it("lo mismo con cada alta antes del último widget", () => {
    const operations: unknown[] = [];
    for (let i = 0; i < 60_000; i += 1) operations.push(bare(`a${i}`, "w5"));
    expect(rejected(five, { operations })).toMatchObject([
      { scope: "operation", operation: room, reason: "too_many" },
    ]);
  });

  it("el tope deja reemplazar todos los widgets agregando primero y quitando después", () => {
    // Two hundred widgets in a column, and another two hundred that take their place.
    const column = (prefix: string, count: number): PageWidget[] =>
      Array.from({ length: count }, (_, i) => {
        const box = { x: 0, y: i, w: 1, h: 1 };
        return { ...PLAIN, id: `${prefix}${i}`, layout: { phone: box, tablet: box, desktop: box } };
      });
    const full = accepted(empty, {
      operations: column("a", 200).map((added) => ({
        op: "widget.add",
        widget: added,
        before: null,
      })),
    }).page;
    expect(full.widgets).toHaveLength(200);
    const replaced = accepted(full, {
      operations: [
        ...column("b", 200).map((added) => ({ op: "widget.add", widget: added, before: null })),
        ...full.widgets.map((old) => ({ op: "widget.remove", id: old.id })),
      ],
    }).page;
    expect(ids(replaced)).toEqual(column("b", 200).map((added) => added.id));
    // One more in the middle step no longer fits.
    expect(
      rejected(full, {
        operations: [
          ...column("b", 201).map((added) => ({ op: "widget.add", widget: added, before: null })),
          ...full.widgets.map((old) => ({ op: "widget.remove", id: old.id })),
        ],
      }),
    ).toMatchObject([{ scope: "operation", operation: 200, reason: "too_many" }]);
  });

  it("una ruta con más tramos de los que anida una página se rechaza", () => {
    const path = `/options${"/a".repeat(PAGE_MAX_LEVELS)}`;
    expect(rejected(five, change({ op: "widget.set", id: "w1", path, value: 1 }))).toEqual([
      {
        scope: "operation",
        operation: 0,
        path: "/path",
        reason: "too_deep",
        params: { maximum: PAGE_MAX_LEVELS },
      },
    ]);
  });

  it("lo que comparte partes y escrito pesaría de más se corta sin terminar de leerlo", () => {
    // Thirty levels named twice each: in memory they are thirty lists, and written as JSON, a
    // billion values.
    let shared: unknown = "x";
    for (let level = 0; level < 30; level += 1) shared = [shared, shared];
    expect(
      rejected(five, {
        operations: [{ op: "widget.set", id: "w1", path: "/options/x", value: shared }],
      }),
    ).toEqual([
      {
        scope: "change",
        operation: null,
        path: "",
        reason: "change_too_large",
        params: { maximum: PAGE_CHANGE_MAX_BYTES, what: "change" },
      },
    ]);
  });

  it("los problemas de forma se cortan en cien, y lo dice", () => {
    const operations: unknown[] = [];
    for (let i = 0; i < 150; i += 1) operations.push({ op: "widget.remove" });
    const problems = rejected(five, { operations });
    expect(problems).toHaveLength(101);
    expect(problems.slice(0, 100).map((found) => found.operation)).toEqual(
      Array.from({ length: 100 }, (_, i) => i),
    );
    expect(problems[100]).toEqual({
      scope: "change",
      operation: null,
      path: "",
      reason: "too_many_problems",
      params: { shown: 100 },
    });
  });
});

describe("el tope vale para el cambio y para su inversa", () => {
  it("un cambio de más de 4 MiB se rechaza sin leerlo", () => {
    const value = "a".repeat(PAGE_CHANGE_MAX_BYTES);
    expect(rejected(five, change({ op: "page.set", path: "/description", value }))).toEqual([
      {
        scope: "change",
        operation: null,
        path: "",
        reason: "change_too_large",
        params: { maximum: PAGE_CHANGE_MAX_BYTES, what: "change" },
      },
    ]);
  });

  it("un cambio que cabe pero no se podría deshacer se rechaza", () => {
    const texts: Record<string, string> = {};
    for (let i = 0; i < 44; i += 1) texts[`texto_${i}`] = `${i} `.padEnd(20_000, "x");
    const heavy = accepted(
      five,
      change({ op: "widget.set", id: "w1", path: "/options", value: texts }),
    ).page;
    const junk = "j".repeat(3_500_000);
    const problems = rejected(
      heavy,
      change(
        { op: "widget.set", id: "w1", path: "/options", value: {} },
        { op: "widget.set", id: "w1", path: "/options/junk", value: junk },
        { op: "widget.set", id: "w1", path: "/options", value: { a: 1 } },
      ),
    );
    expect(problems).toEqual([
      {
        scope: "change",
        operation: null,
        path: "",
        reason: "change_too_large",
        params: { maximum: PAGE_CHANGE_MAX_BYTES, what: "inverse" },
      },
    ]);
    // The same change without the padding gets in, and is undone.
    accepted(
      heavy,
      change(
        { op: "widget.set", id: "w1", path: "/options", value: {} },
        { op: "widget.set", id: "w1", path: "/options", value: { a: 1 } },
      ),
    );
  });
});

describe("la inversa entra por la misma puerta que un cambio", () => {
  /** `count` objects `{ x: … }` one inside another. */
  const chain = (count: number): unknown => {
    let value: unknown = 1;
    for (let level = 0; level < count; level += 1) value = { x: value };
    return value;
  };
  const half = PAGE_MAX_LEVELS / 2;
  const inside = `/options/a${"/x".repeat(half)}`;

  it("un cambio cuya inversa anidaría más de lo que se lee se rechaza, y dice que es por ella", () => {
    // Each operation fits in the levels that are read; what the third takes out, does not.
    const problems = rejected(
      five,
      change(
        { op: "widget.set", id: "w1", path: "/options/a", value: chain(half + 1) },
        { op: "widget.set", id: "w1", path: inside, value: chain(half + 19) },
        { op: "widget.set", id: "w1", path: "/options/a", value: 1 },
      ),
    );
    expect(problems).toEqual([
      {
        scope: "change",
        operation: null,
        path: "",
        reason: "too_deep",
        params: { maximum: PAGE_MAX_LEVELS + 8, what: "inverse" },
      },
    ]);
  });

  it("el mismo cambio con menos niveles entra, y se deshace y se rehace", () => {
    accepted(
      five,
      change(
        { op: "widget.set", id: "w1", path: "/options/a", value: chain(half + 1) },
        { op: "widget.set", id: "w1", path: inside, value: chain(20) },
        { op: "widget.set", id: "w1", path: "/options/a", value: 1 },
      ),
    );
  });
});

describe("la copia congelada de las operaciones", () => {
  const path = fileURLToPath(new URL("../operations/page-change.json", import.meta.url));

  it("las razones de rechazo propias y sus causas son una lista cerrada", () => {
    expect(PAGE_OPERATION_PROBLEM_REASONS).toEqual([
      "unknown_operation",
      "not_found",
      "already_exists",
      "path_not_found",
      "path_not_allowed",
      "change_too_large",
    ]);
    expect(PAGE_PATH_NOT_ALLOWED_CAUSES).toEqual([
      "root",
      "identity",
      "reserved",
      "other_operation",
      "list_item",
      "not_header",
    ]);
  });

  it("cada clave de la raíz del esquema vigente tiene una sola forma de cambiarse", () => {
    const file = fileURLToPath(
      new URL(`../schemas/page.v${pageDocument.currentVersion}.json`, import.meta.url),
    );
    const schema = JSON.parse(readFileSync(file, "utf8")) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    const named = Object.values(PAGE_NAMED_MAPS);
    // Whoever adds a key to the root decides here with which operation it is changed.
    expect(Object.keys(schema.properties).sort()).toEqual(
      [...PAGE_HEADER_KEYS, ...named, "widgets"].sort(),
    );
    // A map with a name and the widget list always exist, even if empty: if they could be missing,
    // removing the last entry would not leave the page as it was before adding it.
    for (const key of [...named, "widgets"]) expect(schema.required).toContain(key);
  });

  it("la cabecera es una lista cerrada", () => {
    expect(PAGE_HEADER_KEYS).toEqual(["title", "description", "icon", "settings"]);
    expect(rejected(five, change({ op: "page.set", path: "/otra", value: {} }))).toEqual([
      {
        scope: "operation",
        operation: 0,
        path: "/path",
        reason: "path_not_allowed",
        params: { cause: "not_header", allowed: ["title", "description", "icon", "settings"] },
      },
    ]);
    expect(rejected(five, change({ op: "page.unset", path: "/models/ventas" }))).toMatchObject([
      { reason: "path_not_allowed", params: { cause: "other_operation", use: "model.set" } },
    ]);
  });

  it("el esquema del cambio es igual a su copia", () => {
    const current = JSON.parse(JSON.stringify(pageChangeJsonSchema())) as unknown;
    if (!existsSync(path) && process.env.UPDATE_SCHEMAS === "1") {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(current, null, 2)}\n`);
    }
    expect(existsSync(path)).toBe(true);
    expect(current).toEqual(JSON.parse(readFileSync(path, "utf8")));
  });
});

// ── Comparing two pages ────────────────────────────────────────────────────────────────

/** Applies the comparison and demands that it give the second page. */
function reaches(from: Page, to: Page): PageOperation[] {
  const operations = diffPages(from, to);
  const result = applyPageChange(from, { operations });
  if (!result.ok) throw new Error(`la comparación se rechazó: ${JSON.stringify(result.problems)}`);
  expect(sameJson(result.page, to)).toBe(true);
  return operations;
}

describe("comparar dos páginas", () => {
  it("dos páginas iguales no tienen diferencias", () => {
    for (const page of [five, allParts, empty]) expect(diffPages(page, page)).toEqual([]);
  });

  it("de cualquier ejemplo se llega a cualquier otro", () => {
    const pages = [five, allParts, empty];
    for (const from of pages) for (const to of pages) reaches(from, to);
  });

  it("un cambio chico se dice con una operación chica", () => {
    const next = accepted(
      five,
      change(
        { op: "widget.set", id: "w2", path: "/title", value: "Otro título" },
        { op: "page.set", path: "/description", value: "Con descripción" },
        { op: "widget.unset", id: "w1", path: "/data/compare" },
      ),
    ).page;
    expect(reaches(five, next)).toEqual([
      { op: "page.set", path: "/description", value: "Con descripción" },
      { op: "widget.unset", id: "w1", path: "/data/compare" },
      { op: "widget.set", id: "w2", path: "/title", value: "Otro título" },
    ]);
  });

  it("reordena con la menor cantidad de movimientos", () => {
    const moved = accepted(five, change({ op: "widget.reorder", id: "w5", before: "w1" })).page;
    expect(reaches(five, moved)).toEqual([{ op: "widget.reorder", id: "w5", before: "w1" }]);
    const back = accepted(five, change({ op: "widget.reorder", id: "w1", before: null })).page;
    expect(reaches(five, back)).toEqual([{ op: "widget.reorder", id: "w1", before: null }]);
  });

  it("con veinte diferencias exactas el widget no se reemplaza", () => {
    const options: Record<string, number> = {};
    for (let i = 0; i < PAGE_DIFF_WIDGET_MAX_OPERATIONS; i += 1) options[`opcion_${i}`] = i;
    const before = accepted(
      five,
      change({ op: "widget.set", id: "w2", path: "/options", value: {} }),
    ).page;
    const next = accepted(
      before,
      change({ op: "widget.set", id: "w2", path: "/options", value: options }),
    ).page;
    const operations = reaches(before, next);
    expect(operations).toHaveLength(PAGE_DIFF_WIDGET_MAX_OPERATIONS);
    expect(operations.every((op) => op.op === "widget.set")).toBe(true);
  });

  it("un widget con demasiadas diferencias se reemplaza entero, en su lugar", () => {
    const options: Record<string, number> = {};
    for (let i = 0; i <= PAGE_DIFF_WIDGET_MAX_OPERATIONS; i += 1) options[`opcion_${i}`] = i;
    const next = accepted(
      five,
      change({ op: "widget.set", id: "w2", path: "/options", value: options }),
    ).page;
    const operations = reaches(five, next);
    expect(operations.map((op) => op.op)).toEqual(["widget.remove", "widget.add"]);
    expect(operations[1]).toMatchObject({ before: "w3" });
    expect(ids(next)).toEqual(ids(five));
  });
});

// ── Random sequences ───────────────────────────────────────────────────────────────────

const UUIDS = [
  "0195f3a0-7c1e-7a10-8b2c-4d5e6f708192",
  "0195f3a0-7c1e-7a10-8b2c-4d5e6f708193",
  "0195f3a0-7c1e-7a10-8b2c-4d5e6f708194",
];
const VARIABLES: readonly unknown[] = [
  ...Object.values(allParts.variables),
  { type: "text", default: 5 },
  { type: "no_existe", default: null },
  "no es una variable",
];
const VALUES: readonly unknown[] = [
  "texto",
  "",
  0,
  12.5,
  true,
  null,
  ["a", "b"],
  { clave: "valor", lista: [1, 2, { fondo: null }] },
  [{ campo: "x" }, { campo: "y" }],
];
const TITLES: readonly unknown[] = ["Ventas", "Margen (%)", "Ñandú y café", 7, "", "a\nb"];

interface Generator {
  readonly random: () => number;
  counter: number;
}

function pick<T>(g: Generator, list: readonly T[]): T {
  const index = Math.floor(g.random() * list.length);
  if (index >= list.length) throw new Error("se pidió elegir de una lista vacía");
  return list[index] as T;
}
const chance = (g: Generator, probability: number): boolean => g.random() < probability;
const fresh = (g: Generator, prefix: string): string => {
  g.counter += 1;
  return `${prefix}_${g.counter}`;
};

/** An `id` of the page, or sometimes one that does not exist. */
function someId(g: Generator, page: Page): string {
  return page.widgets.length === 0 || chance(g, 0.08) ? "no_existe" : pick(g, page.widgets).id;
}

function randomBox(g: Generator, page: Page): unknown {
  if (chance(g, 0.5)) return { x: 0, y: freeRow(page) + Math.floor(g.random() * 3), w: 6, h: 2 };
  return {
    x: Math.floor(g.random() * 14),
    y: Math.floor(g.random() * 8),
    w: 1 + Math.floor(g.random() * 12),
    h: 1 + Math.floor(g.random() * 4),
  };
}

function pagePathOperation(g: Generator, page: Page): PageOperation {
  const sets: PageOperation[] = [
    { op: "page.set", path: "/title", value: pick(g, TITLES) },
    { op: "page.set", path: "/description", value: pick(g, ["Datos inventados", "", 4]) },
    { op: "page.set", path: "/icon", value: pick(g, ["chart-line", "table", "NO VALE"]) },
    { op: "page.set", path: "/settings", value: pick(g, [{}, { maxWidth: "wide" }, { ancho: 1 }]) },
    { op: "page.set", path: "/settings/maxWidth", value: pick(g, ["narrow", "full", "enorme"]) },
    { op: "page.set", path: "/settings/refreshSeconds", value: pick(g, [60, 3600, 5]) },
    { op: "page.set", path: "/otra_clave", value: 1 },
    { op: "page.set", path: pick(g, ["/widgets", "/variables/x", "/schemaVersion", ""]), value: 1 },
    { op: "page.unset", path: "/description" },
    { op: "page.unset", path: "/icon" },
    { op: "page.unset", path: "/settings" },
    { op: "page.unset", path: "/settings/maxWidth" },
    { op: "page.unset", path: "/title" },
    { op: "page.unset", path: `/${Object.keys(page)[0] ?? "nada"}/x` },
  ];
  return pick(g, sets);
}

function namedOperation(g: Generator, page: Page): PageOperation {
  const datasets = Object.keys(page.datasets);
  const variables = Object.keys(page.variables);
  const models = Object.keys(page.models);
  const model = models.length > 0 && chance(g, 0.85) ? pick(g, models) : "no_existe";
  const dataset = datasets.length > 0 && chance(g, 0.85) ? pick(g, datasets) : "no_existe";
  const measures = Object.keys(page.measures);
  const measure = measures.length > 0 && chance(g, 0.85) ? pick(g, measures) : "_no_existe";
  const drawn = JSON.stringify(page.widgets);
  const unused = measures.filter((name) => !drawn.includes(name));
  const said = (over: string, uses: readonly string[]) => ({
    model: over,
    label: pick(g, ["Una", "Otra"]),
    formula: { kind: "measure", name: pick(g, uses) },
  });
  const variable = variables.length > 0 && chance(g, 0.85) ? pick(g, variables) : "no_existe";
  const id = chance(g, 0.9) ? { id: pick(g, UUIDS) } : { id: "no es un uuid" };
  const operations: PageOperation[] = [
    { op: "dataset.add", name: chance(g, 0.85) ? fresh(g, "ds") : dataset, value: id },
    { op: "dataset.set", name: dataset, value: id },
    { op: "dataset.remove", name: dataset },
    { op: "model.add", name: chance(g, 0.85) ? fresh(g, "md") : model, value: id },
    { op: "model.set", name: model, value: id },
    { op: "model.remove", name: model },
    {
      op: "variable.add",
      name: chance(g, 0.85) ? fresh(g, "var") : variable,
      value: pick(g, VARIABLES),
    },
    { op: "variable.set", name: variable, value: pick(g, VARIABLES) },
    { op: "variable.remove", name: variable },
    {
      op: "measure.add",
      name: chance(g, 0.85) ? `_${fresh(g, "me")}` : measure,
      value: said(model, ["venta", measure]),
    },
    {
      op: "measure.set",
      name: measure,
      value: said(page.measures[measure]?.model ?? model, ["venta", "meta", measure]),
    },
    { op: "measure.remove", name: unused.length > 0 && chance(g, 0.7) ? pick(g, unused) : measure },
  ];
  return pick(g, operations);
}

/** A widget without data, for pages that have nowhere to copy from. */
const PLAIN: PageWidget = (() => {
  const box = { x: 0, y: 0, w: 4, h: 2 };
  const result = applyPageChange(empty, {
    operations: [
      {
        op: "widget.add",
        widget: {
          id: "plano",
          type: "text",
          typeVersion: 1,
          layout: { phone: box, tablet: box, desktop: box },
          options: {},
        },
        before: null,
      },
    ],
  });
  if (!result.ok) throw new Error("el widget sin datos no valida");
  return deepFreeze(must(result.page.widgets[0]));
})();

/** Adds a copy of a widget of the same page, almost always in a free place. */
function addOperation(g: Generator, page: Page): PageOperation {
  const before = chance(g, 0.4) ? null : someId(g, page);
  const source = page.widgets.length > 0 && chance(g, 0.8) ? pick(g, page.widgets) : PLAIN;
  const row = chance(g, 0.9) ? freeRow(page) : 0;
  const id = chance(g, 0.93) ? fresh(g, "w") : someId(g, page);
  return { op: "widget.add", widget: copyOf(page, source, id, row), before };
}

function widgetListOperation(g: Generator, page: Page): PageOperation {
  const before = chance(g, 0.4) ? null : someId(g, page);
  const kind = g.random();
  if (kind < 0.45) return addOperation(g, page);
  if (kind < 0.5) return { op: "widget.add", widget: { id: fresh(g, "w"), type: "text" }, before };
  if (kind < 0.7) return { op: "widget.remove", id: someId(g, page) };
  return { op: "widget.reorder", id: someId(g, page), before };
}

function widgetPathOperation(g: Generator, page: Page): PageOperation {
  // With few widgets almost everything would give "does not exist": the page is populated first.
  if (page.widgets.length < 3 && chance(g, 0.7)) return addOperation(g, page);
  const id = someId(g, page);
  const size = pick(g, ["phone", "tablet", "desktop"]);
  const variables = Object.keys(page.variables);
  const variable = variables.length > 0 ? pick(g, variables) : "no_existe";
  const sets: PageOperation[] = [
    { op: "widget.set", id, path: "/title", value: pick(g, TITLES) },
    { op: "widget.set", id, path: `/layout/${size}`, value: randomBox(g, page) },
    { op: "widget.set", id, path: `/layout/${size}/h`, value: 1 + Math.floor(g.random() * 3) },
    { op: "widget.set", id, path: `/options/${fresh(g, "opcion")}`, value: pick(g, VALUES) },
    { op: "widget.set", id, path: "/options", value: { a: pick(g, VALUES) } },
    { op: "widget.set", id, path: "/options/a", value: pick(g, VALUES) },
    { op: "widget.set", id, path: "/options/a/0", value: pick(g, VALUES) },
    { op: "widget.set", id, path: "/typeVersion", value: pick(g, [1, 2, 0]) },
    { op: "widget.set", id, path: "/type", value: pick(g, ["text", "kpi-card", "Con Mayúscula"]) },
    {
      op: "widget.set",
      id,
      path: "/visibleWhen",
      value: [{ kind: pick(g, ["variable_set", "variable_empty"]), name: variable }],
    },
    {
      op: "widget.set",
      id,
      path: "/data/params/rango",
      value: { kind: "variable", name: variable },
    },
    { op: "widget.set", id, path: "/data/shape/limit", value: { count: 5, rest: false } },
    { op: "widget.set", id, path: pick(g, ["/id", "", "/no/existe", "sin_barra"]), value: 1 },
    { op: "widget.unset", id, path: "/title" },
    { op: "widget.unset", id, path: "/visibleWhen" },
    { op: "widget.unset", id, path: "/data/compare" },
    { op: "widget.unset", id, path: "/data" },
    { op: "widget.unset", id, path: "/options/a" },
    { op: "widget.unset", id, path: "/layout/parent" },
    { op: "widget.unset", id, path: pick(g, ["/layout", "/options/a/0", "/interactions/0"]) },
  ];
  return pick(g, sets);
}

/** Two operations that are only valid together: the two widgets swap places. */
function swap(g: Generator, page: Page): PageOperation[] {
  if (page.widgets.length < 2) return [pagePathOperation(g, page)];
  const a = pick(g, page.widgets);
  const b = pick(g, page.widgets);
  return [
    { op: "widget.set", id: a.id, path: "/layout", value: b.layout },
    { op: "widget.set", id: b.id, path: "/layout", value: a.layout },
  ];
}

/** What is not an operation, in several ways. */
function malformed(g: Generator): unknown {
  return pick<unknown>(g, [
    { op: "widget.rename", id: "w1", to: "w2" },
    { op: "widget.remove" },
    { op: "page.set", path: "/title" },
    { op: "widget.remove", id: "w1", sobra: true },
    { op: 7 },
    "widget.remove",
    null,
  ]);
}

function randomChange(g: Generator, page: Page): unknown {
  if (chance(g, 0.02)) {
    return pick<unknown>(g, [{}, [], "cambio", { operations: {} }, { operations: [], base: 1 }]);
  }
  if (chance(g, 0.04)) return { operations: [malformed(g)] };
  if (chance(g, 0.06)) return { operations: swap(g, page) };
  const count = chance(g, 0.6) ? 1 : 2 + Math.floor(g.random() * 3);
  const operations: PageOperation[] = [];
  for (let i = 0; i < count; i += 1) {
    const kind = g.random();
    if (kind < 0.15) operations.push(pagePathOperation(g, page));
    else if (kind < 0.43) operations.push(namedOperation(g, page));
    else if (kind < 0.66) operations.push(widgetListOperation(g, page));
    else operations.push(widgetPathOperation(g, page));
  }
  return { operations };
}

const KNOWN_REASONS: ReadonlySet<string> = new Set([
  ...STRUCTURE_PROBLEM_REASONS,
  ...PAGE_PROBLEM_REASONS,
  ...PAGE_OPERATION_PROBLEM_REASONS,
]);

describe("secuencias al azar", () => {
  const CHANGES = 4000;
  const g: Generator = { random: seededRandom(20261227), counter: 0 };
  const starts = [five, allParts, empty, measured];
  const visited: Page[] = [...starts];
  const acceptedKinds = new Map<PageOperationKind, number>();
  const reasons = new Set<string>();
  const scopes = new Set<string>();
  let acceptedCount = 0;
  let rejectedCount = 0;
  let longer = 0;

  it("todo cambio termina en una página válida o en un rechazo, y lo aceptado se deshace", () => {
    let page: Page = five;
    for (let step = 0; step < CHANGES; step += 1) {
      // Now and then it starts over, so as not to always end up on similar pages.
      if (step % 400 === 0 || page.widgets.length > 24) page = pick(g, starts);
      const input = deepFreeze(randomChange(g, page));
      const result = applyPageChange(page, input);
      if (!result.ok) {
        rejectedCount += 1;
        expect(result.problems.length).toBeGreaterThan(0);
        for (const found of result.problems) {
          expect(KNOWN_REASONS.has(found.reason)).toBe(true);
          expect(found.scope === "operation").toBe(found.operation !== null);
          scopes.add(found.scope);
          reasons.add(found.reason);
        }
        continue;
      }
      acceptedCount += 1;
      const operations = (input as PageChange).operations;
      if (operations.length > 1) longer += 1;
      for (const op of operations) acceptedKinds.set(op.op, (acceptedKinds.get(op.op) ?? 0) + 1);

      // What comes out is a page saving would accept.
      const saved = { ...result.page, schemaVersion: pageDocument.currentVersion };
      expect(validatePage(saved).ok).toBe(true);
      expect(result.inverse.operations).toHaveLength(operations.length);

      // The inverse returns the original page, and the inverse of the inverse, that of the change.
      // Both travel as JSON, which is how they really arrive: nothing is lost along the way.
      if (
        !sameJson(wire(result.page), result.page) ||
        !sameJson(wire(result.inverse), result.inverse)
      ) {
        throw new Error(`paso ${step}: algo de lo que salió no es JSON`);
      }
      const back = applyPageChange(wire(result.page), wire(result.inverse));
      if (!back.ok) throw new Error(`paso ${step}: la inversa se rechazó`);
      if (!sameJson(back.page, page)) throw new Error(`paso ${step}: la inversa no devolvió`);
      const again = applyPageChange(wire(back.page), wire(back.inverse));
      if (!again.ok || !sameJson(again.page, result.page)) {
        throw new Error(`paso ${step}: rehacer no dio la misma página`);
      }

      page = deepFreeze(result.page);
      if (step % 25 === 0) visited.push(page);
    }
  }, 60_000);

  it("la muestra trae aceptados, rechazados, cada operación y cada razón", () => {
    expect(acceptedCount + rejectedCount).toBe(CHANGES);
    expect(acceptedCount).toBeGreaterThan(CHANGES / 4);
    expect(rejectedCount).toBeGreaterThan(CHANGES / 4);
    expect(longer).toBeGreaterThan(100);
    for (const kind of PAGE_OPERATION_KINDS) {
      expect([kind, (acceptedKinds.get(kind) ?? 0) >= 20]).toEqual([kind, true]);
    }
    expect([...scopes].sort()).toEqual([...PAGE_CHANGE_PROBLEM_SCOPES].sort());
    // `change_too_large` has its own test: it asks for megabytes.
    for (const reason of PAGE_OPERATION_PROBLEM_REASONS) {
      if (reason !== "change_too_large")
        expect([reason, reasons.has(reason)]).toEqual([reason, true]);
    }
    // And the resulting page fails for reasons of the page, not only of the operation.
    for (const reason of [
      "overlap",
      "unknown_variable",
      "unknown_dataset",
      "required",
      "unknown_key",
    ]) {
      expect([reason, reasons.has(reason)]).toEqual([reason, true]);
    }
  });

  it("de cualquier página visitada se llega a cualquier otra con la comparación", () => {
    expect(visited.length).toBeGreaterThan(40);
    let pairs = 0;
    let withOperations = 0;
    for (let i = 0; i < 400; i += 1) {
      const from = pick(g, visited);
      const to = pick(g, visited);
      const operations = reaches(from, to);
      pairs += 1;
      if (operations.length > 0) withOperations += 1;
      expect(sameJson(from, to)).toBe(operations.length === 0);
    }
    expect(pairs).toBe(400);
    expect(withOperations).toBeGreaterThan(300);
  });
});
