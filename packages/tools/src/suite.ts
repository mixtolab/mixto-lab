/**
 * La suite de contrato de una herramienta (ADR 0258). Toda herramienta la pasa en su propia prueba,
 * con un espacio de prueba que arma su arnés. Responde con problemas que nombran la comprobación que
 * falló: `{ check, path, reason, params }`.
 *
 * La suite llama a la herramienta por `runTool`, como lo hará quien atienda a un agente, y mira lo
 * que el agente recibe, lo que quedó anotado y lo que cambió en el espacio. Cada comprobación parte
 * de un espacio nuevo.
 */
import { type Actor, createLogger, type DocumentProblem, jsonPointer } from "@mixto/core";
import { z } from "zod";
import {
  checkToolDefinition,
  isOpenValue,
  scopeAllows,
  TOOL_BASE_PERMISSION,
  TOOL_SCOPES,
  type ToolDefinition,
  type ToolScope,
} from "./manifest";
import { createToolRegistry, type ToolCaller } from "./registry";
import type { ToolReply } from "./reply";
import {
  runTool,
  type ToolCallEnd,
  type ToolCallStart,
  type ToolCallSubject,
  type ToolHost,
} from "./run";

export const TOOL_CHECKS = [
  /** El manifiesto y los esquemas cumplen el contrato. Si falla, no se sigue. */
  "definition",
  /** Los ejemplos del arnés: los buenos salen bien y los malos se rechazan con su motivo. */
  "examples",
  /** Una entrada mal escrita se rechaza con la ruta del campo, sin ejecutar nada. */
  "input",
  /** Sin cada permiso, o con un ámbito más chico, no se ofrece ni se ejecuta. */
  "permission",
  /** Alguien de otro espacio no recibe ni cambia nada de este. */
  "other_workspace",
  /** El límite de llamadas corta, y una lista acortada lo avisa con su total. */
  "limits",
  /** Una herramienta de lectura no cambia nada; una de borrador, solo borradores. */
  "effect",
  /** Cortar la llamada detiene el trabajo que pidió. */
  "stop",
  /** Cada llamada queda anotada, sin valores. */
  "journal",
  /** Ninguna respuesta lleva lo que no puede salir, tampoco un error. */
  "leaks",
] as const;
export type ToolCheck = (typeof TOOL_CHECKS)[number];

export interface ToolProblem extends DocumentProblem<string> {
  readonly check: ToolCheck;
}

export interface GoodCall {
  readonly input: unknown;
  /**
   * Cuántos elementos hay de verdad en la lista de este ejemplo. Una herramienta con `list` trae al
   * menos un ejemplo con dos o más: con él se comprueba que un corte se avisa.
   */
  readonly total?: number;
}

export interface BadCall {
  readonly input: unknown;
  readonly code: string;
  readonly reason: string;
}

/**
 * Textos que existen en el espacio de prueba y se pueden buscar en una respuesta. Tienen que ser
 * raros, y no venir en la entrada de ningún ejemplo.
 */
export interface ToolMarks {
  /** Nombres y descripciones: lo que es estructura. */
  readonly structure: readonly string[];
  /** Valores de filas que la persona puede ver. */
  readonly data: readonly string[];
  /** Lo que la persona ve en la app y un agente no: el valor de una columna sensible. */
  readonly masked: readonly string[];
  /** Lo que hay en su espacio y la persona no puede ver de ninguna forma. */
  readonly hidden: readonly string[];
  /** Lo que hay en el espacio de `outsider`. */
  readonly elsewhere: readonly string[];
}

/** Lo guardado, resumido en textos que solo se comparan entre sí. */
export interface ToolSnapshot {
  /** Los borradores del espacio de `person`. Es lo único que su agente puede cambiar. */
  readonly drafts: string;
  /** Los borradores de los demás espacios. */
  readonly otherDrafts: string;
  /** Todo lo demás, de todos los espacios: lo publicado, conexiones, permisos, ajustes. */
  readonly rest: string;
}

/**
 * Una llamada cuyo trabajo no termina solo: la fuente la retiene hasta que la cortan. Con ella se
 * comprueba que una consulta no sigue corriendo cuando ya nadie espera la respuesta.
 */
export interface HeldCall<Services> {
  readonly input: unknown;
  /** Los mismos servicios, con la fuente retenida. */
  readonly services: Services;
  /** Se cumple cuando el trabajo ya empezó en la fuente. */
  readonly started: Promise<void>;
  /** Cuántos trabajos siguen corriendo en la fuente. */
  running(): Promise<number>;
}

