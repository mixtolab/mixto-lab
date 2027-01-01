"use client";

/**
 * The figures of the map of a model (ADR 0360): what each measure gives today and how many rows each
 * table has. While something is being asked again, what was known stays in sight.
 */
import type { DataModel } from "@mixto/core/data-model";
import type { FormatEnvironment } from "@mixto/core/format";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModelClient, ModelProblem } from "@/lib/model-client";
import { askPublished } from "@/lib/model-map/ask-published";
import { figuresSaid, figureText } from "@/lib/model-map/figure-text";
import { type Asked, figures as figuresOf, rowCounts } from "@/lib/model-map/questions";
import {
  createReadings,
  type Found,
  halved,
  keyOf,
  type Reading,
  type Readings,
} from "@/lib/model-map/readings";

/** How long nothing is changed before asking: whoever types a formula does not ask at each letter. */
const WAIT_MS = 250;

export interface Desk {
  readonly readings: Readings;
  readonly found: Found;
}

/** `published`: whoever looks does not change the model, so it is asked what is published of it. */
export function useReadings(
  client: ModelClient,
  modelId: string,
  published: DataModel | null = null,
): Desk {
  const [readings] = useState(() =>
    createReadings(
      published === null
        ? (request, signal) => client.preview(modelId, request, signal)
        : askPublished(client, modelId, published),
    ),
  );
  const found = useSyncExternalStore(readings.subscribe, readings.found, readings.found);
  useEffect(() => () => readings.stop(), [readings]);
  return { readings, found };
}

/** Asks for something while it is wanted, and tells how each part of it is. */
export function useAnswers(
  { readings, found }: Desk,
  part: string,
  asked: readonly Asked[],
): readonly (Reading | undefined)[] {
  const asking = useRef(false);
  useEffect(() => {
    // The first time there is nothing to wait for.
    const timer = setTimeout(() => readings.want(part, asked), asking.current ? WAIT_MS : 0);
    asking.current = true;
    return () => clearTimeout(timer);
  }, [readings, part, asked]);
  useEffect(() => () => readings.want(part, []), [readings, part]);
  return asked.map((one) => found.get(keyOf(one)));
}

export interface TableCount {
  readonly text: string | null;
  readonly rows: number | null;
  /** When it left its source; `null` if it was read just now or is not known. */
  readonly readAt: string | null;
}

export interface ModelFigures {
  readonly measures: ReadonlyMap<string, string>;
  readonly tables: ReadonlyMap<string, TableCount>;
  /** The measures that could not be calculated; one that gives nothing is not of these. */
  readonly failed: ReadonlySet<string>;
  /** Some of it is still on its way: what is missing is not known yet, it is not that there is none. */
  readonly reading: boolean;
  /** What the server says is wrong with the model as it is; `null` if it has not said yet. */
  readonly problems: readonly ModelProblem[] | null;
  /** What was not read because it costs, or because it is a large reading. */
  readonly waiting: readonly { readonly asked: Asked; readonly reading: Reading }[];
}

const isWaiting = (reading: Reading | undefined): reading is Reading =>
  reading?.kind === "unkept" || reading?.kind === "confirm";

export function useModelFigures(
  desk: Desk,
  model: DataModel,
  environment: FormatEnvironment,
  /** Only of these; the same object while they do not change. */
  only?: { readonly measures: readonly string[]; readonly tables: readonly string[] },
): ModelFigures {
  const { found } = desk;
  const whole = useMemo(() => figuresOf(model, only?.measures), [model, only]);
  const asked = useMemo(() => halved(whole, found), [whole, found]);
  const answers = useAnswers(desk, "figures", asked);
  const counts = useMemo(() => Object.entries(rowCounts(model, only?.tables)), [model, only]);
  const countsAsked = useMemo(() => counts.map(([, one]) => one), [counts]);
  const counted = useAnswers(desk, "counts", countsAsked);

  const { measures, failed } = figuresSaid(environment, asked, answers);
  const tables = new Map<string, TableCount>();
  counts.forEach(([table], at) => {
    const reading = counted[at];
    if (reading?.kind !== "ready") return;
    const { columns, rows, saved } = reading.answer;
    const value = rows[0]?.[0];
    tables.set(table, {
      text: figureText(environment, columns[0], value),
      rows: value === null || value === undefined ? null : Number(value),
      readAt: saved?.readAt ?? null,
    });
  });
  const said = answers.flatMap((reading) =>
    reading?.kind === "ready" || reading?.kind === "failed" ? [reading] : [],
  );
  const problems =
    answers.length === 0 || said.length === 0
      ? null
      : [
          ...new Map(
            said
              .flatMap((reading) => reading.problems)
              .map((one) => [`${one.path} ${one.reason}`, one]),
          ).values(),
        ];

  // What was known goes on being seen until the new one arrives.
  const settled = [...answers, ...counted].every(
    (reading) => reading !== undefined && reading.kind !== "loading",
  );
  const now: Pick<ModelFigures, "measures" | "tables" | "problems"> = {
    measures,
    tables,
    problems,
  };
  const [kept, setKept] = useState(now);
  const text = settled ? JSON.stringify([[...measures], [...tables], problems]) : null;
  const last = useRef(text);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is what `now` says
  useEffect(() => {
    if (text === null || text === last.current) return;
    last.current = text;
    setKept(now);
  }, [text]);
  return {
    measures: settled ? measures : new Map([...kept.measures, ...measures]),
    tables: settled ? tables : new Map([...kept.tables, ...tables]),
    failed,
    reading: !settled,
    problems: settled ? problems : (problems ?? kept.problems),
    waiting: [
      ...asked.map((one, at) => ({ asked: one, reading: answers[at] })),
      ...countsAsked.map((one, at) => ({ asked: one, reading: counted[at] })),
    ].flatMap(({ asked: one, reading }) => (isWaiting(reading) ? [{ asked: one, reading }] : [])),
  };
}
