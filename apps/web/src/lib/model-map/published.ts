/**
 * What is published of the models a screen shows, with the figures of their measures (ADR 0371). The
 * document of each one and its readings are kept while the screen is open.
 */
import type { DataModel } from "@mixto/core/data-model";
import type { ModelClient } from "@/lib/model-client";
import type { ModelPage } from "./pages";
import { createReadings, type Found, type Readings } from "./readings";

export interface PublishedModel {
  /** `undefined`: it is on its way. `null`: it could not be had. */
  readonly document: DataModel | null | undefined;
  readonly readings: Readings;
  /** What was known before renewing: it is what is seen while it is read again. */
  readonly before: Found;
  /** The pages that use it; `undefined` while nobody asked for them or they are on their way. */
  readonly pages: readonly ModelPage[] | undefined;
}

export interface PublishedModels {
  readonly subscribe: (heard: () => void) => () => void;
  /** The same object while nothing of it changes. */
  readonly of: (modelId: string) => PublishedModel;
  /** Asks for the document of a model, if nobody has since it was renewed. */
  readonly want: (modelId: string) => void;
  readonly wantPages: (modelId: string) => void;
  /**
   * Something may have been published meanwhile: everything is asked again when it is wanted, with
   * what was known in sight.
   */
  readonly renew: () => void;
  /** Measures just published in it: they are there before it is read again. */
  readonly grow: (modelId: string, measures: DataModel["measures"]) => void;
  readonly stop: () => void;
}

export function createPublishedModels(
  client: Pick<ModelClient, "published" | "figures" | "pages">,
): PublishedModels {
  const models = new Map<string, PublishedModel>();
  /** What was asked for since it was renewed. */
  const asked = new Set<string>();
  const heard = new Set<() => void>();
  const tell = () => {
    for (const one of heard) one();
  };
  const readingsOf = (modelId: string) =>
    createReadings((request, signal) => client.figures(modelId, request, signal));
  const of = (modelId: string): PublishedModel => {
    const known = models.get(modelId);
    if (known !== undefined) return known;
    const fresh: PublishedModel = {
      document: undefined,
      pages: undefined,
      readings: readingsOf(modelId),
      before: new Map(),
    };
    models.set(modelId, fresh);
    return fresh;
  };
  /** Once for each thing of a model, and what it says is of that model as it was asked. */
  const ask = (
    modelId: string,
    what: "document" | "pages",
    read: (own: () => PublishedModel) => Promise<Partial<PublishedModel>>,
  ) => {
    const { readings } = of(modelId);
    const key = `${what} ${modelId}`;
    if (asked.has(key)) return;
    asked.add(key);
    void read(() => of(modelId)).then((found) => {
      const own = models.get(modelId);
      // What was asked for before renewing is of another version.
      if (own?.readings !== readings) return;
      models.set(modelId, { ...own, ...found });
      tell();
    });
  };
  const stop = () => {
    for (const { readings } of models.values()) readings.stop();
    asked.clear();
  };
  return {
    subscribe: (one) => {
      heard.add(one);
      return () => heard.delete(one);
    },
    of,
    want: (modelId) =>
      ask(modelId, "document", async (own) => {
        const result = await client.published(modelId);
        return { document: result.ok ? result.value : (own().document ?? null) };
      }),
    wantPages: (modelId) =>
      ask(modelId, "pages", async (own) => {
        const result = await client.pages(modelId);
        return { pages: result.ok ? result.value.pages : (own().pages ?? []) };
      }),
    renew: () => {
      for (const [modelId, own] of models) {
        const ready = [...own.readings.found()].filter(([, one]) => one.kind === "ready");
        models.set(modelId, {
          // One that could not be had is asked for as if it were the first time.
          document: own.document ?? undefined,
          pages: own.pages,
          readings: readingsOf(modelId),
          before: new Map([...own.before, ...ready]),
        });
        own.readings.stop();
      }
      asked.clear();
      tell();
    },
    grow: (modelId, measures) => {
      const own = models.get(modelId);
      if (!own?.document) return;
      const document = { ...own.document, measures: { ...own.document.measures, ...measures } };
      models.set(modelId, { ...own, document });
      tell();
    },
    stop,
  };
}