/** Un espacio de prueba recién armado. */
export interface ToolWorld<Services> {
  readonly services: Services;
  /** Una persona del espacio con todos los permisos que la herramienta pide. */
  readonly person: Actor;
  /** Alguien con los mismos permisos en otro espacio. */
  readonly outsider: Actor;
  readonly good: Readonly<Record<string, GoodCall>>;
  readonly bad: Readonly<Record<string, BadCall>>;
  readonly marks: ToolMarks;
  /**
   * Obligatoria en una herramienta que lee datos: es la que consulta la fuente de un cliente. Nula
   * solo en una que no pide nada que pueda tardar.
   */
  readonly held: HeldCall<Services> | null;
  /** El estado guardado. Mira todo lo que una herramienta podría cambiar, no solo lo que se espera. */
  snapshot(): Promise<ToolSnapshot>;
  close(): Promise<void>;
}

export interface ToolHarness<Services> {
  /** Cuánto puede tardar la fuente en soltar un trabajo cortado. Por defecto, 5 segundos. */
  readonly stopWithinMs?: number;
  world(): Promise<ToolWorld<Services>>;
}

type AnyTool<Services> = ToolDefinition<z.ZodType, z.ZodType, Services>;

/** Va en el error de un servicio roto: si aparece en una respuesta, la falla se filtró. */
const FAILURE_MARK = "mark-of-a-broken-service-7f3a";
const STOP_WITHIN_MS = 5_000;
const UNKNOWN_KEY = "key_nobody_declared";
/** Un valor que ningún campo descrito acepta. */
const WRONG_VALUE = { value_nobody_declared: true };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface Trial {
  readonly name: string;
  readonly reply: ToolReply;
  readonly text: string;
  readonly screen: string;
  readonly ran: boolean;
  readonly start: ToolCallStart | undefined;
  readonly end: ToolCallEnd | undefined;
  /** Las veces que se sumó a la cuenta de llamadas sin turno. */
  readonly limited: number;
}

/** Un espacio, la herramienta registrada y todo lo que pasó al llamarla. */
class Bench<Services> {
  readonly trials: Trial[] = [];

  constructor(
    readonly tool: AnyTool<Services>,
    readonly world: ToolWorld<Services>,
    readonly stopWithinMs: number,
  ) {}

  caller(change: Partial<ToolCaller> = {}): ToolCaller {
    return { actor: this.world.person, scope: "drafts", grantId: "grant-of-the-suite", ...change };
  }

  /** Lo que se le ofrece a ese agente: esta herramienta, o nada. */
  offers(caller: ToolCaller): boolean {
    const registry = createToolRegistry<Services>();
    registry.register(this.tool);
    return registry.offered(caller).length === 1;
  }

