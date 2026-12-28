/**
 * La revisión de los datos de una página en el grupo de hilos de las formas (ADR 0177), con
 * el hilo de verdad (`shape-worker.ts`), compilado:
 *
 * - del hilo sale lo mismo que de `checkPageReferences` en el hilo del proceso;
 * - mientras revisa, el proceso sigue atendiendo;
 * - una revisión larga le cede el hilo a otra persona entre un widget y otro;
 * - la que no termina en su plazo lo dice y no entrega una parte.
 *
 * Nada mide tiempos: se mira el orden en que pasan las cosas. Los datos son inventados.
 */
import { type DatasetDefinition, type Page, plainColumn, uuidv7, validatePage } from "@mixto/core";
import { mockRegistry } from "@mixto/widgets/testing";
import { afterEach, describe, expect, it } from "vitest";
import {
  assembleReferences,
  checkPageOutline,
  checkPageReferences,
  type PageFacts,
  widgetDataTasks,
} from "./page-references";
import { ShapeRunner, type ShapeRunnerOptions } from "./shape-runner";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const COMPILED = await compiledWorker(SHAPE_WORKER);
const runners: ShapeRunner[] = [];
const runnerOf = (options: Partial<ShapeRunnerOptions> = {}): ShapeRunner => {
  const runner = new ShapeRunner({
    size: 1,
    memoryMb: 512,
    rowsMb: 256,
    workerOptions: COMPILED,
    ...options,
  });
  runners.push(runner);
  return runner;
};
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
});

const DATASET = uuidv7();
const registry = mockRegistry();
const names = Array.from({ length: 400 }, (_, i) => `c${i}`);
const definition: DatasetDefinition = {
  parameters: [],
  columns: names.map((name, i) => plainColumn(name, i === 1 ? "text" : "decimal")),
  references: [],
  summaryOf: null,
};
const facts: PageFacts = {
  datasets: new Map([[DATASET, { published: definition }]]),
  groups: new Set(),
  pages: new Map(),
  comparisonRules: new Map(),
  models: new Map(),
  settings: { locale: "es", timezone: "UTC", currency: "XTS" },
};

/** Widgets con 11 formas cada uno, ordenadas por una variable de campo de 50 candidatos. */
function pageOf(widgets: number, result: Record<string, unknown>): Page {
  const box = (i: number) => ({ x: 0, y: i * 2, w: 12, h: 2 });
  const checked = validatePage({
    schemaVersion: 1,
    title: "Grande",
    datasets: { ventas: { id: DATASET } },
    variables: {
      m: { type: "field", choices: names.slice(2, 52).map((field) => ({ field })), default: "c2" },
      v: { type: "text", default: null },
    },
    widgets: Array.from({ length: widgets }, (_, i) => ({
      id: `w${i}`,
      type: "kpi-card",
      typeVersion: 1,
      layout: { phone: box(i), tablet: box(i), desktop: box(i) },
      options: { format: "currency" },
      data: {
        dataset: "ventas",
        params: {},
        ...result,
        extra: Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`e${k}`, result])),
      },
    })),
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems.slice(0, 3)));
  return checked.page;
}
const sorted = { shape: { sort: [{ field: { kind: "variable", name: "m" }, direction: "asc" }] } };
/**
 * Una página de varios widgets pesados. Lo que se prueba es el orden (el proceso atiende mientras
 * tanto, otra persona entra entre un widget y otro), y para eso bastan unos pocos: cada uno ya
 * tarda unos 27 ms sin carga. Con 60 la revisión gastaba 1,6 s de CPU sin carga y 3,4 s con un
 * quemador por núcleo, y con la máquina más cargada pasaba el plazo de 5 s de vitest (ADR
 * 0207).
 */
const LONG_WIDGETS = 6;
// La página larga tiene que tener más widgets que la rota (2) para que se vea el ceder entre uno y otro.
if (LONG_WIDGETS < 3) throw new Error("LONG_WIDGETS tiene que ser al menos 3");
const long = pageOf(LONG_WIDGETS, { ...sorted, slots: {} });
/** Con problemas de todas las partes: la ranura, un filtro, y una variable sin valor común. */
const broken = pageOf(2, {
  shape: {
    filters: [
      { field: "c0", op: "eq", value: { kind: "variable", name: "v" } },
      { field: "c1", op: "eq", value: { kind: "value", value: 1 } },
    ],
  },
  slots: { value: ["c1"] },
});

const jobOf = (page: Page) => ({
  kind: "review" as const,
  page,
  facts,
  widgets: widgetDataTasks(page, registry),
});

describe("la revisión de una página en el grupo de hilos", () => {
  it("da lo mismo que en el hilo del proceso", async () => {
    const outcome = await runnerOf().review(jobOf(broken), "persona-a");
    if (!outcome.ok) throw new Error(outcome.limit);
    const here = checkPageReferences(broken, facts, registry);
    expect(here.length).toBeGreaterThan(0);
    expect(assembleReferences(checkPageOutline(broken, facts), outcome.widgets)).toEqual(here);
  });

  it("mientras revisa, el proceso sigue atendiendo", async () => {
    const runner = runnerOf();
    let done = false;
    let turns = 0;
    const count = () => {
      if (done) return;
      turns += 1;
      setImmediate(count);
    };
    const reviewing = runner.review(jobOf(long), "persona-a").finally(() => {
      done = true;
    });
    setImmediate(count);
    expect((await reviewing).ok).toBe(true);
    // Hecha en el hilo del proceso, la revisión sería un solo bloque: ninguna vuelta entre medio.
    expect(turns).toBeGreaterThan(100);
  });

  it("una revisión larga le cede el hilo a otra persona entre un widget y otro", async () => {
    const runner = runnerOf({ sliceMs: 0 });
    const order: string[] = [];
    const ask = async (owner: string, page: Page) => {
      const outcome = await runner.review(jobOf(page), owner);
      order.push(owner);
      return outcome;
    };
    const [first, second] = await Promise.all([ask("persona-a", long), ask("persona-b", broken)]);
    // Llegó después y salió antes; la primera igual terminó, con todos sus widgets.
    expect(order).toEqual(["persona-b", "persona-a"]);
    expect(first.ok && first.widgets.size).toBe(LONG_WIDGETS);
    expect(second.ok && second.widgets.size).toBe(2);
  });

  it("la que no termina en su plazo lo dice y no entrega una parte", async () => {
    const runner = runnerOf({ deadlineMs: 0 });
    expect(await runner.review(jobOf(long), "persona-a")).toEqual({
      ok: false,
      limit: "time",
      max: 0,
    });
    expect(runner.reservedBytes()).toBe(0);
  });

  it("la que no cabría ni sola lo dice sin ocupar un hilo", async () => {
    const runner = runnerOf({ rowsMb: 0 });
    expect(await runner.review(jobOf(long), "persona-a")).toEqual({
      ok: false,
      limit: "rows",
      max: 0,
    });
    expect(runner.stats().live).toBe(0);
  });
});
