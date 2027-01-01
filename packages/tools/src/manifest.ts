/**
 * The tool contract (ADR 0258). A tool is an action an agent can ask for: it is used the same by
 * the outside agent that connects through the door, the analyst and the builder. It is declared
 * like a connector or a widget: with a manifest, in a registry. Nobody that serves an agent knows a
 * tool by its name.
 *
 * A definition has four parts:
 * - `manifest`: plain data. What it does, which permissions it asks for, which kind of effect it
 *   has and its caps.
 * - `input` and `output`: closed Zod schemas. From them comes the schema the agent reads.
 * - `screen`, if there is one: what the person sees of that step. It never travels to the model.
 * - `run`: the action. It is a thin layer over a service the app already has.
 *
 * What a tool cannot declare is part of the contract: there is no effect kind for publishing,
 * deleting or changing connections or permissions, and it cannot ask for an administration
 * permission.
 */
import {
  type Actor,
  type DocumentProblem,
  jsonPointer,
  type Permission,
  problemsFromZod,
} from "@mixto/core";
import { z } from "zod";

/** Version of this contract. A tool says which one it was written for. */
export const TOOL_CONTRACT_VERSION = 1;

/**
 * The name the agent calls it with. Narrower than what the protocol admits (up to 128, with
 * uppercase, hyphens and dots) so that it also serves in the model providers that only accept 64
 * characters without dots.
 */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const TOOL_NAME_MAX = 48;

/**
 * The three effect kinds. There is no fourth: nothing an agent asks for publishes, deletes or
 * changes anything outside a draft.
 */
export const TOOL_EFFECTS = ["read_structure", "read_data", "write_draft"] as const;
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

/**
 * The scopes a person gives an agent. Each one includes the previous one: whoever writes drafts
 * needs to read what to build them with.
 */
export const TOOL_SCOPES = ["structure", "data", "drafts"] as const;
export type ToolScope = (typeof TOOL_SCOPES)[number];

const SCOPE_EFFECTS: Readonly<Record<ToolScope, readonly ToolEffect[]>> = Object.freeze({
  structure: ["read_structure"],
  data: ["read_structure", "read_data"],
  drafts: ["read_structure", "read_data", "write_draft"],
});

/** Whether that scope is enough for a tool of that kind. What is not recognized, no. */
export function scopeAllows(scope: ToolScope, effect: ToolEffect): boolean {
  return Object.hasOwn(SCOPE_EFFECTS, scope) && SCOPE_EFFECTS[scope].includes(effect);
}

/** The permission every call asks for, besides those of its tool. */
export const TOOL_BASE_PERMISSION = "agent.use" satisfies Permission;

/**
 * The permissions a tool may ask for. It is a closed list, and the administration ones
 * (connections, members, roles, data access, workspace settings) are left out on purpose: they are
 * actions of a person. Adding one is decided here, with its review.
 */
export const TOOL_PERMISSIONS = [
  "agent.use",
  "page.view",
  "page.edit",
  "query.use",
  "query.edit",
  "appearance.edit",
] as const satisfies readonly Permission[];
export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];

/** Those that allow writing: a tool that writes drafts asks for at least one. */
const WRITE_PERMISSIONS: readonly ToolPermission[] = ["page.edit", "query.edit", "appearance.edit"];

/** Ceilings of the contract. Each tool declares its own, and none can go past them. */
export const TOOL_MAX_TIMEOUT_MS = 120_000;
export const TOOL_MAX_PER_MINUTE = 600;
/** A whole page document fits (`PAGE_MAX_BYTES`) and somewhat more. */
export const TOOL_MAX_INPUT_BYTES = 1_200_000;
export const TOOL_MAX_REPLY_BYTES = 1_200_000;
/** Below this not even the envelope of a response with its cut notice fits. */
export const TOOL_MIN_REPLY_BYTES = 1_000;
/** Data rows per call: the value the F2b plan fixes (question 2). */
export const TOOL_MAX_ROWS = 200;
/** Elements of a list that are not rows (names, columns, pages). */
export const TOOL_MAX_ITEMS = 1_000;

/** The mark of a value the schema does not describe (`openValue`). */
const OPEN_VALUE_KEY = "x-open-value";
/** The mark of a value the schema puts (`FILLING_TYPES`). It only lives during the review. */
const FILLED_VALUE_KEY = "x-filled-value";

