/**
 * The figures of a model that is being changed (ADR 0360): what each part of the screen wants to
 * know is asked once, what nobody wants anymore is left, and what was already answered is kept while
 * the screen is open. Nothing here asks a source that charges for reading unless the person does.
 */
import { type DataModel, serializeDataModel } from "@mixto/core/data-model";
import type { DataModelPreviewDto } from "@/lib/data-model-api";
import type { ReadConfirmationAsk } from "@/lib/dataset-client";
import type { ModelProblem, ModelResult } from "@/lib/model-client";
import { type Asked, type ModelQuestion, withoutBroken } from "./questions";

export type Reading =
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly answer: DataModelPreviewDto;
      /** What is wrong with the rest of the model, which was left out to answer. */
      readonly problems: readonly ModelProblem[];
    }
  /** Reading it costs and nothing of it is kept: whoever looks decides. */
  | { readonly kind: "unkept" }
  /** The source says it is a large reading: nothing was read. */
  | { readonly kind: "confirm"; readonly ask: ReadConfirmationAsk }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly reason: string | null;
      readonly problems: readonly ModelProblem[];
    };

export interface PreviewRequest {
  readonly document: DataModel;
  readonly question: ModelQuestion;
  readonly unasked: boolean;
  readonly confirmRead?: { readonly bytesRead: number | null };
}
export type Preview = (
  request: PreviewRequest,
  signal: AbortSignal,
) => Promise<ModelResult<DataModelPreviewDto>>;

const plain = <T extends object>(map: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(map).map(([name, piece]) => {
      const {
        label: _label,
        description: _description,
        ...rest
      } = piece as T & {
        label?: string;
        description?: string;
      };
      return [name, rest as T];
    }),
  );

/** The model without what its pieces are called: writing a name does not ask for anything again. */
export const unnamed = (model: DataModel): DataModel => ({
  ...model,
  tables: plain(model.tables),
  relations: plain(model.relations),
  dimensions: plain(model.dimensions),
  hierarchies: plain(model.hierarchies),
  measures: plain(model.measures),
});

const keys = new WeakMap<Asked, string>();
/** Two that ask the same of the same have the same key. */
export function keyOf(asked: Asked): string {
  const known = keys.get(asked);
  if (known !== undefined) return known;
  const key = JSON.stringify([serializeDataModel(unnamed(asked.document)), asked.question]);
  keys.set(asked, key);
  return key;
}

/** How many times what is wrong is taken out to ask for the rest. */
const REPAIRS = 4;

/** The figures that can be had: of a model with something wrong, those of what is not. */
export async function read(
  preview: Preview,
  asked: Asked,
  how: Pick<PreviewRequest, "unasked" | "confirmRead">,
  signal: AbortSignal,
): Promise<Reading> {
  let document = unnamed(asked.document);
  let { question } = asked;
  let problems: readonly ModelProblem[] = [];
  for (let turn = 0; turn < REPAIRS; turn += 1) {
    const result = await preview({ document, question, ...how }, signal);
    if (result.ok) return { kind: "ready", answer: result.value, problems };
    if (result.reason === "nothing_kept") return { kind: "unkept" };
    if (result.confirm) return { kind: "confirm", ask: result.confirm };
    if (result.reason !== "invalid_model" || !result.problems?.length) {
      return { kind: "failed", code: result.code, reason: result.reason, problems };
    }
    problems = [...problems, ...result.problems];
    const left = withoutBroken(document, problems);
    const measures = question.measures.filter((name) => left.measures[name] !== undefined);
    const cuts = new Set([...Object.keys(left.dimensions), left.time?.dimension]);
    const whole = (question.by ?? []).every((one) => cuts.has(one.dimension));
    if (left === document || measures.length === 0 || !whole) break;
    document = left;
    question = { ...question, measures };
  }
  return { kind: "failed", code: "validation_failed", reason: "invalid_model", problems };
}

const LOADING: Reading = { kind: "loading" };
/** How many answers are kept: going back to what was seen a moment ago reads nothing. */
const KEPT = 200;

export type Found = ReadonlyMap<string, Reading>;

export interface Readings {
  readonly subscribe: (heard: () => void) => () => void;
  readonly found: () => Found;
  /** What a part of the screen wants to know now; what it no longer wants is left. */
  readonly want: (part: string, asked: readonly Asked[]) => void;
  /** Reads it because the person asks, with what they accepted to read if it was large. */
  readonly readNow: (asked: Asked, confirmRead?: { readonly bytesRead: number | null }) => void;
  /** Whoever was asked to confirm said no: it goes back to not being read. */
  readonly forget: (asked: Asked) => void;
  readonly stop: () => void;
}

export function createReadings(preview: Preview): Readings {
  let found = new Map<string, Reading>();
  const heard = new Set<() => void>();
  const wanted = new Map<string, readonly string[]>();
  const open = new Map<string, AbortController>();
  const put = (change: (next: Map<string, Reading>) => void) => {
    const next = new Map(found);
    change(next);
    for (const key of next.keys()) {
      if (next.size <= KEPT) break;
      if (!open.has(key)) next.delete(key);
    }
    found = next;
    for (const one of heard) one();
  };
  const start = (asked: Asked, how: Pick<PreviewRequest, "unasked" | "confirmRead">) => {
    const key = keyOf(asked);
    open.get(key)?.abort();
    const controller = new AbortController();
    open.set(key, controller);
    put((next) => next.set(key, LOADING));
    void read(preview, asked, how, controller.signal).then((reading) => {
      if (open.get(key) !== controller) return;
      open.delete(key);
      put((next) => next.set(key, reading));
    });
  };
  const leave = (key: string) => {
    const controller = open.get(key);
    if (controller === undefined) return;
    open.delete(key);
    controller.abort();
    put((next) => next.delete(key));
  };
  return {
    subscribe: (one) => {
      heard.add(one);
      return () => heard.delete(one);
    },
    found: () => found,
    want: (part, asked) => {
      const before = wanted.get(part) ?? [];
      wanted.set(part, asked.map(keyOf));
      const still = new Set([...wanted.values()].flat());
      for (const key of before) if (!still.has(key)) leave(key);
      for (const one of asked) if (!found.has(keyOf(one))) start(one, { unasked: true });
    },
    readNow: (asked, confirmRead) =>
      start(asked, { unasked: false, ...(confirmRead ? { confirmRead } : {}) }),
    forget: (asked) => put((next) => next.set(keyOf(asked), { kind: "unkept" })),
    stop: () => {
      for (const key of [...open.keys()]) leave(key);
      wanted.clear();
    },
  };
}

/**
 * Of a question with several measures that fails, each half on its own: one that cannot be
 * calculated does not take the others with it.
 */
export function halved(asked: readonly Asked[], found: Found): Asked[] {
  return asked.flatMap((one): Asked[] => {
    const reading = found.get(keyOf(one));
    const { measures } = one.question;
    const alone = measures.length < 2;
    if (alone || reading?.kind !== "failed" || reading.code === "network") return [one];
    const middle = Math.ceil(measures.length / 2);
    return halved(
      [measures.slice(0, middle), measures.slice(middle)].map((part) => halfOf(one, part)),
      found,
    );
  });
}

const halves = new WeakMap<Asked, Map<string, Asked>>();
/** The same half is the same object: what is known of it is not worked out again. */
function halfOf(asked: Asked, measures: readonly string[]): Asked {
  const known = halves.get(asked) ?? new Map<string, Asked>();
  halves.set(asked, known);
  const key = measures.join("\n");
  const half = known.get(key) ?? { ...asked, question: { ...asked.question, measures } };
  known.set(key, half);
  return half;
}