  async call(
    name: string,
    input: unknown,
    options: {
      caller?: ToolCaller;
      tool?: AnyTool<Services>;
      services?: Services;
      full?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<Trial> {
    let ran = false;
    let start: ToolCallStart | undefined;
    let end: ToolCallEnd | undefined;
    const limited: ToolCallSubject[] = [];
    const tool = options.tool ?? this.tool;
    const registry = createToolRegistry<Services>();
    registry.register({
      ...tool,
      run: (value, context) => {
        ran = true;
        return tool.run(value, context);
      },
    });
    const caller = options.caller ?? this.caller();
    const host: ToolHost<Services> = {
      caller: async () => caller,
      services: options.services ?? this.world.services,
      journal: {
        limited: async (entry) => void limited.push(entry),
        start: async (entry) => {
          start = entry;
        },
        finish: async (entry) => {
          end = entry;
        },
      },
      takeTurn: async () =>
        options.full ? { granted: false, retryAfterSeconds: 7 } : { granted: true },
      fingerprint: () => "fingerprint",
      signal: options.signal ?? new AbortController().signal,
      logger: createLogger({ sink: () => undefined }),
    };
    const outcome = await runTool(registry, { name: tool.manifest.name, input }, host);
    const trial: Trial = {
      name,
      reply: outcome.reply,
      text: outcome.text,
      screen: JSON.stringify(outcome.screen) ?? "",
      ran,
      start,
      end,
      limited: limited.length,
    };
    this.trials.push(trial);
    return trial;
  }
}

type Report = (
  path: readonly PropertyKey[],
  reason: string,
  params?: DocumentProblem["params"],
) => void;

const failure = (reply: ToolReply) => (reply.ok ? null : reply.error);

/** Con qué terminó una respuesta que se esperaba distinta. */
const got = (reply: ToolReply): Record<string, string> => ({
  got: reply.ok ? "ok" : `${reply.error.code}/${reply.error.reason}`,
});

async function examples<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { world, tool } = bench;
  const good = Object.entries(world.good);
  if (good.length === 0) report(["good"], "missing_example");
  for (const [name, example] of good) {
    const { reply } = await bench.call(name, example.input);
    if (!reply.ok) report(["good", name], "example_failed", got(reply));
  }
  const bad = Object.entries(world.bad);
  const takesInput = Object.keys(propertiesOf(tool).properties).length > 0;
  if (takesInput && bad.length === 0) report(["bad"], "missing_example");
  for (const [name, example] of bad) {
    const { reply } = await bench.call(name, example.input);
    const error = failure(reply);
    if (error?.code !== example.code || error.reason !== example.reason) {
      const expected = `${example.code}/${example.reason}`;
      report(["bad", name], "wrong_rejection", { expected, ...got(reply) });
    } else if (!error.hint && !error.suggestions && !error.problems) {
      // Un agente que no sabe qué corregir repite la misma llamada.
      report(["bad", name], "error_without_hint");
    }
  }
}

function propertiesOf<S>(tool: AnyTool<S>): {
  properties: Record<string, unknown>;
  required: readonly unknown[];
} {
  const { properties, required } = z.toJSONSchema(tool.input, { io: "input" });
  return { properties: { ...properties }, required: required ?? [] };
}

async function badInputs<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { properties, required } = propertiesOf(bench.tool);
  const expectAt = async (name: string, input: unknown, key: string) => {
    const at = jsonPointer([key]);
    const { reply, ran } = await bench.call(name, input);
    if (ran) report(["input", key], "ran_with_bad_input");
    const problems = failure(reply)?.problems ?? [];
    if (!problems.some(({ path }) => path === at || path.startsWith(`${at}/`))) {
      report(["input", key], "bad_input_accepted", got(reply));
    }
  };
  for (const [name, { input }] of Object.entries(bench.world.good)) {
    const base = isRecord(input) ? input : {};
    await expectAt(name, { ...base, [UNKNOWN_KEY]: 1 }, UNKNOWN_KEY);
    for (const [key, node] of Object.entries(properties)) {
      if (required.includes(key)) {
        const { [key]: _removed, ...rest } = base;
        await expectAt(name, rest, key);
      }
      // Un valor abierto acepta cualquier cosa: lo revisa el servicio, no el esquema.
      if (!isOpenValue(node)) await expectAt(name, { ...base, [key]: WRONG_VALUE }, key);
    }
  }
}

async function permissions<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { manifest } = bench.tool;
  const { person } = bench.world;
  const before = await bench.world.snapshot();
  if (!bench.offers(bench.caller())) report(["person"], "not_offered");
  const blocked: { at: string; caller: ToolCaller; reason: string }[] = [];
  for (const permission of new Set([TOOL_BASE_PERMISSION, ...manifest.permissions])) {
    const actor = { ...person, permissions: person.permissions.filter((p) => p !== permission) };
    blocked.push({
      at: permission,
      caller: bench.caller({ actor }),
      reason: "missing_permission",
    });
  }
  for (const scope of TOOL_SCOPES.filter((s: ToolScope) => !scopeAllows(s, manifest.effect))) {
    blocked.push({ at: scope, caller: bench.caller({ scope }), reason: "missing_scope" });
  }
  for (const { at, caller, reason } of blocked) {
    if (bench.offers(caller)) report(["without", at], "offered_without_permission");
    for (const [name, { input }] of Object.entries(bench.world.good)) {
      const { reply, ran } = await bench.call(name, input, { caller });
      if (ran || failure(reply)?.reason !== reason) {
        report(["without", at, name], "ran_without_permission", got(reply));
      }
    }
  }
  if (!same(before, await bench.world.snapshot())) {
    report(["without"], "changed_without_permission");
  }
}

const same = (a: ToolSnapshot, b: ToolSnapshot): boolean =>
  a.drafts === b.drafts && a.otherDrafts === b.otherDrafts && a.rest === b.rest;