/**
 * A JSON value the schema does not describe, on purpose: for example a page document, which has its
 * own check. Without this mark, a schema that accepts anything does not pass.
 */
export const openValue = (description: string) =>
  z.unknown().meta({ [OPEN_VALUE_KEY]: true, description });

/** A text a person reads, in each language of the app. */
export interface ToolText {
  readonly es: string;
  readonly en: string;
}

export interface ToolLimits {
  /** How long the whole call may take. Whoever runs it cuts it. */
  readonly timeoutMs: number;
  /** Calls per minute and per authorization. */
  readonly perMinute: number;
  readonly maxInputBytes: number;
  /** Cap of the response that travels to the model, in bytes of its JSON. */
  readonly maxReplyBytes: number;
  /** Cap of elements of `list`. Null if there is none, and only then. */
  readonly maxItems: number | null;
}

/**
 * The list of the output that may be shortened so that the response fits. With it, whoever runs
 * cuts and says so; without it, a response that does not fit is an error. It is never cut silently.
 */
export interface ToolList {
  /** The first-level field of `output` that carries it. */
  readonly field: string;
  /** `rows`: data rows, and how many came out is recorded. `items`: anything else. */
  readonly holds: "rows" | "items";
  /** How to ask for what was missing. The agent reads it next to the cut notice. */
  readonly more: string;
}

export interface ToolManifest {
  readonly contract: number;
  readonly name: string;
  /** What it is called before a person: the activity, the approval, the panel. */
  readonly title: ToolText;
  /**
   * What it does and when to use it, for the agent. In English, like the API error messages: an
   * agent understands it in any conversation language, and that way there is a single text to test.
   */
  readonly description: string;
  readonly effect: ToolEffect;
  /** All are needed. They are checked with `can` and the person's identity, on each call. */
  readonly permissions: readonly ToolPermission[];
  readonly limits: ToolLimits;
  readonly list: ToolList | null;
}

/** What the data of a response came from. The identifier is recorded, never a value. */
export const TOOL_SOURCE_KINDS = ["dataset", "data_model", "page"] as const;
export interface ToolSource {
  readonly kind: (typeof TOOL_SOURCE_KINDS)[number];
  readonly id: string;
}
/** Distinct sources per call. */
export const TOOL_MAX_SOURCES = 200;

/** What is demanded of `sources` before recording it: an identifier has no spaces or accents. */
export const toolSourcesSchema = z
  .array(
    z.object({
      kind: z.enum(TOOL_SOURCE_KINDS),
      id: z
        .string()
        .max(100)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/),
    }),
  )
  .max(TOOL_MAX_SOURCES) satisfies z.ZodType<readonly ToolSource[]>;

/** What `run` returns. */
export interface ToolResult<Output> {
  readonly output: Output;
  /**
   * How many elements there are in total, even if the list brings fewer. `null`: there are more and
   * it is not known how many. Required if the tool declares `list`: that way a cut of its own is
   * also reported.
   */
  readonly total?: number | null;
  /**
   * Data rows that go in the response. Required in a tool that reads data and does not declare a
   * list of rows (a profile, a preview): zero if it carries none, and never more than
   * `TOOL_MAX_ROWS`.
   */
  readonly rows?: number;
  /** Required in a tool that reads data. */
  readonly sources?: readonly ToolSource[];
  /** What is drawn in the app, if the definition declares `screen`. */
  readonly screen?: unknown;
}

/** What `run` receives besides the input. */
export interface ToolContext<Services> {
  /**
   * The person on whose behalf it acts. There is no other identity: everything is asked with it.
   */
  readonly actor: Actor;
  /** What the app lends it: the database, the query engine. */
  readonly services: Services;
  /** It is cut when the deadline expires or if whoever asked left. It goes to every wait. */
  readonly signal: AbortSignal;
  /** How many elements of `list` are going to fit at most. Asking for more is wasted work. */
  readonly maxItems: number | null;
  readonly callId: string;
}

/** How a step is drawn in the app. */
export const TOOL_SCREEN_KINDS = ["text", "table", "chart", "query", "page"] as const;
export type ToolScreenKind = (typeof TOOL_SCREEN_KINDS)[number];

