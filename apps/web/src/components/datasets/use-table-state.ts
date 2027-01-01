"use client";

import { useEffect, useState } from "react";
import type { CacheSettingsDto } from "@/lib/cache-api";
import type { DatasetClient } from "@/lib/dataset-client";

/** How a table is read today: from its source, with the policy that rules, or from a copy. */
export interface TableReading {
  readonly saved: boolean;
  /** `null` in a table made from others, which has no policy, or if it could not be read. */
  readonly policy: CacheSettingsDto["effective"]["policy"] | null;
}

/** `changes`: it goes up when how it is read was changed from here. */
export function useTableReading(
  client: DatasetClient,
  datasetId: string,
  derived: boolean,
  changes: number,
): TableReading | null {
  const [reading, setReading] = useState<TableReading | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing it asks for it again
  useEffect(() => {
    let live = true;
    void Promise.all([
      client.saved(datasetId),
      derived ? null : client.cacheSettings(datasetId),
    ]).then(([saved, cache]) => {
      if (!live) return;
      setReading({
        saved: saved.ok && saved.value.settings.enabled,
        policy: cache?.ok ? cache.value.effective.policy : null,
      });
    });
    return () => {
      live = false;
    };
  }, [client, datasetId, derived, changes]);
  return reading;
}

/** The moment it is, minute by minute: how long ago something was read goes on being true. */
export function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