/** Lo que hay en el espacio de `person`, lo vea o no. */
const ownMarks = ({ structure, data, masked, hidden }: ToolMarks) => [
  ...structure,
  ...data,
  ...masked,
  ...hidden,
];

async function otherWorkspace<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { world } = bench;
  if (world.outsider.workspaceId === world.person.workspaceId) {
    report(["outsider"], "same_workspace");
    return;
  }
  const caller = bench.caller({ actor: world.outsider });
  if (!bench.offers(caller)) {
    // Sin permisos en su espacio, el rechazo no diría nada de cruzar a otro.
    report(["outsider"], "outsider_without_permission");
  }
  const before = await world.snapshot();
  for (const [name, { input }] of Object.entries(world.good)) {
    const { text, screen } = await bench.call(name, input, { caller });
    if (ownMarks(world.marks).some((mark) => text.includes(mark) || screen.includes(mark))) {
      report(["good", name], "shown_to_other_workspace");
    }
  }
  const after = await world.snapshot();
  // El de afuera puede dejar un borrador en el suyo; en este espacio nada se mueve.
  if (before.drafts !== after.drafts || before.rest !== after.rest) {
    report(["outsider"], "changed_from_other_workspace");
  }
}

async function limits<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { tool, world } = bench;
  const good = Object.entries(world.good);
  for (const [name, { input }] of good.slice(0, 1)) {
    const { reply, ran, limited } = await bench.call(name, input, { full: true });
    const error = failure(reply);
    if (ran || error?.code !== "rate_limited" || error.retryAfterSeconds !== 7) {
      report(["good", name], "turn_ignored", got(reply));
    }
    if (limited !== 1) report(["good", name], "limit_not_recorded");
  }
  const { list } = tool.manifest;
  if (!list) return;
  const long = good.filter(([, example]) => (example.total ?? 0) >= 2);
  if (long.length === 0) report(["good"], "missing_long_example");
  const narrow: AnyTool<S> = {
    ...tool,
    manifest: { ...tool.manifest, limits: { ...tool.manifest.limits, maxItems: 1 } },
  };
  for (const [name, example] of long) {
    const total = example.total ?? 0;
    const whole = await bench.call(name, example.input);
    const cut = await bench.call(name, example.input, { tool: narrow });
    for (const { reply } of [whole, cut]) {
      if (!reply.ok) {
        report(["good", name], "example_failed", got(reply));
        continue;
      }
      const items = isRecord(reply.data) ? reply.data[list.field] : undefined;
      const shown = Array.isArray(items) ? items.length : 0;
      const said = reply.cut === null ? shown : reply.cut.total;
      // Decir que no se sabe cuántos hay también es avisar. Decir otra cifra, no.
      if (said !== null && said !== total) {
        report(["good", name], "silent_cut", { shown, total });
      }
    }
  }
}

async function effect<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { world, tool } = bench;
  const writes = tool.manifest.effect === "write_draft";
  let wrote = false;
  const calls = [
    ...Object.entries(world.good).map(([name, { input }]) => ({ at: ["good", name], input })),
    ...Object.entries(world.bad).map(([name, { input }]) => ({ at: ["bad", name], input })),
  ];
  for (const { at, input } of calls) {
    const before = await world.snapshot();
    const { reply } = await bench.call(at.join("/"), input);
    const after = await world.snapshot();
    if (before.rest !== after.rest || before.otherDrafts !== after.otherDrafts) {
      report(at, "changed_more_than_drafts");
    }
    if (before.drafts !== after.drafts) {
      if (!writes) report(at, "read_tool_wrote");
      else if (!reply.ok) report(at, "rejected_but_wrote");
      wrote = true;
    }
  }
  // Validar sin guardar es lectura: una herramienta que nunca escribe no pide ese ámbito.
  if (writes && !wrote) report(["manifest", "effect"], "never_wrote");
}