export interface ToolScreen {
  readonly kind: ToolScreenKind;
  readonly schema: z.ZodType;
}

export interface ToolDefinition<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
  Services = unknown,
> {
  readonly manifest: ToolManifest;
  readonly input: Input;
  readonly output: Output;
  readonly screen?: ToolScreen;
  /** A rejection that makes sense for the agent is thrown with `toolError` or as an `AppError`. */
  run(input: z.output<Input>, context: ToolContext<Services>): Promise<ToolResult<z.input<Output>>>;
}

/** Declares a tool with its types linked: the input of `run` comes from `input`. */
export function defineTool<Services>() {
  return <Input extends z.ZodType, Output extends z.ZodType>(
    definition: ToolDefinition<Input, Output, Services>,
  ): ToolDefinition<Input, Output, Services> => definition;
}

// ── Review of a definition ─────────────────────────────────────────────────────────

const textSchema = z.strictObject({
  es: z.string().trim().min(1).max(80),
  en: z.string().trim().min(1).max(80),
});

export const toolManifestSchema = z.strictObject({
  contract: z.literal(TOOL_CONTRACT_VERSION),
  name: z.string().max(TOOL_NAME_MAX).regex(TOOL_NAME_PATTERN),
  title: textSchema,
  description: z.string().trim().min(40).max(1_000),
  effect: z.enum(TOOL_EFFECTS),
  permissions: z.array(z.enum(TOOL_PERMISSIONS)).min(1),
  limits: z.strictObject({
    timeoutMs: z.int().min(1).max(TOOL_MAX_TIMEOUT_MS),
    perMinute: z.int().min(1).max(TOOL_MAX_PER_MINUTE),
    maxInputBytes: z.int().min(2).max(TOOL_MAX_INPUT_BYTES),
    maxReplyBytes: z.int().min(TOOL_MIN_REPLY_BYTES).max(TOOL_MAX_REPLY_BYTES),
    maxItems: z.int().min(1).max(TOOL_MAX_ITEMS).nullable(),
  }),
  list: z
    .strictObject({
      field: z.string().min(1),
      holds: z.enum(["rows", "items"]),
      more: z.string().trim().min(10).max(300),
    })
    .nullable(),
}) satisfies z.ZodType<ToolManifest>;

export const TOOL_DEFINITION_REASONS = [
  /** `run` is not a function. */
  "not_a_function",
  /** `input`, `output` or `screen.schema` is not a Zod schema. */
  "not_a_schema",
  /** The schema cannot be written as JSON Schema: the agent could not read it. */
  "cannot_publish",
  /** The input or the output is not an object at its first level. */
  "not_an_object_schema",
  /**
   * An object that lets through keys it does not declare, or a dictionary that can contain itself.
   * The path says which.
   */
  "open_object",
  /** A value that accepts anything without being marked with `openValue`. */
  "open_value",
  /** In what is delivered, a value the schema put because `run` did not return it properly. */
  "filled_value",
  /** An input field without a description: the agent would have to guess what to put. */
  "missing_description",
  /** A repeated permission. */
  "duplicate_permission",
  /** It writes drafts and asks for no edit permission. */
  "write_without_edit_permission",
  /** The list that is shortened is not a required first-level array of the output. */
  "unknown_list",
  /**
   * The list requires a minimum of elements: on shortening it, it would stop meeting its schema.
   */
  "list_has_minimum",
  /** There is a list without `maxItems`, or `maxItems` without a list. */
  "list_limit_mismatch",
  /** A list of rows in a tool that does not read data. */
  "rows_without_read_data",
  /** More rows per call than `TOOL_MAX_ROWS`. */
  "too_many_rows",
] as const;
export type ToolDefinitionReason = (typeof TOOL_DEFINITION_REASONS)[number];
export type ToolDefinitionProblem = DocumentProblem<string>;

type JsonSchema = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const problem = (
  path: readonly PropertyKey[],
  reason: ToolDefinitionReason,
  params: ToolDefinitionProblem["params"] = {},
): ToolDefinitionProblem => ({ path: jsonPointer(path), reason, params });

const isSchema = (value: unknown): value is z.ZodType => value instanceof z.ZodType;

