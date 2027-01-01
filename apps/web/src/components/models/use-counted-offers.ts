"use client";

/** The joins the map offers, counted one table at a time while somebody puts them in it. */
import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import { useEffect, useMemo, useState } from "react";
import { useAnswer } from "@/components/bring/use-answer";
import type { JoinProposals } from "@/lib/bring/api";
import { createBringClient } from "@/lib/bring/client";
import { countedOffers, joinQuestions } from "@/lib/model-map/counted";

export function useCountedOffers(
  slug: string,
  modelId: string,
  model: DataModel,
  /** Nobody who only looks joins anything: nothing is counted for them. */
  wanted: boolean,
): readonly DataModelRelation[] | null {
  const client = useMemo(() => createBringClient(slug), [slug]);
  const [answers, setAnswers] = useState<ReadonlyMap<string, JoinProposals | null>>(new Map());
  const questions = useMemo(() => (wanted ? joinQuestions(model) : []), [model, wanted]);
  const next = questions.find(({ key }) => !answers.has(key)) ?? null;
  const key = next?.key ?? null;
  const { value, failure } = useAnswer(key, (signal) =>
    client.joins(
      {
        table: { datasetId: next?.datasetId ?? "" },
        modelId,
        among: [...(next?.among ?? [])],
      },
      signal,
    ),
  );
  useEffect(() => {
    if (key === null || (value === null && failure === null)) return;
    setAnswers((before) => new Map(before).set(key, value));
  }, [key, value, failure]);
  return useMemo(() => countedOffers(model, questions, answers), [model, questions, answers]);
}