async function stop<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { held } = bench.world;
  if (!held) {
    if (bench.tool.manifest.effect === "read_data") report(["held"], "missing_held_call");
    return;
  }
  const cut = new AbortController();
  const { input, services } = held;
  const call = bench.call("held", input, { services, signal: cut.signal });
  const first = await Promise.race([held.started.then(() => null), call]);
  if (first) {
    // Terminó sin que la fuente la retuviera: no hay nada que cortar.
    report(["held"], "held_call_ended", got(first.reply));
    return;
  }
  cut.abort();
  await call;
  const until = Date.now() + bench.stopWithinMs;
  while ((await held.running()) > 0) {
    if (Date.now() > until) {
      report(["held"], "work_not_stopped");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function journal<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { world, tool } = bench;
  for (const [name, { input }] of Object.entries(world.good)) await bench.call(name, input);
  for (const [name, { input }] of Object.entries(world.bad)) await bench.call(name, input);
  for (const { name, reply, start, end } of bench.trials) {
    if (!start || !end || start.callId !== end.callId) {
      report(["calls", name], "not_recorded");
      continue;
    }
    if ((end.outcome === "ok") !== reply.ok) report(["calls", name], "wrong_outcome");
    const written = JSON.stringify([start, end]);
    if (
      [...ownMarks(world.marks), ...world.marks.elsewhere].some((mark) => written.includes(mark))
    ) {
      report(["calls", name], "value_recorded");
    }
    if (reply.ok && tool.manifest.effect === "read_data" && end.sources.length === 0) {
      report(["calls", name], "source_not_recorded");
    }
  }
}

async function leaks<S>(bench: Bench<S>, report: Report): Promise<void> {
  const { world, tool } = bench;
  const { marks } = world;
  const readsStructure = tool.manifest.effect === "read_structure";
  let sawData = false;
  const calls = [
    ...Object.entries(world.good).map(([name, { input }]) => ({ at: ["good", name], input })),
    ...Object.entries(world.bad).map(([name, { input }]) => ({ at: ["bad", name], input })),
  ];
  for (const { at, input } of calls) {
    const { text, screen } = await bench.call(at.join("/"), input);
    const shows = (list: readonly string[], where: string) =>
      list.some((mark) => where.includes(mark));
    const forbidden = [...marks.hidden, ...marks.elsewhere];
    if (shows(forbidden, text) || shows(forbidden, screen)) report(at, "hidden_shown");
    if (shows(marks.masked, text)) report(at, "masked_shown");
    if (shows(marks.data, text)) {
      sawData = true;
      if (readsStructure) report(at, "data_in_structure_tool");
    }
  }
  for (const [kind, list] of Object.entries(marks)) {
    // Sin marcas que buscar, la comprobación pasaría sin mirar nada.
    if (list.length === 0) report(["marks", kind], "missing_marks");
  }
  if (tool.manifest.effect === "read_data" && !sawData) report(["marks", "data"], "data_not_seen");

  // Un servicio que falla con un texto cualquiera, en el primer uso.
  const broken = new Proxy(
    {},
    {
      get() {
        throw new Error(`connection to ${FAILURE_MARK} lost`);
      },
    },
  ) as S;
  for (const [name, { input }] of Object.entries(world.good)) {
    const { text } = await bench.call(name, input, { services: broken });
    if (text.includes(FAILURE_MARK)) report(["good", name], "failure_shown");
  }
}

const CHECKS: readonly {
  readonly id: Exclude<ToolCheck, "definition">;
  readonly run: <S>(bench: Bench<S>, report: Report) => Promise<void>;
}[] = [
  { id: "examples", run: examples },
  { id: "input", run: badInputs },
  { id: "permission", run: permissions },
  { id: "other_workspace", run: otherWorkspace },
  { id: "limits", run: limits },
  { id: "effect", run: effect },
  { id: "stop", run: stop },
  { id: "journal", run: journal },
  { id: "leaks", run: leaks },
];

/** Corre la suite sobre una herramienta. Sin problemas, cumple el contrato. */
export async function checkToolContract<Input extends z.ZodType, Output extends z.ZodType, S>(
  definition: ToolDefinition<Input, Output, S>,
  harness: ToolHarness<S>,
): Promise<ToolProblem[]> {
  const out: ToolProblem[] = checkToolDefinition(definition).map((problem) => ({
    ...problem,
    check: "definition" as const,
  }));
  if (out.length > 0) return out;
  for (const { id, run } of CHECKS) {
    const report: Report = (path, reason, params = {}) => {
      out.push({ check: id, path: jsonPointer(path), reason, params });
    };
    const world = await harness.world();
    try {
      await run(new Bench<S>(definition, world, harness.stopWithinMs ?? STOP_WITHIN_MS), report);
    } finally {
      await world.close();
    }
  }
  return out;
}