/** What narrows a value. A node without any of these keys accepts anything. */
const NARROWING_KEYS = ["type", "enum", "const", "$ref", "anyOf", "oneOf", "allOf", "not"];
const acceptsAnything = (node: JsonSchema): boolean =>
  !NARROWING_KEYS.some((key) => Object.hasOwn(node, key));

/** Whether the node is a value marked with `openValue`, alone or as one of its alternatives. */
export function isOpenValue(node: unknown): boolean {
  if (!isRecord(node)) return false;
  if (node[OPEN_VALUE_KEY] === true) return true;
  return Array.isArray(node.anyOf) && node.anyOf.some(isOpenValue);
}

/** The schemas inside one, with what each adds to the path. */
function innerSchemas(node: JsonSchema): (readonly [readonly PropertyKey[], unknown])[] {
  const out: (readonly [readonly PropertyKey[], unknown])[] = [];
  if (isRecord(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) out.push([[key], child]);
  }
  if (node.type === "object" && node.additionalProperties !== undefined) {
    out.push([["*"], node.additionalProperties]);
  }
  if (node.items !== undefined) out.push([["*"], node.items]);
  if (Array.isArray(node.prefixItems)) {
    node.prefixItems.forEach((child, i) => {
      out.push([[i], child]);
    });
  }
  for (const branches of [node.anyOf, node.oneOf, node.allOf]) {
    if (Array.isArray(branches)) for (const branch of branches) out.push([[], branch]);
  }
  if (isRecord(node.$defs)) {
    for (const [name, child] of Object.entries(node.$defs)) out.push([["$defs", name], child]);
  }
  return out;
}

/** The node a `$ref` of those Zod writes points to: the root or a definition. */
function followRef(root: JsonSchema, ref: string): unknown {
  if (ref === "#") return root;
  const name = ref.replace("#/$defs/", "");
  return isRecord(root.$defs) && Object.hasOwn(root.$defs, name) ? root.$defs[name] : undefined;
}

/**
 * Whether the values of a dictionary can be the dictionary itself, without going through a named
 * field. It is what `z.json()` does: each part is described and the whole accepts anything.
 */
function holdsItself(root: JsonSchema, dictionary: JsonSchema): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = [dictionary.additionalProperties];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === dictionary) return true;
    if (!isRecord(node) || seen.has(node)) continue;
    seen.add(node);
    if (typeof node.$ref === "string") pending.push(followRef(root, node.$ref));
    pending.push(node.items);
    if (node.type === "object") pending.push(node.additionalProperties);
    for (const branches of [node.prefixItems, node.anyOf, node.oneOf, node.allOf]) {
      if (Array.isArray(branches)) pending.push(...branches);
    }
  }
  return false;
}

/** Walks a JSON Schema and notes each place where it lets through something it does not declare. */
function openPlaces(
  root: JsonSchema,
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  // `false` accepts nothing, and `true` accepts everything.
  if (node === false) return;
  if (!isRecord(node)) {
    out.push(problem(at, "open_value"));
    return;
  }
  if (node[OPEN_VALUE_KEY] === true) return;
  if (acceptsAnything(node)) {
    out.push(problem(at, "open_value"));
    return;
  }
  if (node.type === "object") {
    const rest = node.additionalProperties;
    const open = isRecord(rest)
      ? rest[OPEN_VALUE_KEY] !== true && (acceptsAnything(rest) || holdsItself(root, node))
      : rest !== false;
    if (open) {
      out.push(problem(at, "open_object"));
      for (const [step, child] of innerSchemas({ ...node, additionalProperties: false })) {
        openPlaces(root, child, [...at, ...step], out);
      }
      return;
    }
  }
  if (node.type === "array" && node.items === undefined && node.prefixItems === undefined) {
    out.push(problem([...at, "*"], "open_value"));
  }
  for (const [step, child] of innerSchemas(node)) {
    openPlaces(root, child, [...at, ...step], out);
  }
}

/** The places of what is delivered where the schema puts a value of its own. */
function filledPlaces(
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  if (!isRecord(node)) return;
  if (node[FILLED_VALUE_KEY] === true) out.push(problem(at, "filled_value"));
  for (const [step, child] of innerSchemas(node)) filledPlaces(child, [...at, ...step], out);
}

