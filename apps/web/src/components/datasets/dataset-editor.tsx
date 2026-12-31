"use client";

import type { DatasetDefinition, DatasetParameter } from "@mixto/core";
import { Play, Save, Square } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { PageHeader } from "@/components/page-header";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { tabItemClass } from "@/components/tabs";
import type { Messages } from "@/i18n/messages";
import type { PolicyFormState, StaleFormState } from "@/lib/cache-policy-form";
import { createCatalogLookup } from "@/lib/catalog-client";
import { createDataAccessClient } from "@/lib/data-access-client";
import { type AccessDraft, EMPTY_ACCESS_DRAFT, unsavedClasses } from "@/lib/data-access-form";
import {
  type ChainDatasetDto,
  type ConnectionChoiceDto,
  type DatasetSummaryDto,
  type EditorDto,
  measuredColumns,
  type RunResponseDto,
  type VersionSummaryDto,
} from "@/lib/dataset-api";
import { referenceCatalog } from "@/lib/dataset-chain";
import {
  type ApiFailure,
  createDatasetClient,
  type ErrorKey,
  errorKey,
  type ReadConfirmationAsk,
  type RunFailureDetails,
} from "@/lib/dataset-client";
import { leavesPage } from "@/lib/leave-guard";
import { workspaceHref } from "@/lib/nav";
import {
  buildRunParams,
  definitionProblems,
  type RunInputs,
  undeclaredParameters,
} from "@/lib/parameter-form";
import type { SavedFormState } from "@/lib/saved-form";
import { helpText } from "@/lib/source-help";
import { noDraft, type TabDraft } from "@/lib/tab-draft";
import { AccessPanel } from "./access-panel";
import { CachePolicyForm } from "./cache-policy-form";
import { ColumnsPanel } from "./columns-panel";
import { DateReview, withDateUnit } from "./date-unit";
import { type DetailsFields, DetailsForm } from "./details-form";
import {
  EstimateNotice,
  type EstimateState,
  estimateStateOf,
  ReadConfirmNotice,
} from "./estimate-notice";
import { ParametersPanel } from "./parameters-panel";
import { ResultsGrid } from "./results-grid";
import { RunHistory } from "./run-history";
import { CacheInfo, RunFailureList, StaleNotice } from "./run-info";
import { RunParameters } from "./run-parameters";
import { SaveVersionForm } from "./save-version-form";
import { SavedDatasetPanel } from "./saved-dataset-panel";
import { SchemaChangeNotice } from "./schema-change-notice";
import { SourcesPanel } from "./sources-panel";
import { SqlEditor } from "./sql-editor";
import { type CutDefaults, SummaryPanel } from "./summary-panel";
import { VersionsPanel } from "./versions-panel";

const TABS = [
  "results",
  "sources",
  "parameters",
  "columns",
  "summary",
  "cache",
  "saved",
  "runs",
  "versions",
  "details",
] as const;
type Tab = (typeof TABS)[number];

type NoticeKey = keyof Messages["datasets"]["notices"];

/**
 * What the notice strip says: a text of `datasets.notices`, or an error of the server, with what
 * the query engine told about it.
 */
type Notice =
  | { kind: "ok" | "error"; key: NoticeKey; values?: Record<string, string | number> }
  | { kind: "error"; error: ErrorKey; run?: RunFailureDetails };

/** The notice of a failure, with the engine details if it brings them. */
const failureNotice = (key: ErrorKey, failure: Pick<ApiFailure, "run">): Notice =>
  failure.run ? { kind: "error", error: key, run: failure.run } : { kind: "error", error: key };

/**
 * The data access tab (ADR 0273). It is not in `TABS` because not everyone who edits sees it: only
 * whoever administers access. It goes after the columns one, which is what it is about.
 */
const ACCESS_TAB = "access";
type EditorTab = Tab | typeof ACCESS_TAB;
const TABS_WITH_ACCESS: readonly EditorTab[] = TABS.flatMap((id): EditorTab[] =>
  id === "columns" ? [id, ACCESS_TAB] : [id],
);

