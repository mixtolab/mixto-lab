/**
 * How long the reference page takes to open and to filter (#27), in the built app and with the
 * browser. It is not a test: it asserts nothing about the clock (ADR 0124). It stops if the page
 * shows a failure, because a fast error is not a fast page.
 *
 *   pnpm build && pnpm --filter @mixto/web measure:page
 *
 * One instance with the factory values of the small size, its own database and a free port. For each
 * way of getting the rows (a saved copy, the cache, straight from the source) it checks that the
 * figures are those of the source, and measures:
 *   - opening it: from asking for the address until the twelve widgets are drawn, on a first visit
 *     (nothing kept in the browser) and on coming back;
 *   - filtering: from the click on a chain until the last widget that changes is drawn.
 * The window is tall enough for the twelve to be in sight: the ones off screen are not drawn.
 *
 * Each figure is the median of the 95th percentiles of `MEDIR_CORRIDAS` rounds (3), with
 * `MEDIR_REPETICIONES` (10) in each one. `MEASURE_FROM` picks some of the ways: `copy,cache`.
 */
import { type ChildProcess, execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test";
import { appEnvironment } from "./env";
import { borrarFuente } from "./fuente";
import { anotarGuiones } from "./guiones";
import { completarPrimerArranque } from "./helpers";
import { lanzarApp } from "./lanzar";
import { dropReaderStoresIn } from "./limpieza";
import {
  avisoDeCarga,
  baseNueva,
  corridas,
  describirMaquina,
  esperar,
  mediana,
  nombreUnico,
  percentil,
  puertoLibre,
} from "./medir-comun";
import {
  answerTo,
  differencesWithSource,
  FILTER,
  keepAnswers,
  publishReferencePage,
  REFERENCE_PAGE,
  REFERENCE_WIDGETS,
  type ServedFrom,
  serveFrom,
} from "./reference-page";
import { comprimidos, rutaDe } from "./visor";

const OPEN_GOAL_MS = 1500;
const FILTER_GOAL_MS = 300;
/** The twelve widgets in sight. */
const VIEWPORT = { width: 1440, height: 3200 };
const TIMES = Number(process.env.MEDIR_REPETICIONES ?? "10");
const WAYS = (process.env.MEASURE_FROM ?? "copy,cache,source").split(",") as ServedFrom[];
const WAY_NAMES: Readonly<Record<ServedFrom, string>> = {
  copy: "Saved copy",
  cache: "Cache",
  source: "Straight from the source",
};
/** The options of the filter, in the order they are clicked: a chain, and back to all of them. */
const WHOLE = "Todas";
const OPTIONS = ["Casa Lumbra", WHOLE, "Quorva", WHOLE, "Punto Velario", WHOLE];
const ALL = REFERENCE_WIDGETS.map((w) => w.id);
const CHANGING = ALL.filter((id) => id !== FILTER);

/** What one opening or one filter took, in milliseconds from its start. */
interface Taken {
  /** The page asks for its data. */
  readonly asked: number;
  /** The first byte of the data, and the last one. */
  readonly first: number;
  readonly last: number;
  /** Everything that changes is drawn. */
  readonly drawn: number;
}

/**
 * It runs inside the page, from before its first script: notes when each widget stops waiting. It
 * goes as text because `tsx` adds helpers to the functions that travel to the browser.
 */
const WATCH = `(() => {
  const drawn = new Map();
  window.__drawn = drawn;
  const look = () => {
    const now = performance.now();
    for (const cell of document.querySelectorAll("[data-mx-cell]")) {
      const id = cell.getAttribute("data-mx-cell");
      const waits = cell.querySelector("[aria-busy]") !== null || cell.childElementCount < 2;
      if (waits) drawn.delete(id);
      else if (!drawn.has(id)) drawn.set(id, now);
    }
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy"] });
})()`;

/** Waits for the frame that shows the last widget, and says when each part happened. */
const READ = `async ({ ids, since }) => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const limit = performance.now() + 60000;
  const ready = () => ids.every((id) => (window.__drawn.get(id) ?? -1) > since);
  while (!ready()) {
    if (performance.now() > limit) throw new Error("not drawn: " + ids.filter((id) => !((window.__drawn.get(id) ?? -1) > since)));
    await frame();
  }
  await frame();
  const failed = [...document.querySelectorAll("[data-mx-cell] [role=alert]")].map((e) => e.textContent);
  if (failed.length > 0) throw new Error("the page shows a failure: " + failed.join(" | "));
  const data = performance.getEntriesByType("resource").filter((e) => /\\/pages\\/[^/]+\\/data$/.test(e.name) && e.startTime >= since).at(-1);
  if (!data) throw new Error("the page did not ask for data");
  return {
    asked: data.startTime - since,
    first: data.responseStart - since,
    last: data.responseEnd - since,
    drawn: Math.max(...ids.map((id) => window.__drawn.get(id))) - since,
  };
}`;

const read = (page: Page, ids: readonly string[], since: number): Promise<Taken> =>
  page.evaluate(`(${READ})(${JSON.stringify({ ids, since })})`) as Promise<Taken>;

async function open(page: Page): Promise<Taken> {
  await page.goto(rutaDe(REFERENCE_PAGE), { waitUntil: "commit" });
  return read(page, ALL, 0);
}

/** Clicks on an option of the filter. The clock starts in the click, inside the page. */
async function filter(page: Page, option: string): Promise<Taken> {
  await page.locator(`[data-mx-cell="${FILTER}"] button`).first().click();
  const choice = page.getByRole("button", { name: option, exact: true });
  await choice.waitFor();
  await page.evaluate(
    `document.addEventListener("click", (event) => { window.__clicked = event.timeStamp; }, { capture: true, once: true })`,
  );
  await choice.click();
  const since = (await page.evaluate("window.__clicked")) as number;
  const taken = await read(page, CHANGING, since);
  // The next click finds the page still, as a person would leave it.
  await page.waitForTimeout(1200);
  return taken;
}

/** How long passes between the two openings that say where the rows come from. */
const APART_MS = 3000;

/**
 * Whether the rows of every widget come from where they should. What comes from the source was read
 * in each opening; what was kept, only once: its time does not move, or less than a second, which is
 * what the age of the cache is rounded to.
 */
function comesFrom(way: ServedFrom, before: string, after: string): boolean {
  const times = (answer: string) =>
    new Map(
      [...answer.matchAll(/^\{"widget":"([^"]+)".*"asOf":"([^"]+)"/gm)].map(([, id, at]) => [
        id,
        Date.parse(at ?? ""),
      ]),
    );
  const first = times(before);
  const second = times(after);
  return ALL.every((id) => {
    const moved = (second.get(id) ?? Number.NaN) - (first.get(id) ?? Number.NaN);
    return way === "source" ? moved >= APART_MS : moved < APART_MS / 2;
  });
}

type Kind = "first visit" | "coming back" | "filter, a chain" | "filter, all of them";
type Measures = Record<Kind, Taken[][]>;
const noMeasures = <T>(): Record<Kind, T[]> => ({
  "first visit": [],
  "coming back": [],
  "filter, a chain": [],
  "filter, all of them": [],
});

/** The app, and the session of whoever looks at it. */
interface Base {
  readonly url: string;
  readonly state: Awaited<ReturnType<BrowserContext["storageState"]>>;
}

async function measure(browser: Browser, base: Base, measures: Measures): Promise<void> {
  const visit = async () => {
    const context = await browser.newContext({
      baseURL: base.url,
      locale: "es-ES",
      storageState: base.state,
      viewport: VIEWPORT,
    });
    await context.addInitScript(WATCH);
    return context;
  };
  const round = noMeasures<Taken>();
  for (let i = 0; i < TIMES; i += 1) {
    const context = await visit();
    round["first visit"].push(await open(await context.newPage()));
    await context.close();
  }
  const context = await visit();
  const page = await context.newPage();
  await open(page);
  for (let i = 0; i < TIMES; i += 1) round["coming back"].push(await open(page));
  await page.waitForTimeout(1500);
  for (let i = 0; i < 2 * TIMES; i += 1) {
    const option = OPTIONS[i % OPTIONS.length] ?? WHOLE;
    const kind = option === WHOLE ? "filter, all of them" : "filter, a chain";
    round[kind].push(await filter(page, option));
  }
  await context.close();
  for (const kind of Object.keys(round) as Kind[]) measures[kind].push(round[kind]);
}

/** What the scripts of the page weigh, compressed. It does not depend on the clock: once is enough. */
async function weigh(browser: Browser, base: Base): Promise<string> {
  const context = await browser.newContext({
    baseURL: base.url,
    storageState: base.state,
    viewport: VIEWPORT,
  });
  await context.addInitScript(WATCH);
  const page = await context.newPage();
  const scripts = anotarGuiones(page);
  const answer = await page.goto(rutaDe(REFERENCE_PAGE));
  const html = (await answer?.text()) ?? "";
  await read(page, ALL, 0);
  await page.waitForLoadState("networkidle");
  const every = await scripts();
  const first = every.filter(({ url }) => html.includes(new URL(url).pathname));
  await context.close();
  const kb = (list: typeof every) => (comprimidos(list) / 1000).toFixed(1);
  return (
    `Scripts, compressed: ${kb(first)} kB those the page asks for on arriving (${first.length}), ` +
    `${kb(every)} kB with the code of the twelve widgets and the charts (${every.length}).`
  );
}

/** The memory the app takes up right now, in MiB. */
function memoryOf(pid: number | undefined): number {
  if (pid === undefined) return 0;
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) / 1024;
}

const whole = (value: number) => value.toFixed(0);

function rows(way: ServedFrom, measures: Measures): string[] {
  return (Object.keys(measures) as Kind[]).map((kind) => {
    const rounds = measures[kind];
    const goal = kind.startsWith("filter") ? FILTER_GOAL_MS : OPEN_GOAL_MS;
    const figure = (p: number, of: (taken: Taken) => number) =>
      mediana(rounds.map((round) => percentil(round.map(of), p)));
    const p95 = figure(95, (t) => t.drawn);
    const worst = rounds.map((round) =>
      whole(
        percentil(
          round.map((t) => t.drawn),
          95,
        ),
      ),
    );
    const parts = [
      figure(50, (t) => t.asked),
      figure(50, (t) => t.first - t.asked),
      figure(50, (t) => t.last - t.first),
      figure(50, (t) => t.drawn - t.last),
    ];
    return `| ${WAY_NAMES[way]} | ${kind} | ${whole(figure(50, (t) => t.drawn))} | ${whole(p95)} | ${worst.join(" / ")} | ${goal} | ${p95 < goal ? "yes" : "NO"} | ${parts.map(whole).join(" + ")} |`;
  });
}

async function main(): Promise<void> {
  const machine = describirMaquina();
  const database = await baseNueva(nombreUnico("mixto_measure_page"));
  const port = await puertoLibre();
  const url = `http://localhost:${port}`;
  const files = await mkdtemp(join(tmpdir(), "mixto-measure-page-"));
  const source = { nombre: nombreUnico("measure_page"), clave: "made-up-key-of-the-measure-4417" };
  let server: ChildProcess | null = null;
  let browser: Browser | null = null;
  try {
    // The standalone output does not bring the static files: they are copied beside it.
    await cp(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
    const { QUERY_MAX_ROWS: _walks, ...environment } = appEnvironment(files);
    const env = {
      ...process.env,
      ...environment,
      DATABASE_URL: database.url,
      APP_URL: url,
      INSTALLATION_SIZE: "small",
      CONNECTOR_INSTALLATION_ALLOW: "database",
      PORT: String(port),
      HOSTNAME: "localhost",
    };
    server = lanzarApp(env);
    // Only the table goes to the standard output.
    server.stdout?.resume();
    server.stderr?.pipe(process.stderr);
    await esperar(`${url}/login`, 120_000);
    browser = await chromium.launch(
      process.env.FLOWS_CHROMIUM_PATH ? { executablePath: process.env.FLOWS_CHROMIUM_PATH } : {},
    );
    const owner = await browser.newContext({ baseURL: url, locale: "es-ES" });
    await completarPrimerArranque(await owner.newPage());
    const reference = await publishReferencePage(owner.request, source);
    const { datasets } = reference;
    const state = await owner.storageState();

    const measures: Record<ServedFrom, Measures> = {
      copy: noMeasures(),
      cache: noMeasures(),
      source: noMeasures(),
    };
    let memory = 0;
    for (let round = 0; round < corridas(); round += 1) {
      // Each round goes through all the ways: a busy moment of the machine does not fall on one.
      for (const way of WAYS) {
        await serveFrom(owner.request, datasets, way);
        // The first one fills the cache and loads the code of the server: it does not count.
        const warm = await browser.newContext({
          baseURL: url,
          storageState: state,
          viewport: VIEWPORT,
        });
        await warm.addInitScript(WATCH);
        await keepAnswers(warm);
        const page = await warm.newPage();
        await answerTo(page, () => open(page));
        const answer = await answerTo(page, () => open(page));
        await page.waitForTimeout(APART_MS);
        const again = await answerTo(page, () => open(page));
        if (!comesFrom(way, answer, again)) {
          throw new Error(`The rows do not come from where they should: ${way}`);
        }
        const wrong = await differencesWithSource(again, reference, null);
        if (wrong.length > 0) throw new Error(`The page is not right: ${wrong.join("; ")}`);
        await warm.close();
        await measure(browser, { url, state }, measures[way]);
        memory = Math.max(memory, memoryOf(server.pid));
      }
    }
    const weight = await weigh(browser, { url, state });
    process.stdout.write(
      [
        "## The reference page, opened and filtered in the browser",
        "",
        machine.texto,
        "",
        `${ALL.length} widgets, small size, one person. ${TIMES} times per round, ${corridas()} rounds; milliseconds. The figure that counts is the median of the p95 of the rounds.`,
        "",
        "| Rows from | What | Median | p95 | p95 of each round | Goal | Met | Median: until it asks + the server + the rest of the answer + drawing |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
        ...WAYS.flatMap((way) => rows(way, measures[way])),
        "",
        weight,
        `Memory of the app after each round, the most: ${whole(memory)} MiB.`,
        avisoDeCarga(machine),
        "",
      ].join("\n"),
    );
  } finally {
    await browser?.close();
    server?.kill("SIGTERM");
    await borrarFuente(source);
    // The saved copies create a read role, which belongs to the whole server and not to the database.
    await dropReaderStoresIn(database.url, appEnvironment(files).AUTH_SECRET ?? "");
    await rm(files, { recursive: true, force: true });
    await database.borrar();
  }
}

await main();
