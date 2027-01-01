"use client";

/** Who vouches for each measure of what is published (ADR 0225), beside the map. */
import type { DataModel } from "@mixto/core/data-model";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelClient, PublishedMeasures } from "@/lib/model-client";
import { sameValue } from "@/lib/same-value";

/** `null`: the measure is not published as it is seen, so there is nothing to vouch for. */
export type VerificationOf = (measure: string) => {
  readonly state: "verified" | "review" | "none";
  readonly by: string | null;
} | null;

export function useVerification(
  client: ModelClient,
  modelId: string,
  model: DataModel,
  /** Which version is published: with another one, it is asked again. */
  publishedId: string | null,
) {
  const [published, setPublished] = useState<PublishedMeasures | null>(null);
  const load = useCallback(async () => {
    const response = await client.measures(modelId);
    if (response.ok) setPublished(response.value);
  }, [client, modelId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another published version is another list
  useEffect(() => {
    void load();
  }, [load, publishedId]);
  const byName = useMemo(
    () => new Map(published?.measures.map((one) => [one.name, one])),
    [published],
  );
  const of: VerificationOf = (name) => {
    const one = byName.get(name);
    if (one === undefined || !sameValue(one.measure, model.measures[name])) return null;
    const { verification } = one;
    if (verification === null) return { state: "none", by: null };
    return {
      state: verification.status === "verified" ? "verified" : "review",
      by: verification.verifiedByName,
    };
  };
  /** Vouches for it, or stops doing so. It says why if it could not. */
  const put = async (name: string, verified: boolean) => {
    const seen = byName.get(name);
    const versionId = published?.versionId ?? null;
    if (seen === undefined || versionId === null) return null;
    const { datasetVersions, workspaceSettings } = seen;
    const response = verified
      ? await client.verify(modelId, name, { versionId, datasetVersions, workspaceSettings })
      : await client.unverify(modelId, name);
    await load();
    return response.ok ? null : { code: response.code, reason: response.reason };
  };
  return { of, put };
}