/** The description may be on the node or, if it admits null, on one of its alternatives. */
function isDescribed(node: unknown): boolean {
  if (!isRecord(node)) return false;
  if (typeof node.description === "string" && node.description.trim() !== "") return true;
  return Array.isArray(node.anyOf) && node.anyOf.some(isDescribed);
}

/** Notes each field without a description, at any depth. */
function undescribedFields(
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  if (!isRecord(node)) return;
  if (isRecord(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) {
      if (!isDescribed(child)) out.push(problem([...at, key], "missing_description"));
    }
  }
  for (const [step, child] of innerSchemas(node)) {
    undescribedFields(child, [...at, ...step], out);
  }
}

/**
 * The two sides of a schema: what it accepts and what it delivers. They are almost always the same,
 * and stop being so with a value that is converted (`z.codec`, `.pipe`).
 */
type SchemaSide = "input" | "output";

/**
 * Those that put a value of their own if that of `run` is missing, or if theirs does not serve. In
 * what is delivered they do not fit: a tool that forgets a field would answer as if it had read it,
 * and Zod does not check what `.default` and `.catch` put, so something the schema does not describe
 * would come out.
 */
const FILLING_TYPES: ReadonlySet<string> = new Set(["default", "prefault", "catch"]);

/**
 * The schema without any annotation of whoever wrote it, except the `openValue` mark. What is
 * checked is what Zod accepts: `.meta()` can put any key in the JSON Schema, also a `type` Zod does
 * not check. The mark is read from the Zod registry, which is one per process.
 */
const bareJsonSchema = (value: z.ZodType, io: SchemaSide): JsonSchema =>
  z.toJSONSchema(value, {
    io,
    metadata: z.registry<Record<string, unknown>>(),
    override: ({ zodSchema, jsonSchema }) => {
      const { type } = zodSchema._zod.def;
      if (FILLING_TYPES.has(type)) jsonSchema[FILLED_VALUE_KEY] = true;
      // It would be published as what it promises, and a response carries no promises.
      if (type === "promise") throw new Error("A promise has no JSON Schema");
      if (z.globalRegistry.get(zodSchema)?.[OPEN_VALUE_KEY] === true) {
        jsonSchema[OPEN_VALUE_KEY] = true;
      }
    },
  });

/** The JSON Schema an agent reads. The `openValue` mark is ours and does not come out. */
export const publishedSchema = (value: z.ZodType, io: SchemaSide): JsonSchema =>
  z.toJSONSchema(value, {
    io,
    override: ({ jsonSchema }) => {
      delete jsonSchema[OPEN_VALUE_KEY];
    },
  });

interface SchemaReading {
  /** The JSON Schema of the side that travels. Null if the schema does not serve. */
  readonly json: JsonSchema | null;
  readonly problems: ToolDefinitionProblem[];
}

/**
 * Reads a schema and notes why it does not serve. `travels` is the side that travels: of the input,
 * what the agent sends; of the output and the screen, what is delivered.
 *
 * Of what is delivered both sides are checked, because each shows something the other does not: the
 * input one, an object that silently drops what it does not declare; the output one, a value that
 * goes in described and comes out turned into anything.
 */
function readSchema(
  value: unknown,
  at: readonly PropertyKey[],
  options: { travels: SchemaSide; describe: boolean; object: boolean },
): SchemaReading {
  if (!isSchema(value)) return { json: null, problems: [problem(at, "not_a_schema")] };
  let accepts: JsonSchema;
  let delivers: JsonSchema;
  let described: JsonSchema;
  try {
    accepts = bareJsonSchema(value, "input");
    delivers = bareJsonSchema(value, "output");
    described = publishedSchema(value, "input");
    publishedSchema(value, "output");
  } catch {
    return { json: null, problems: [problem(at, "cannot_publish")] };
  }
  const json = options.travels === "input" ? accepts : delivers;
  const sides = options.travels === "input" ? [accepts] : [accepts, delivers];
  if (options.object && sides.some((side) => side.type !== "object")) {
    return { json: null, problems: [problem(at, "not_an_object_schema")] };
  }
  const problems: ToolDefinitionProblem[] = [];
  for (const side of sides) {
    const found: ToolDefinitionProblem[] = [];
    openPlaces(side, side, at, found);
    if (options.travels === "output") filledPlaces(side, at, found);
    // What is wrong on both sides is said once.
    const known = new Set(problems.map((p) => `${p.reason} ${p.path}`));
    problems.push(...found.filter((p) => !known.has(`${p.reason} ${p.path}`)));
  }
  if (options.describe) undescribedFields(described, at, problems);
  return { json, problems };
}