export function DatasetEditor({
  slug,
  initial,
  currentUserId,
  cutDefaults,
  canManageAccess,
}: {
  slug: string;
  initial: EditorDto;
  /** Who edits: the history says "by you" on their runs and filters theirs. */
  currentUserId: string;
  /** What a new date cutoff in «Resumen de» starts with: what the workspace says. */
  cutDefaults: CutDefaults;
  /** Whoever edits also administers data access: they see the column classes tab. */
  canManageAccess: boolean;
}) {
  const t = useTranslations("datasets");
  const locale = useLocale();
  const client = useMemo(() => createDatasetClient(slug), [slug]);
  const accessClient = useMemo(() => createDataAccessClient(slug), [slug]);
  const datasetId = initial.dataset.id;

  const [dataset, setDataset] = useState<DatasetSummaryDto>(initial.dataset);
  const [connections] = useState<ConnectionChoiceDto[]>(initial.connections);
  const [versions, setVersions] = useState<VersionSummaryDto[]>(initial.versions);
  const [query, setQuery] = useState(initial.draft.query);
  const [definition, setDefinition] = useState<DatasetDefinition>(initial.draft.definition);
  const [reviewDates, setReviewDates] = useState(true);
  const [review, setReview] = useState<{
    query: string;
    suggestions: NonNullable<RunResponseDto["dateSuggestions"]>;
  } | null>(null);
  const [revision, setRevision] = useState(initial.draft.revision);
  const [saved, setSaved] = useState(() => ({
    query: initial.draft.query,
    definition: JSON.stringify(initial.draft.definition),
  }));
  const [draftMeta, setDraftMeta] = useState({
    dirty: initial.draft.dirty,
    publishedChanged: initial.draft.publishedChanged,
  });
  // It reads from other saved datasets and not from a connection (ADR 0275).
  const derived = initial.dataset.connectionId === null;
  const [tab, setTab] = useState<EditorTab>(
    derived && initial.draft.definition.references.length === 0 ? "sources" : "results",
  );
  /** How many times the person chose a tab (see `resultsUnlessMoved`). */
  const tabChoices = useRef(0);
  const tabs: readonly EditorTab[] = (canManageAccess ? TABS_WITH_ACCESS : TABS).filter((id) =>
    derived ? id !== "cache" : id !== "sources",
  );
  /** The workspace datasets and what each one reads. `null`: not arrived yet. */
  const [chain, setChain] = useState<ChainDatasetDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [staleDraft, setStaleDraft] = useState(false);
  const [savingVersion, setSavingVersion] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<VersionSummaryDto | null>(null);
  const [runSource, setRunSource] = useState<"draft" | "published">("draft");
  const offerReview = !versions.length && !definition.columns.length && runSource === "draft";
  /** The parameters of the published version, which are those that hold on running it. */
  const [publishedParameters, setPublishedParameters] = useState<{
    versionId: string;
    parameters: DatasetParameter[];
  } | null>(null);
  const [inputs, setInputs] = useState<RunInputs>({});
  const [running, setRunning] = useState(false);
  /** It runs through the queue, not inside the request, and its number once it was accepted. */
  const [background, setBackground] = useState<{ jobId: string | null } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  /** Cuts the request waiting for the answer: the query is cancelled in the source. */
  const abortRun = useRef<AbortController | null>(null);
  const [last, setLast] = useState<RunResponseDto | null>(null);
  /** It goes up when a run ends: the history is requested again from the start. */
  const [historyRefresh, setHistoryRefresh] = useState(0);
  /** What the source estimates of the query, before running it (ADR 0090). */
  const [estimate, setEstimate] = useState<EstimateState | null>(null);
  const abortEstimate = useRef<AbortController | null>(null);
  /**
   * What was asked to run and the engine stopped until confirmed (ADR 0090), with what its
   * rejection said: what the source estimates and the connection threshold.
   */
  const [pending, setPending] = useState<{
    mode: "direct" | "background";
    ask: ReadConfirmationAsk;
  } | null>(null);
  /** What consumes the dataset, to say what a schema change of the source affects. */
  const [affected, setAffected] = useState<{ kind: string; id: string; name: string }[]>([]);
  /** Columns of the last measurement whose name was changed (empty or too long). */
  const [renamedColumns, setRenamedColumns] = useState(0);
  /**
   * There is an action in progress (save, publish, go back): another does not start until it
   * finishes.
   */
  const working = useRef(false);
  /** The draft save that is on its way, if there is one. */
  const savingDraft = useRef<Promise<number | null> | null>(null);
  const cancelRestore = useRef<HTMLButtonElement | null>(null);
  /** The box that scrolls the tab bar when it does not fit across. */
  const tabScroller = useRef<HTMLDivElement | null>(null);

  const localDirty = query !== saved.query || JSON.stringify(definition) !== saved.definition;
  /**
   * What was chosen in «Acceso» and not yet saved. It lives here and not in the tab: changing tab,
   * or running leading to Results, does not lose it.
   */
  const [accessDraft, setAccessDraft] = useState<AccessDraft>(EMPTY_ACCESS_DRAFT);
  const accessUnsaved = useMemo(
    () => unsavedClasses(accessDraft, definition.columns),
    [accessDraft, definition.columns],
  );
  // What is typed and not saved in the tabs that save on their own (ADR 0340). Like the access
  // draft, it lives here.
  const detailsDraft = useState<TabDraft<DetailsFields>>(noDraft);
  const policyDraft = useState<TabDraft<PolicyFormState>>(noDraft);
  const staleCacheDraft = useState<TabDraft<StaleFormState>>(noDraft);
  const savedCopyDraft = useState<TabDraft<SavedFormState>>(noDraft);
  const unsavedTabs: Partial<Record<EditorTab, boolean>> = {
    [ACCESS_TAB]: accessUnsaved > 0,
    cache: policyDraft[0].unsaved || staleCacheDraft[0].unsaved,
    saved: savedCopyDraft[0].unsaved,
    details: detailsDraft[0].unsaved,
  };
  /** Something would be lost on leaving the page: of the query draft or of a tab. */
  const unsaved = localDirty || Object.values(unsavedTabs).some(Boolean);
  const problems = useMemo(() => definitionProblems(definition), [definition]);
  const definitionValid = problems.length === 0;
  const undeclared = useMemo(
    () => undeclaredParameters(query, definition.parameters),
    [query, definition.parameters],
  );
  // The tables and columns of the dataset connection. If the person does not see the whole
  // connection, the server refuses and the editor offers no names (ADR 0111). One that reads from
  // others offers the tables and columns of the origins it names.
  const catalog = useMemo(
    () =>
      dataset.connectionId === null
        ? referenceCatalog(definition.references, chain ?? [])
        : createCatalogLookup(slug, dataset.connectionId),
    [slug, dataset.connectionId, definition.references, chain],
  );
  // What is known of the chain changes on publishing, and is requested again on opening what uses
  // it.
  const chainTab = tab === "sources" || tab === "summary" || tab === "saved" ? tab : null;
  const chainVersion = dataset.published?.id ?? null;
  /** How many times how this dataset is saved was changed from here. */
  const [savedChanges, setSavedChanges] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: publishing, saving the mode or changing tab renews it.
  useEffect(() => {
    let live = true;
    void client.chain(datasetId).then((response) => {
      if (live && response.ok) setChain(response.value);
    });
    return () => {
      live = false;
    };
  }, [client, datasetId, chainVersion, chainTab, savedChanges]);
  const sources = useMemo(
    () => ({
      parameters: definition.parameters.map((p) => ({ name: p.name, type: p.type })),
      columns: definition.columns,
    }),
    [definition],
  );

  // With unsaved changes, leaving asks to confirm: the browser warns on closing or reloading, and a
  // link of the app itself (the sidebar, «volver») asks before changing screen.
  const leaveQuestion = t("leave.confirm");
  useEffect(() => {
    if (!unsaved) return;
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
      if (window.confirm(leaveQuestion)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, [unsaved, leaveQuestion]);

  // The confirmation of replacing the draft takes focus on appearing, on the option that loses nothing.
  useEffect(() => {
    if (pendingRestore) cancelRestore.current?.focus();
  }, [pendingRestore]);

  // The chosen tab stays in view inside the bar, whether a click, the keyboard or the code chooses
  // it (running moves to Results). Only the bar moves, sideways: the page does not jump.
  useEffect(() => {
    const box = tabScroller.current;
    const selected = document.getElementById(`tab-${tab}`);
    if (!box || !selected) return;
    const style = getComputedStyle(box);
    const frame = box.getBoundingClientRect();
    const start = frame.left + Number.parseFloat(style.paddingLeft);
    const end = frame.right - Number.parseFloat(style.paddingRight);
    const item = selected.getBoundingClientRect();
    if (item.left < start) box.scrollLeft += item.left - start;
    else if (item.right > end) box.scrollLeft += item.right - end;
  }, [tab]);

  // Leaving the editor cuts what is waiting for an answer (the query is cancelled in the source)
  // and stops asking about a long query, which goes on in the queue (review).
  useEffect(
    () => () => {
      abortRun.current?.abort();
      abortEstimate.current?.abort();
    },
    [],
  );

  const fail = useCallback((failure: Pick<ApiFailure, "code" | "reason" | "run">) => {
    const key = errorKey(failure);
    setStaleDraft(key === "stale_draft");
    setNotice(failureNotice(key, failure));
  }, []);

  /**
   * The values with which what was chosen is run: those of the draft, or those of the published
   * version, which are requested once per version. `null` if they could not be read (and it says
   * so).
   */
  const publishedId = dataset.published?.id ?? null;
  const loadPublishedParameters = useCallback(async (): Promise<DatasetParameter[] | null> => {
    if (publishedId === null) return null;
    if (publishedParameters?.versionId === publishedId) return publishedParameters.parameters;
    const response = await client.version(datasetId, publishedId);
    if (!response.ok) {
      fail(response);
      return null;
    }
    const loaded = response.value.definition.parameters;
    setPublishedParameters({ versionId: publishedId, parameters: loaded });
    return loaded;
  }, [client, datasetId, fail, publishedId, publishedParameters]);

  useEffect(() => {
    if (runSource === "published") void loadPublishedParameters();
  }, [runSource, loadPublishedParameters]);

  const runParameters =
    runSource === "draft"
      ? definition.parameters
      : publishedParameters?.versionId === publishedId
        ? publishedParameters.parameters
        : [];

  /**
   * Brings the sheet, the versions and the draft state up to date, without touching what is being written.
   */
  const refresh = useCallback(async () => {
    const response = await client.load(datasetId);
    if (!response.ok) {
      fail(response);
      return null;
    }
    setDataset(response.value.dataset);
    setVersions(response.value.versions);
    setDraftMeta({
      dirty: response.value.draft.dirty,
      publishedChanged: response.value.draft.publishedChanged,
    });
    return response.value;
  }, [client, datasetId, fail]);

  /**
   * Saves the draft if it changed and returns its revision. Returns `null` if it could not, and the
   * screen says why.
   */
  const writeDraft = useCallback(async (): Promise<number | null> => {
    if (!localDirty) return revision;
    if (!definitionValid) {
      setNotice({ kind: "error", key: "definitionInvalid" });
      return null;
    }
    const response = await client.saveDraft(datasetId, {
      query,
      definition,
      expectedRevision: revision,
    });
    if (!response.ok) {
      fail(response);
      return null;
    }
    setRevision(response.value.revision);
    setSaved({
      query: response.value.query,
      definition: JSON.stringify(response.value.definition),
    });
    setDraftMeta({
      dirty: response.value.dirty,
      publishedChanged: response.value.publishedChanged,
    });
    setStaleDraft(false);
    return response.value.revision;
  }, [client, datasetId, definition, definitionValid, fail, localDirty, query, revision]);

  /**
   * Saves the draft, one at a time. If there is already a save on its way (the shortcut twice, or
   * running while saving), another with the same revision is not sent, which the server would
   * reject as if the draft had changed in another tab: the one on its way is waited for.
   */
  const saveDraft = useCallback((): Promise<number | null> => {
    if (savingDraft.current) return savingDraft.current;
    const task = writeDraft().finally(() => {
      savingDraft.current = null;
    });
    savingDraft.current = task;
    return task;
  }, [writeDraft]);

  /** Runs an action that changes something. While it runs, another action does not start. */
  const guarded = useCallback(async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  /** The tab the person chooses. */
  const chooseTab = (next: EditorTab) => {
    tabChoices.current += 1;
    setTab(next);
  };

  /**
   * It is called on asking for something that ends in Results. What it returns moves to that tab
   * only if the person did not choose another while the server was responding.
   */
  const resultsUnlessMoved = () => {
    const chosenBefore = tabChoices.current;
    return () => {
      if (tabChoices.current === chosenBefore) setTab("results");
    };
  };

  const onSaveDraft = () =>
    guarded(async () => {
      if ((await saveDraft()) !== null) setNotice({ kind: "ok", key: "draftSaved" });
    });

  const onSaveVersion = (input: { note: string | null; publish: boolean }) =>
    guarded(async () => {
      const current = await saveDraft();
      if (current === null) return;
      const response = await client.saveVersion(datasetId, {
        note: input.note,
        publish: input.publish,
        expectedRevision: current,
      });
      if (!response.ok) return fail(response);
      setSavingVersion(false);
      await refresh();
      setNotice(
        response.value.created
          ? {
              kind: "ok",
              key: response.value.published ? "published" : "versionSaved",
              values: { number: response.value.version.number },
            }
          : {
              kind: "ok",
              key: "versionUnchanged",
              values: { number: response.value.version.number },
            },
      );
    });

  const onPublish = (version: VersionSummaryDto) =>
    guarded(async () => {
      const response = await client.publish(datasetId, version.id);
      if (!response.ok) return fail(response);
      await refresh();
      setNotice({ kind: "ok", key: "published", values: { number: version.number } });
    });

  const restore = (version: VersionSummaryDto, force: boolean) =>
    guarded(async () => {
      const showResults = resultsUnlessMoved();
      setPendingRestore(null);
      const response = await client.restore(datasetId, version.id, force);
      if (!response.ok) return fail(response);
      setQuery(response.value.query);
      setDefinition(response.value.definition);
      setRevision(response.value.revision);
      setSaved({
        query: response.value.query,
        definition: JSON.stringify(response.value.definition),
      });
      setDraftMeta({
        dirty: response.value.dirty,
        publishedChanged: response.value.publishedChanged,
      });
      setStaleDraft(false);
      showResults();
      setNotice({ kind: "ok", key: "restored", values: { number: version.number } });
    });

  const onRestore = (version: VersionSummaryDto) => {
    if (localDirty || draftMeta.dirty) setPendingRestore(version);
    else void restore(version, false);
  };

  const onSaveDetails = async (change: Parameters<typeof client.update>[1]) => {
    let done = false;
    await guarded(async () => {
      const response = await client.update(datasetId, change);
      if (!response.ok) return fail(response);
      setDataset(response.value);
      setNotice({ kind: "ok", key: "detailsSaved" });
      done = true;
    });
    return done;
  };

  const reload = () => {
    window.location.reload();
  };

  /** Reads the sheet again: the server leaves the schema change notice there. */
  const refreshSchemaChange = async () => {
    const response = await client.load(datasetId);
    if (response.ok) {
      const loaded = response.value.dataset;
      setDataset((d) => ({ ...d, schemaChange: loaded.schemaChange }));
    }
  };

  const schemaChangeKey = dataset.schemaChange
    ? `${dataset.schemaChange.versionNumber}:${dataset.schemaChange.detectedAt}`
    : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again only when the notice changes
  useEffect(() => {
    if (schemaChangeKey === null) {
      setAffected([]);
      return;
    }
    let live = true;
    void client.usages(datasetId).then((response) => {
      if (live && response.ok) setAffected(response.value);
    });
    return () => {
      live = false;
    };
  }, [schemaChangeKey]);

  // An estimate is of what is seen when it was asked: if the text, the values, what is run or the
  // connection change, it stops holding and is removed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what changes is exactly what invalidates.
  useEffect(() => {
    abortEstimate.current?.abort();
    setEstimate(null);
    setPending(null);
  }, [query, definition.parameters, inputs, runSource, dataset.connectionId]);

  /**
   * Run. The warning threshold of the connection is enforced by the engine (ADR 0090): if what the
   * source estimates reaches it, the run comes back rejected without having run, with what was
   * estimated and the threshold, and here confirmation is asked for (`pending`). `accepted` is what
   * whoever confirms accepted to read: it travels with the request, and the engine asks again if
   * what it now estimates is more.
   */
  const run = async (
    mode: "direct" | "background" = "direct",
    accepted?: { bytesRead: number | null },
  ) => {
    if (working.current) return;
    const showResults = resultsUnlessMoved();
    setNotice(null);
    setPending(null);
    const parameters =
      runSource === "draft" ? definition.parameters : await loadPublishedParameters();
    if (parameters === null) return;
    const built = buildRunParams(parameters, inputs);
    if (built.invalid.length > 0) {
      return setNotice({
        kind: "error",
        key: "invalidParameters",
        values: { names: built.invalid.join(", ") },
      });
    }
    if (built.missing.length > 0) {
      return setNotice({
        kind: "error",
        key: "missingParameters",
        values: { names: built.missing.join(", ") },
      });
    }
    setRunning(true);
    setCancelling(false);
    setBackground(mode === "background" ? { jobId: null } : null);
    const controller = new AbortController();
    abortRun.current = controller;
    try {
      if (runSource === "draft" && (await saveDraft()) === null) return;
      const request = {
        datasetId,
        source: runSource,
        params: built.params,
        ...(accepted === undefined ? {} : { confirmRead: accepted }),
      };
      const response =
        mode === "background"
          ? await client.runInBackground(request, {
              onJob: (jobId) => setBackground({ jobId }),
              signal: controller.signal,
            })
          : await client.run(
              offerReview && reviewDates ? request : { ...request, skipDateReview: true },
              controller.signal,
            );
      if (!response.ok) {
        // The engine asks to confirm the read: nothing ran. What it said is shown and it waits.
        if (response.confirm) return setPending({ mode, ask: response.confirm });
        // Without the query engine (yet) the route does not exist: it is said apart, not as an
        // error.
        const unavailable = response.status === 404 || response.status === 501;
        const key: ErrorKey = unavailable ? "unavailable" : errorKey(response);
        setNotice(
          unavailable ? { kind: "error", key: "runUnavailable" } : failureNotice(key, response),
        );
        return;
      }
      const result = response.value;
      setLast(result);
      // Before waiting for anything else: whoever chooses another tab meanwhile stays on it.
      showResults();
      // The result columns become those of the dataset (they are saved with the draft) and keep
      // their settings. If they do not fit (more columns than the cap), the definition stays the
      // same.
      const measured =
        runSource === "draft" ? measuredColumns(result.columns, definition.columns) : null;
      if (measured) {
        setRenamedColumns(measured.adjusted);
        if (offerReview && reviewDates) {
          const suggestions =
            result.dateSuggestions ??
            measured.columns
              .filter((c) => c.type === "date" || c.type === "datetime")
              .map((c) => ({ column: c.name, result: "unavailable" as const }));
          setReview({ query, suggestions });
        }
        if (JSON.stringify(measured.columns) !== JSON.stringify(definition.columns)) {
          setDefinition((d) => ({ ...d, columns: measured.columns }));
        }
      }
      // Running the published one may mark (or unmark) the schema change on the server.
      if (runSource === "published") await refreshSchemaChange();
    } finally {
      abortRun.current = null;
      // It ended, well or badly: whatever ran is already in the server history.
      setHistoryRefresh((n) => n + 1);
      setRunning(false);
      setBackground(null);
      setCancelling(false);
    }
  };

  /**
   * Estimates what running what was chosen would cost, without running it (ADR 0090): it asks for
   * the same values as `run`, saves the draft first (the source estimates the saved text) and asks
   * the source. The estimate leaves nothing in the history.
   */
  const estimateCost = async () => {
    if (working.current) return;
    setNotice(null);
    const parameters =
      runSource === "draft" ? definition.parameters : await loadPublishedParameters();
    if (parameters === null) return;
    const built = buildRunParams(parameters, inputs);
    if (built.invalid.length > 0) {
      return setNotice({
        kind: "error",
        key: "invalidParameters",
        values: { names: built.invalid.join(", ") },
      });
    }
    if (built.missing.length > 0) {
      return setNotice({
        kind: "error",
        key: "missingParameters",
        values: { names: built.missing.join(", ") },
      });
    }
    abortEstimate.current?.abort();
    const controller = new AbortController();
    abortEstimate.current = controller;
    setEstimate({ kind: "loading" });
    try {
      if (runSource === "draft" && (await saveDraft()) === null) return setEstimate(null);
      const response = await client.estimate(
        { datasetId, source: runSource, params: built.params },
        controller.signal,
      );
      // They asked for another, or changed the query meanwhile: this answer is no longer of what is
      // seen.
      if (controller.signal.aborted) return;
      setEstimate(estimateStateOf(response, runSource === "published"));
    } finally {
      if (abortEstimate.current === controller) abortEstimate.current = null;
    }
  };

  /** Cancels what is running: cutting the request, or asking the queue if it runs through it. */
  const cancelRun = () => {
    setCancelling(true);
    if (background?.jobId) void client.cancelJob(background.jobId);
    else abortRun.current?.abort();
  };

  // A source error with help says what to do: it replaces the general text of its class.
  const noticeText = (n: Notice): string => {
    if (!("error" in n)) return t(`notices.${n.key}`, n.values);
    return n.run?.help ? helpText(n.run.help, locale) : t(`errors.${n.error}`);
  };

  const status = dataset.published
    ? t("header.published", { number: dataset.published.number })
    : t("header.unpublished");

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: workspaceHref(slug, "/datasets"), label: t("header.back") }}
        title={dataset.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 min-w-0 break-words">
              {dataset.connectionName ?? t("header.savedSources")}
            </span>
            <StatusChip tone={dataset.published ? "success" : "neutral"}>{status}</StatusChip>
            <span data-testid="draft-state">
              <StatusChip
                tone={localDirty ? "warning" : "neutral"}
                reserve={[t("header.unsaved"), t("header.draftAhead"), t("header.saved")]}
              >
                {localDirty
                  ? t("header.unsaved")
                  : draftMeta.dirty
                    ? t("header.draftAhead")
                    : t("header.saved")}
              </StatusChip>
            </span>
            {/* Apart from the draft: the column classes are saved in their tab. */}
            {accessUnsaved > 0 ? (
              <StatusChip tone="warning">{t("header.accessUnsaved")}</StatusChip>
            ) : null}
          </span>
        }
        actions={
          <>
            <button
              type="button"
              disabled={busy || running || !localDirty}
              onClick={() => void onSaveDraft()}
              className={`${buttonSecondary} gap-2`}
            >
              <Save aria-hidden className="size-4" />
              {t("actions.saveDraft")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setSavingVersion((v) => !v)}
              aria-expanded={savingVersion}
              className={buttonPrimary}
            >
              {t("actions.saveVersion")}
            </button>
          </>
        }
      />

      {notice ? (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`flex flex-wrap items-center gap-3 rounded-theme border px-3 py-2 text-body ${notice.kind === "error" ? "border-danger text-danger" : ""}`}
        >
          <div className="flex min-w-0 flex-col gap-1">
            <span>{noticeText(notice)}</span>
            {"run" in notice && notice.run ? <RunFailureList run={notice.run} /> : null}
          </div>
          {staleDraft ? (
            <button type="button" onClick={reload} className={`${buttonSecondary} h-8 px-3`}>
              {t("actions.reload")}
            </button>
          ) : null}
        </div>
      ) : null}

      {pendingRestore ? (
        <div
          role="alertdialog"
          aria-label={t("restore.title")}
          className="flex flex-col gap-2 rounded-theme border border-warning px-3 py-3 text-body"
        >
          <p>{t("restore.warning", { number: pendingRestore.number })}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void restore(pendingRestore, true)}
              className={`${buttonPrimary} h-8 px-3`}
            >
              {t("restore.confirm")}
            </button>
            <button
              ref={cancelRestore}
              type="button"
              onClick={() => setPendingRestore(null)}
              className={`${buttonSecondary} h-8 px-3`}
            >
              {t("restore.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {savingVersion ? (
        <SaveVersionForm
          busy={busy}
          publishedChanged={draftMeta.publishedChanged}
          onSave={(input) => void onSaveVersion(input)}
          onCancel={() => setSavingVersion(false)}
        />
      ) : null}

      <div data-enter="panel">
        <SqlEditor
          value={query}
          onChange={setQuery}
          onSave={() => void onSaveDraft()}
          sources={sources}
          catalog={catalog}
          label={t("editor.label")}
          placeholder={t("editor.placeholder")}
          keyboardHint={t("editor.keyboardHint")}
        />
      </div>

      {dataset.schemaChange ? (
        <SchemaChangeNotice change={dataset.schemaChange} affected={affected} />
      ) : null}

      <section
        data-enter="panel"
        aria-label={t("run.title")}
        className="flex flex-col gap-3 rounded-theme-large border bg-card p-4 text-card-foreground"
      >
        {offerReview ? (
          <label className="flex items-center gap-2 text-body">
            <input
              type="checkbox"
              checked={reviewDates}
              disabled={running}
              onChange={(e) => setReviewDates(e.target.checked)}
            />
            {t("dateUnit.check")}
          </label>
        ) : null}
        <RunParameters parameters={runParameters} inputs={inputs} onChange={setInputs} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="run-source"
              className="text-caption font-emphasis text-muted-foreground"
            >
              {t("run.source")}
            </label>
            <select
              id="run-source"
              value={runSource}
              onChange={(e) => setRunSource(e.target.value === "published" ? "published" : "draft")}
              className={`${inputClass} w-56`}
            >
              <option value="draft">{t("run.sources.draft")}</option>
              <option value="published" disabled={dataset.published === null}>
                {t("run.sources.published")}
              </option>
            </select>
          </div>
          <button
            type="button"
            disabled={running || busy}
            onClick={() => void run()}
            className={`${buttonPrimary} gap-2`}
          >
            <Play aria-hidden className="size-4" />
            {running && !background ? t("run.running") : t("run.button")}
          </button>
          {derived ? null : (
            <>
              <button
                type="button"
                disabled={running || busy}
                onClick={() => void run("background")}
                className={buttonSecondary}
              >
                {background ? t("run.backgroundRunning") : t("run.background")}
              </button>
              <button
                type="button"
                disabled={running || busy || estimate?.kind === "loading"}
                onClick={() => void estimateCost()}
                className={buttonSecondary}
              >
                {estimate?.kind === "loading" ? t("estimate.estimating") : t("estimate.button")}
              </button>
            </>
          )}
          {running ? (
            <button
              type="button"
              disabled={cancelling || (background !== null && background.jobId === null)}
              onClick={cancelRun}
              className={`${buttonSecondary} gap-2`}
            >
              <Square aria-hidden className="size-4" />
              {cancelling ? t("run.cancelling") : t("run.cancel")}
            </button>
          ) : null}
        </div>
        {pending ? (
          <ReadConfirmNotice
            ask={pending.ask}
            onCancel={() => setPending(null)}
            onConfirm={() => void run(pending.mode, { bytesRead: pending.ask.estimatedBytesRead })}
          />
        ) : null}
        {estimate ? <EstimateNotice state={estimate} onClose={() => setEstimate(null)} /> : null}
      </section>

      <div className="flex flex-col gap-4">
        <div ref={tabScroller} className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
          <div
            role="tablist"
            aria-label={t("tabs.label")}
            className="flex min-w-max gap-1 border-b"
          >
            {tabs.map((id) => {
              const selected = tab === id;
              return (
                <button
                  key={id}
                  id={`tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={selected ? `panel-${id}` : undefined}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => chooseTab(id)}
                  onKeyDown={(event) => {
                    const step =
                      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                    if (step === 0) return;
                    // Without this the arrow, besides changing tab, scrolls the bar and leaves cut
                    // off the tab that receives focus.
                    event.preventDefault();
                    const next = tabs[(tabs.indexOf(id) + step + tabs.length) % tabs.length];
                    if (next) {
                      chooseTab(next);
                      document.getElementById(`tab-${next}`)?.focus();
                    }
                  }}
                  className={tabItemClass(selected)}
                >
                  {id === ACCESS_TAB ? t("access.tab") : t(`tabs.${id}`)}
                  {unsavedTabs[id] ? (
                    // It is seen from any tab: what was chosen is still there and still has to be
                    // saved.
                    <span className="ml-2">
                      <StatusChip tone="warning">{t("access.flags.unsaved")}</StatusChip>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === "results" ? (
            last ? (
              <>
                {review?.query === query && runSource === "draft" && !versions.length ? (
                  <div className="mb-3 flex flex-col gap-2">
                    {review.suggestions.map((suggestion, index) => {
                      const column = definition.columns.find((c) => c.name === suggestion.column);
                      if (
                        column?.dateUnit ||
                        (column && column.type !== "date" && column.type !== "datetime")
                      )
                        return null;
                      if (
                        suggestion.result === "ambiguous" &&
                        review.suggestions.findIndex((s) => s.column === suggestion.column) !==
                          index
                      )
                        return null;
                      return (
                        <DateReview
                          key={suggestion.column}
                          suggestion={suggestion}
                          onChoose={(value) => {
                            if (value) {
                              setNotice({ kind: "ok", key: "dateConfirmed" });
                              setDefinition((d) => ({
                                ...d,
                                columns: d.columns.map((c) =>
                                  c.name === suggestion.column ? withDateUnit(c, value) : c,
                                ),
                              }));
                            }
                            setReview({
                              ...review,
                              suggestions: review.suggestions.filter((s) => s !== suggestion),
                            });
                          }}
                        />
                      );
                    })}
                  </div>
                ) : null}
                <StaleNotice last={last} />
                <ResultsGrid columns={last.columns} rows={last.rows} truncated={last.truncated} />
              </>
            ) : (
              <p className="text-body text-muted-foreground">{t("grid.none")}</p>
            )
          ) : null}
          {tab === "sources" ? (
            chain === null ? (
              <p role="status" className="text-body text-muted-foreground">
                {t("chain.loading")}
              </p>
            ) : (
              <SourcesPanel
                chain={chain}
                datasetId={datasetId}
                references={definition.references}
                problems={problems}
                onChange={(references) => setDefinition((d) => ({ ...d, references }))}
              />
            )
          ) : null}
          {tab === "summary" ? (
            chain === null ? (
              <p role="status" className="text-body text-muted-foreground">
                {t("chain.loading")}
              </p>
            ) : (
              <SummaryPanel
                chain={chain}
                datasetId={datasetId}
                columns={definition.columns}
                summary={definition.summaryOf}
                problems={problems.filter((p) => p.path.startsWith("summaryOf"))}
                defaults={cutDefaults}
                onChange={(summaryOf) => setDefinition((d) => ({ ...d, summaryOf }))}
              />
            )
          ) : null}
          {tab === "parameters" ? (
            <ParametersPanel
              parameters={definition.parameters}
              columns={definition.columns}
              onChange={(parameters) => setDefinition((d) => ({ ...d, parameters }))}
              undeclared={undeclared}
              problems={problems}
            />
          ) : null}
          {tab === "columns" ? (
            <div className="flex flex-col gap-3">
              {renamedColumns > 0 ? (
                <p role="status" className="text-body text-muted-foreground">
                  {t("columns.renamed", { count: renamedColumns })}
                </p>
              ) : null}
              <ColumnsPanel
                columns={definition.columns}
                onChange={(columns) => setDefinition((d) => ({ ...d, columns }))}
              />
            </div>
          ) : null}
          {tab === ACCESS_TAB ? (
            <AccessPanel
              slug={slug}
              client={accessClient}
              datasetId={datasetId}
              publishedId={dataset.published?.id ?? null}
              draftColumns={definition.columns}
              draft={accessDraft}
              onDraft={setAccessDraft}
            />
          ) : null}
          {tab === "cache" ? (
            <div className="flex flex-col gap-8">
              <CachePolicyForm
                client={client}
                datasetId={datasetId}
                policyDraft={policyDraft}
                staleDraft={staleCacheDraft}
              />
              <CacheInfo last={last} />
            </div>
          ) : null}
          {tab === "saved" ? (
            <SavedDatasetPanel
              client={client}
              datasetId={datasetId}
              chain={chain}
              derived={derived}
              onSettingsSaved={() => setSavedChanges((count) => count + 1)}
              draft={savedCopyDraft}
            />
          ) : null}
          {tab === "runs" ? (
            <RunHistory
              client={client}
              datasetId={datasetId}
              currentUserId={currentUserId}
              refresh={historyRefresh}
            />
          ) : null}
          {tab === "versions" ? (
            <VersionsPanel
              client={client}
              datasetId={datasetId}
              versions={versions}
              publishedId={dataset.published?.id ?? null}
              saveDraftFirst={async () => (await saveDraft()) !== null}
              onPublish={(v) => void onPublish(v)}
              onRestore={onRestore}
              busy={busy}
              readOnly={false}
            />
          ) : null}
          {tab === "details" ? (
            <DetailsForm
              key={`${dataset.updatedAt}`}
              dataset={dataset}
              connections={connections}
              busy={busy}
              onSave={onSaveDetails}
              draft={detailsDraft}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
