/**
 * What the columns of several tables bring, while a screen is open (ADR 0371): each table is asked
 * once, a few at a time, and what is no longer in sight and had not been read yet is left. What
 * costs is only read when the person says so.
 */
import type { ApiResult, ReadConfirmationAsk } from "@/lib/dataset-client";
import type { DatasetProfile, DatasetProfileInput } from "./profile";

export type ReadyProfile = Extract<DatasetProfile, { kind: "ready" }>;

export type ProfileState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly profile: ReadyProfile }
  /** It does not fit in one reading, or its source charges for each one: whoever looks decides. */
  | { readonly kind: "large" }
  | { readonly kind: "unkept" }
  /** The source says it is a large reading: nothing was read. */
  | { readonly kind: "confirm"; readonly ask: ReadConfirmationAsk }
  | { readonly kind: "failed" };

/** What is known of a table: how its reading is and, while it is read again, what was known. */
export interface KnownProfile {
  readonly state: ProfileState;
  readonly profile: ReadyProfile | null;
}

export type AskProfile = (
  datasetId: string,
  input: DatasetProfileInput,
  signal: AbortSignal,
) => Promise<ApiResult<DatasetProfile>>;

export type FoundProfiles = ReadonlyMap<string, KnownProfile>;

export interface Profiles {
  readonly subscribe: (heard: () => void) => () => void;
  readonly found: () => FoundProfiles;
  /** The tables a part of the screen has in sight, in their order. */
  readonly want: (part: string, datasetIds: readonly string[]) => void;
  /** Reads it because the person asks, with what they accepted to read if it was large. */
  readonly readNow: (
    datasetId: string,
    confirmRead?: { readonly bytesRead: number | null },
  ) => void;
  /** Whoever was asked to confirm said no. */
  readonly forget: (datasetId: string) => void;
  /** The tables may have changed meanwhile: they are asked again, with what was known in sight. */
  readonly renew: () => void;
  readonly stop: () => void;
}

/** How many tables are read at the same time: the list does not take the place of the charts. */
const AT_ONCE = 2;

function stateOf(result: ApiResult<DatasetProfile>): ProfileState {
  if (result.ok) {
    return result.value.kind === "ready"
      ? { kind: "ready", profile: result.value }
      : { kind: "large" };
  }
  if (result.reason === "nothing_kept") return { kind: "unkept" };
  if (result.confirm) return { kind: "confirm", ask: result.confirm };
  return { kind: "failed" };
}

export function createProfiles(ask: AskProfile): Profiles {
  let found: Map<string, KnownProfile> = new Map();
  const parts = new Map<string, readonly string[]>();
  const wanted = () => new Set([...parts.values()].flat());
  /** What is known of them is from before something changed. */
  const stale = new Set<string>();
  const open = new Map<string, { readonly controller: AbortController; readonly asked: boolean }>();
  const heard = new Set<() => void>();
  const put = (id: string, state: ProfileState | null) => {
    const next = new Map(found);
    if (state === null) next.delete(id);
    else {
      const profile = state.kind === "ready" ? state.profile : (found.get(id)?.profile ?? null);
      next.set(id, { state, profile });
    }
    found = next;
    for (const one of heard) one();
  };
  const start = (id: string, input: DatasetProfileInput, asked: boolean) => {
    open.get(id)?.controller.abort();
    const controller = new AbortController();
    open.set(id, { controller, asked });
    put(id, { kind: "loading" });
    void ask(id, input, controller.signal).then((result) => {
      if (open.get(id)?.controller !== controller) return;
      open.delete(id);
      put(id, stateOf(result));
      next();
    });
  };
  const next = () => {
    for (const id of wanted()) {
      if (open.size >= AT_ONCE) return;
      if (open.has(id) || (found.has(id) && !stale.has(id))) continue;
      stale.delete(id);
      start(id, {}, false);
    }
  };
  const leave = (id: string) => {
    open.get(id)?.controller.abort();
    open.delete(id);
    put(id, null);
  };
  return {
    subscribe: (one) => {
      heard.add(one);
      return () => heard.delete(one);
    },
    found: () => found,
    want: (part, ids) => {
      parts.set(part, ids);
      const still = wanted();
      for (const [id, { asked }] of [...open]) {
        // What the person asked for is read even if they look elsewhere meanwhile.
        if (!asked && !still.has(id)) leave(id);
      }
      next();
    },
    readNow: (id, confirmRead) =>
      start(id, { asked: true, again: true, ...(confirmRead ? { confirmRead } : {}) }, true),
    forget: (id) => {
      const known = found.get(id)?.profile ?? null;
      put(id, known === null ? { kind: "unkept" } : { kind: "ready", profile: known });
    },
    renew: () => {
      for (const id of found.keys()) if (!open.has(id)) stale.add(id);
      next();
    },
    stop: () => {
      parts.clear();
      for (const id of [...open.keys()]) leave(id);
    },
  };
}
