"use client";

/**
 * A model while it is being changed (ADR 0360): what is written, what can be undone of it, and how it
 * is saved and published.
 */
import type { DataModel, DataModelMeasure } from "@mixto/core/data-model";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { leavesPage } from "@/lib/leave-guard";
import type {
  ModelClient,
  ModelDraftDto,
  ModelDto,
  ModelProblem,
  ModelVersionDto,
} from "@/lib/model-client";
import { changed, redone, startEditing, undone, withMeasure } from "@/lib/model-map/changes";
import { sameValue } from "@/lib/same-value";
import { usePublishImpact } from "../publish-impact-dialog";

export type ModelMessage =
  | { readonly tone: "success"; readonly key: "draftSaved" }
  | {
      readonly tone: "success";
      readonly key: "publishedNow" | "unchanged" | "restored";
      readonly number: number;
    }
  | { readonly tone: "danger"; readonly code: string; readonly reason: string | null };

/** A measure as it is being written, before it stays in the model. */
export interface MeasureTrial {
  readonly name: string;
  readonly measure: DataModelMeasure;
}

export interface SavedModel {
  readonly model: ModelDto;
  readonly draft: ModelDraftDto;
  readonly versions: readonly ModelVersionDto[];
}

export function useModelDraft(client: ModelClient, initial: SavedModel, leaveQuestion: string) {
  const modelId = initial.model.id;
  // They go together: what is seen and the last snapshot the server has.
  const [{ edited, saved }, setDocument] = useState(() => ({
    edited: startEditing(initial.draft.document),
    saved: JSON.stringify(initial.draft.document),
  }));
  const model = edited.now;
  const [written, setWritten] = useState<MeasureTrial | null>(null);
  const trial =
    written === null || sameValue(model.measures[written.name], written.measure) ? null : written;
  /** The model with what is being written in it: what is seen, and what is saved. */
  const seen = useMemo(
    () => (trial === null ? model : withMeasure(model, trial.name, trial.measure)),
    [model, trial],
  );
  /** Changes the model. `about`: what is being typed, so that its letters are undone together. */
  const edit = useCallback(
    (next: DataModel, about: string | null = null) =>
      setDocument((now) => ({ ...now, edited: changed(now.edited, next, about, Date.now()) })),
    [],
  );
  const undo = useCallback(
    () => setDocument((now) => ({ ...now, edited: undone(now.edited) })),
    [],
  );
  const redo = useCallback(
    () => setDocument((now) => ({ ...now, edited: redone(now.edited) })),
    [],
  );
  /** Why the server did not accept the last thing sent to it. */
  const [rejected, setRejected] = useState<readonly ModelProblem[] | null>(null);
  const [draft, setDraft] = useState(initial.draft);
  const [info, setInfo] = useState(initial.model);
  const [versions, setVersions] = useState(initial.versions);
  const [busy, setBusy] = useState<"save" | "publish" | null>(null);
  const [message, setMessage] = useState<ModelMessage | null>(null);
  /** There is an action in progress: another does not start until it finishes. */
  const working = useRef(false);
  const dirty = JSON.stringify(seen) !== saved;
  useLeaveGuard(dirty, leaveQuestion);
  const { pending: impact, check: checkImpact, close: closeImpact } = usePublishImpact();

  const guarded = async (what: "save" | "publish", work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setMessage(null);
    try {
      await work();
    } finally {
      working.current = false;
      setBusy(null);
    }
  };
  const fail = (failure: {
    code: string;
    reason: string | null;
    problems?: readonly ModelProblem[] | undefined;
  }) => {
    setRejected(failure.problems ?? null);
    setMessage({ tone: "danger", code: failure.code, reason: failure.reason });
  };
  /**
   * Takes what the server returned. If the person kept changing meanwhile (it is no longer what was
   * sent), theirs stays and appears as an unsaved change.
   */
  const adopt = (next: ModelDraftDto, sent: DataModel) => {
    setDraft(next);
    setRejected(null);
    setDocument((now) => ({
      edited:
        now.edited.now === sent && JSON.stringify(sent) !== JSON.stringify(next.document)
          ? changed(now.edited, next.document, null, Date.now())
          : now.edited,
      saved: JSON.stringify(next.document),
    }));
  };
  /** Saves if it changed and returns the revision; `null` if it could not, and the screen says why. */
  const write = async (): Promise<number | null> => {
    if (!dirty) return draft.revision;
    if (trial !== null) edit(seen);
    const response = await client.saveDraft(modelId, {
      document: seen,
      expectedRevision: draft.revision,
    });
    if (!response.ok) {
      fail(response);
      return null;
    }
    adopt(response.value, seen);
    return response.value.revision;
  };
  const refresh = async () => {
    const [nextInfo, nextVersions] = await Promise.all([
      client.load(modelId),
      client.versions(modelId),
    ]);
    if (nextInfo.ok) setInfo(nextInfo.value);
    if (nextVersions.ok) setVersions(nextVersions.value);
  };

  const save = () =>
    guarded("save", async () => {
      if ((await write()) !== null) setMessage({ tone: "success", key: "draftSaved" });
    });
  /** `warned`: the person already saw what stops working. */
  const publish = (warned = false): Promise<void> =>
    guarded("publish", async () => {
      const revision = await write();
      if (revision === null) return;
      if (!warned && !(await checkImpact(client.impact(modelId), () => void publish(true)))) return;
      const response = await client.saveVersion(modelId, {
        note: null,
        publish: true,
        expectedRevision: revision,
      });
      if (!response.ok) return fail(response);
      await refresh();
      const { version, created } = response.value;
      setDraft((now) => ({ ...now, baseVersionId: version.id, dirty: false }));
      setMessage({
        tone: "success",
        key: created ? "publishedNow" : "unchanged",
        number: version.number,
      });
    });
  const publishVersion = (version: ModelVersionDto, warned = false): Promise<void> =>
    guarded("publish", async () => {
      const again = () => void publishVersion(version, true);
      if (!warned && !(await checkImpact(client.impact(modelId, version.id), again))) return;
      const response = await client.publish(modelId, version.id);
      if (!response.ok) return fail(response);
      await refresh();
      setMessage({ tone: "success", key: "publishedNow", number: version.number });
    });
  const restore = (version: ModelVersionDto, force: boolean) =>
    guarded("save", async () => {
      const response = await client.restore(modelId, version.id, force);
      if (!response.ok) return fail(response);
      adopt(response.value, model);
      setMessage({ tone: "success", key: "restored", number: version.number });
    });

  return {
    model,
    seen,
    /** A measure is being written and it is not in the model yet. */
    trying: trial !== null,
    tryOut: setWritten,
    edit,
    undo: edited.before.length > 0 ? undo : null,
    redo: edited.after.length > 0 ? redo : null,
    dirty,
    /** Something here is not in the published version. */
    unpublished: dirty || draft.dirty,
    /** What was wrong the last time the server saw it; of what was changed since, nothing is known. */
    problems: rejected ?? (dirty ? [] : draft.problems),
    info,
    versions,
    busy,
    message,
    dismiss: () => setMessage(null),
    save,
    publish,
    publishVersion,
    restore,
    impact,
    closeImpact,
  };
}

/**
 * With unsaved changes, leaving asks to confirm: the browser warns on closing or reloading, and a
 * link of the app itself asks before changing screen.
 */
function useLeaveGuard(dirty: boolean, question: string): void {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const ask = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const link = {
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute("download"),
      };
      if (!leavesPage(event, link, window.location.href)) return;
      if (window.confirm(question)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, [dirty, question]);
}
