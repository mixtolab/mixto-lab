/**
 * The contract suite of a tool (ADR 0258). Every tool passes it in its own test, with a test
 * workspace its harness builds. It answers with problems that name the check that failed:
 * `{ check, path, reason, params }`.
 *
 * The suite calls the tool through `runTool`, as whoever serves an agent will, and looks at what the
 * agent receives, what got recorded and what changed in the workspace. Each check starts from a new
 * workspace.
 */
import { type Actor, brings, createLogger, type DocumentProblem, jsonPointer } from "@mixto/core";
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
  /** The manifest and the schemas meet the contract. If it fails, it does not go on. */
  "definition",
  /**
   * The harness examples: the good ones go well and the bad ones are rejected with their reason.
   */
  "examples",
  /** A badly written input is rejected with the field path, without running anything. */
  "input",
  /** Without each permission, or with a smaller scope, it is neither offered nor run. */
  "permission",
  /** Someone of another workspace neither receives nor changes anything of this one. */
  "other_workspace",
  /** The call limit cuts, and a shortened list reports it with its total. */
  "limits",
  /** A read tool changes nothing; a draft one, only drafts. */
  "effect",
  /** Cutting the call stops the work it asked for. */
  "stop",
  /** Each call is recorded, without values. */
  "journal",
  /** No response carries what cannot come out, nor does an error. */
  "leaks",
] as const;
export type ToolCheck = (typeof TOOL_CHECKS)[number];

export interface ToolProblem extends DocumentProblem<string> {
  readonly check: ToolCheck;
}

export interface GoodCall {
  readonly input: unknown;
  /**
   * How many elements there really are in this example's list. A tool with `list` brings at least
   * one example with two or more: with it, it is checked that a cut is reported.
   */
  readonly total?: number;
}

export interface BadCall {
  readonly input: unknown;
  readonly code: string;
  readonly reason: string;
}

/**
 * Texts that exist in the test workspace and can be searched for in a response. They have to be
 * rare, and not come in the input of any example.
 */
export interface ToolMarks {
  /** Names and descriptions: what is structure. */
  readonly structure: readonly string[];
  /** Values of rows the person can see. */
  readonly data: readonly string[];
  /** What the person sees in the app and an agent does not: the value of a sensitive column. */
  readonly masked: readonly string[];
  /** What there is in their workspace and the person cannot see in any way. */
  readonly hidden: readonly string[];
  /** What there is in the workspace of `outsider`. */
  readonly elsewhere: readonly string[];
}

/** What is saved, summarized in texts that are only compared with each other. */
export interface ToolSnapshot {
  /** The drafts of the workspace of `person`. It is the only thing their agent can change. */
  readonly drafts: string;
  /** The drafts of the other workspaces. */
  readonly otherDrafts: string;
  /** Everything else, of all workspaces: what is published, connections, permissions, settings. */
  readonly rest: string;
}

/**
 * A call whose work does not end by itself: the source holds it until it is cut. With it, it is
 * checked that a query does not keep running when nobody waits for the response any more.
 */
export interface HeldCall<Services> {
  readonly input: unknown;
  /** The same services, with the source held. */
  readonly services: Services;
  /** It resolves when the work has already started at the source. */
  readonly started: Promise<void>;
  /** How many jobs are still running at the source. */
  running(): Promise<number>;
}

/** A freshly built test workspace. */
export interface ToolWorld<Services> {
  readonly services: Services;
  /** A person of the workspace with all the permissions the tool asks for. */
  readonly person: Actor;
  /** Someone with the same permissions in another workspace. */
  readonly outsider: Actor;
  readonly good: Readonly<Record<string, GoodCall>>;
  readonly bad: Readonly<Record<string, BadCall>>;
  readonly marks: ToolMarks;
  /**
   * Required in a tool that reads data: it is the one that queries a customer's source. Null only
   * in one that asks for nothing that can take long.
   */
  readonly held: HeldCall<Services> | null;
  /** The saved state. It looks at everything a tool could change, not only what is expected. */
  snapshot(): Promise<ToolSnapshot>;
  close(): Promise<void>;
}

export interface ToolHarness<Services> {
  /** How long the source may take to release a cut job. By default, 5 seconds. */
  readonly stopWithinMs?: number;
  world(): Promise<ToolWorld<Services>>;
}

type AnyTool<Services> = ToolDefinition<z.ZodType, z.ZodType, Services>;

/** It goes in the error of a broken service: if it appears in a response, the failure leaked. */
const FAILURE_MARK = "mark-of-a-broken-service-7f3a";
const STOP_WITHIN_MS = 5_000;
const UNKNOWN_KEY = "key_nobody_declared";
/** A value no described field accepts. */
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
  /** The times it was added to the count of calls without a turn. */
  readonly limited: number;
}

/** A workspace, the registered tool and everything that happened on calling it. */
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

  /** What is offered to that agent: this tool, or nothing. */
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

/** What a response expected to be different ended with. */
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
      // An agent that does not know what to correct repeats the same call.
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
      // An open value accepts anything: the service checks it, not the schema.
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
    // Without it nor the ones that bring it: with one of those they still could.
    const actor = {
      ...person,
      permissions: person.permissions.filter((p) => !brings(p, permission)),
    };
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

/** What there is in the workspace of `person`, whether they see it or not. */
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
    // Without permissions in their workspace, the rejection would say nothing about crossing to
    // another.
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
  // The outsider may leave a draft in theirs; in this workspace nothing moves.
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
      // Saying it is not known how many there are is also reporting. Saying another figure is not.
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
  // Validating without saving is a read: a tool that never writes does not ask for that scope.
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
    // It ended without the source holding it: there is nothing to cut.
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
    // Without marks to look for, the check would pass without looking at anything.
    if (list.length === 0) report(["marks", kind], "missing_marks");
  }
  if (tool.manifest.effect === "read_data" && !sawData) report(["marks", "data"], "data_not_seen");

  // A service that fails with any text, on the first use.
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

/** Runs the suite over a tool. Without problems, it meets the contract. */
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