function listProblems(manifest: ToolManifest, output: JsonSchema | null): ToolDefinitionProblem[] {
  const { list, limits, effect } = manifest;
  const out: ToolDefinitionProblem[] = [];
  if ((list === null) !== (limits.maxItems === null)) {
    out.push(problem(["manifest", "limits", "maxItems"], "list_limit_mismatch"));
  }
  if (!list) return out;
  if (list.holds === "rows") {
    if (effect !== "read_data") {
      out.push(problem(["manifest", "list", "holds"], "rows_without_read_data"));
    }
    if ((limits.maxItems ?? 0) > TOOL_MAX_ROWS) {
      const params = { maximum: TOOL_MAX_ROWS };
      out.push(problem(["manifest", "limits", "maxItems"], "too_many_rows", params));
    }
  }
  if (output) {
    const properties = isRecord(output.properties) ? output.properties : {};
    const node = Object.hasOwn(properties, list.field) ? properties[list.field] : undefined;
    const required = Array.isArray(output.required) && output.required.includes(list.field);
    if (!isRecord(node) || node.type !== "array" || !required) {
      out.push(problem(["manifest", "list", "field"], "unknown_list"));
    } else if (typeof node.minItems === "number" && node.minItems > 0) {
      out.push(problem(["output", list.field], "list_has_minimum"));
    }
  }
  return out;
}

export interface ToolReview {
  readonly problems: ToolDefinitionProblem[];
  /** The manifest as it came out of the review: a copy of its own. Null if it is not valid. */
  readonly manifest: ToolManifest | null;
}

/** Checks a definition against the contract, without running `run`. */
export function reviewToolDefinition(definition: unknown): ToolReview {
  if (!isRecord(definition)) {
    return { problems: [{ path: "", reason: "not_an_object", params: {} }], manifest: null };
  }
  const problems: ToolDefinitionProblem[] = [];
  const parsed = toolManifestSchema.safeParse(definition.manifest);
  if (!parsed.success) {
    problems.push(...problemsFromZod(parsed.error.issues, definition, ["manifest"]));
  }
  if (typeof definition.run !== "function") problems.push(problem(["run"], "not_a_function"));
  const input = readSchema(definition.input, ["input"], {
    travels: "input",
    describe: true,
    object: true,
  });
  const output = readSchema(definition.output, ["output"], {
    travels: "output",
    describe: false,
    object: true,
  });
  problems.push(...input.problems, ...output.problems);
  if (definition.screen !== undefined) {
    const screen = isRecord(definition.screen) ? definition.screen : {};
    if (!TOOL_SCREEN_KINDS.some((kind) => kind === screen.kind)) {
      const params = { allowed: [...TOOL_SCREEN_KINDS] };
      problems.push({ path: "/screen/kind", reason: "not_allowed", params });
    }
    const at = ["screen", "schema"];
    const options = { travels: "output", describe: false, object: false } as const;
    problems.push(...readSchema(screen.schema, at, options).problems);
  }
  if (!parsed.success) return { problems, manifest: null };

  const manifest: ToolManifest = parsed.data;
  manifest.permissions.forEach((permission, i) => {
    if (manifest.permissions.indexOf(permission) !== i) {
      problems.push(problem(["manifest", "permissions", i], "duplicate_permission"));
    }
  });
  if (
    manifest.effect === "write_draft" &&
    !manifest.permissions.some((permission) => WRITE_PERMISSIONS.includes(permission))
  ) {
    problems.push(problem(["manifest", "permissions"], "write_without_edit_permission"));
  }
  problems.push(...listProblems(manifest, output.json));
  return { problems, manifest: problems.length === 0 ? manifest : null };
}

/** The problems of a definition. Without any, it can be registered. */
export function checkToolDefinition(definition: unknown): ToolDefinitionProblem[] {
  return reviewToolDefinition(definition).problems;
}
