"use client";

/**
 * What the data beside the page brings (ADR 0371): each column of the tables in sight and the
 * figures of the measures of a model. Each thing is asked when it is seen, and kept while the
 * editor is open.
 */
import { emptyDataModel } from "@mixto/core/data-model";
import type { FormatEnvironment } from "@mixto/core/format";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Desk, useAnswers } from "@/components/models/use-model-figures";
import type { ColumnProfile } from "@/lib/column-profile/profile";
import { createProfiles, type FoundProfiles, type Profiles } from "@/lib/column-profile/profiles";
import { createDatasetClient } from "@/lib/dataset-client";
import { createModelClient, type ModelClient } from "@/lib/model-client";
import { figuresSaid } from "@/lib/model-map/figure-text";
import { createPublishedModels, type PublishedModels } from "@/lib/model-map/published";
import { type Asked, figures as figuresOf, formulaFigures } from "@/lib/model-map/questions";
import { type Found, halved, keyOf, type Reading } from "@/lib/model-map/readings";
import type { DocumentObject, EditorDataset, EditorModel } from "@/lib/page-editor/model";
import { formulasOver } from "@/lib/page-editor/page-measures";

export interface DataBrings {
  readonly client: ModelClient;
  readonly profiles: Profiles;
  readonly models: PublishedModels;
  /** How the workspace writes numbers, amounts and dates. */
  readonly environment: FormatEnvironment;
}

/** How long the charts of the page have to ask first: what they show is what the page is for. */
const AFTER_THE_PAGE_MS = 400;

export function useDataBrings(
  slug: string,
  { locale, timeZone, currency }: FormatEnvironment,
  /** With other ones, something was prepared meanwhile. */
  { datasets, models }: { datasets: readonly EditorDataset[]; models: readonly EditorModel[] },
): DataBrings {
  const [stores] = useState(() => {
    const datasetClient = createDatasetClient(slug);
    const client = createModelClient(slug);
    return {
      client,
      profiles: createProfiles((id, input, signal) => datasetClient.profile(id, input, signal)),
      models: createPublishedModels(client),
    };
  });
  const seen = useRef({ datasets, models });
  useEffect(() => {
    const { datasets: before, models: old } = seen.current;
    seen.current = { datasets, models };
    if (before !== datasets) stores.profiles.renew();
    if (before !== datasets || old !== models) stores.models.renew();
  }, [stores, datasets, models]);
  useEffect(
    () => () => {
      stores.profiles.stop();
      stores.models.stop();
    },
    [stores],
  );
  return useMemo(
    () => ({
      ...stores,
      environment: {
        locale,
        ...(timeZone === undefined ? {} : { timeZone }),
        ...(currency === undefined ? {} : { currency }),
      },
    }),
    [stores, locale, timeZone, currency],
  );
}

/** Those of the tables in sight. A table that asks for a value before it is read says nothing. */
export function useProfiles(
  { profiles }: DataBrings,
  part: "list" | "map" | "measure",
  datasets: readonly (EditorDataset | undefined)[],
): FoundProfiles {
  const found = useSyncExternalStore(profiles.subscribe, profiles.found, profiles.found);
  const ids = [
    ...new Set(
      datasets.flatMap((one) =>
        one === undefined || one.parameters.some((parameter) => parameter.needsValue)
          ? []
          : [one.id],
      ),
    ),
  ].join(" ");
  const started = useRef(false);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        started.current = true;
        profiles.want(part, ids === "" ? [] : ids.split(" "));
      },
      started.current ? 0 : AFTER_THE_PAGE_MS,
    );
    return () => clearTimeout(timer);
  }, [profiles, part, ids]);
  useEffect(() => () => profiles.want(part, []), [profiles, part]);
  return found;
}

export const profileOf = (
  found: FoundProfiles,
  datasetId: string | null,
  column: string | null,
): ColumnProfile | null =>
  datasetId === null || column === null
    ? null
    : (found.get(datasetId)?.profile?.columns.find((one) => one.name === column) ?? null);

const NOTHING = emptyDataModel();
const NO_ONE = () => () => {};

export interface PublishedFigures {
  readonly measures: ReadonlyMap<string, string>;
  readonly failed: ReadonlySet<string>;
  readonly reading: boolean;
  /** What was not read because it costs, or because it is a large reading. */
  readonly waiting: readonly { readonly asked: Asked; readonly reading: Reading }[];
  readonly desk: Desk | null;
}

/** What is published of a model, and where what is asked of it is answered. */
export function usePublishedModel({ models }: DataBrings, modelId: string | null) {
  const at = () => (modelId === null ? null : models.of(modelId));
  const published = useSyncExternalStore(models.subscribe, at, at);
  useEffect(() => {
    if (modelId === null || published === null) return;
    const timer = setTimeout(() => models.want(modelId), AFTER_THE_PAGE_MS);
    return () => clearTimeout(timer);
  }, [models, modelId, published]);
  const readings = published?.readings ?? null;
  const found = useSyncExternalStore(
    readings?.subscribe ?? NO_ONE,
    readings?.found ?? noReadings,
    readings?.found ?? noReadings,
  );
  const desk = useMemo<Desk>(
    () => ({ readings: readings ?? NO_READINGS, found }),
    [readings, found],
  );
  return { published, desk };
}

/** What is published of a model and what its measures give today, with those of the page over it. */
export function usePublished(
  brings: DataBrings,
  modelId: string | null,
  page: DocumentObject | null,
) {
  const { published, desk } = usePublishedModel(brings, modelId);
  const { found } = desk;
  const document = published?.document ?? null;
  const written = JSON.stringify(modelId === null ? {} : formulasOver(page, modelId));
  const whole = useMemo(
    () =>
      document === null
        ? figuresOf(NOTHING)
        : [...figuresOf(document), ...formulaFigures(document, JSON.parse(written))],
    [document, written],
  );
  const asked = useMemo(() => halved(whole, found), [whole, found]);
  const now = useAnswers(desk, "figures", asked);
  const before = published?.before ?? EMPTY;
  // While it is read again, what the same question gave before stays in sight.
  const answers = now.map((one, position) =>
    one === undefined || one.kind === "loading" ? (known(before, asked[position]) ?? one) : one,
  );
  const figures: PublishedFigures = {
    ...figuresSaid(brings.environment, asked, answers),
    reading:
      modelId !== null &&
      (published?.document === undefined ||
        answers.some((one) => one === undefined || one.kind === "loading")),
    waiting: asked.flatMap((one, position) => {
      const reading = answers[position];
      const waits = reading?.kind === "unkept" || reading?.kind === "confirm";
      return waits ? [{ asked: one, reading }] : [];
    }),
    desk: published === null ? null : desk,
  };
  return { published, figures };
}

const known = (before: Found, asked: Asked | undefined) =>
  asked === undefined ? undefined : before.get(keyOf(asked));
const EMPTY: Found = new Map();
const noReadings = () => EMPTY;
/** With no model, nobody asks for anything. */
const NO_READINGS: Desk["readings"] = {
  subscribe: NO_ONE,
  found: noReadings,
  want: () => {},
  readNow: () => {},
  forget: () => {},
  stop: () => {},
};
