"use client";

import type { DatasetColumn, DatasetDefinition, DatasetParameter } from "@mixto/core";
import { iconButtonClass, Popover } from "@mixto/ui";
import { History, Play, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePolicySummary } from "@/components/cache/policy-fields";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { Segmented } from "@/components/workbench/segmented";
import { SidePanel } from "@/components/workbench/side-panel";
import { Strip } from "@/components/workbench/strip";
import { UnsavedMark, Workbench, WorkbenchBar } from "@/components/workbench/workbench";
import type { Messages } from "@/i18n/messages";
import type { PolicyFormState, StaleFormState } from "@/lib/cache-policy-form";
import { addedColumn, isStarted, NEW_COLUMN } from "@/lib/calculated-column/making";
import { createCatalogLookup } from "@/lib/catalog-client";
import { createDataAccessClient } from "@/lib/data-access-client";
import {
  type AccessDraft,
  EMPTY_ACCESS_DRAFT,
  effectiveClass,
  unsavedClasses,
} from "@/lib/data-access-form";
import {
  type ChainDatasetDto,
  type ConnectionChoiceDto,
  type DatasetSummaryDto,
  type EditorDto,
  measuredColumns,
  type RunRequest,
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
import { datetimesSeen } from "@/lib/dataset-table/looking";
import {
  changedColumns,
  modelOf,
  withAddedColumn,
  withColumnsBack,
  withOpenTable,
} from "@/lib/dataset-table/table-data";
import { exampleOf } from "@/lib/dataset-table/write-value";
import { leavesPage } from "@/lib/leave-guard";
import { workspaceHref } from "@/lib/nav";
import type { EditorDataset, EditorModel, EditorSource } from "@/lib/page-editor/model";
import {
  buildRunParams,
  definitionProblems,
  type RunInputs,
  undeclaredParameters,
} from "@/lib/parameter-form";
import type { SavedFormState } from "@/lib/saved-form";
import { helpText } from "@/lib/source-help";
import { noDraft, type TabDraft } from "@/lib/tab-draft";
import { useAppFormat } from "@/lib/use-format";
import { PublishImpactDialog, usePublishImpact } from "../publish-impact-dialog";
import { AccessPanel } from "./access-panel";
import { CachePolicyForm } from "./cache-policy-form";
import { MakingStrip, useMakingName } from "./calculated/making-strip";
import { useMaking } from "./calculated/use-making";
import { DateReview, withDateUnit } from "./date-unit";
import { type DetailsFields, DetailsForm } from "./details-form";
import {
  EstimateNotice,
  type EstimateState,
  estimateStateOf,
  ReadConfirmNotice,
} from "./estimate-notice";
import { HistoryPanel } from "./history-panel";
import { LooksLine, LooksProblem } from "./looks-line";
import { ParametersPanel } from "./parameters-panel";
import { type GridMaking, ResultsGrid, type TableEnvironment } from "./results-grid";
import { NoRows, ReadingRows } from "./rows-states";
import { CacheInfo, RunFailureList, StaleNotice } from "./run-info";
import { RunParameters } from "./run-parameters";
import { SaveVersionForm } from "./save-version-form";
import { SavedDatasetPanel } from "./saved-dataset-panel";
import { SchemaChangeNotice } from "./schema-change-notice";
import { SourcesPanel } from "./sources-panel";
import { SqlEditor } from "./sql-editor";
import { type CutDefaults, SummaryPanel } from "./summary-panel";
import { TableData } from "./table-data";
import {
  type ColumnAccess,
  ColumnSentence,
  type TablePanel,
  TableSentence,
  type TableUsage,
} from "./table-strip";
import { type Looks, useLooks } from "./use-looks";
import { useMinute, useTableReading } from "./use-table-state";

const buttonGhost =
  "inline-flex h-control items-center rounded-theme px-2.5 text-support font-emphasis motion-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50";

type NoticeKey = keyof Messages["datasets"]["notices"];

/**
 * What the notice strip says: a text of `datasets.notices`, or an error of the server, with what
 * the query engine told about it.
 */
type Notice = (
  | { kind: "ok" | "error"; key: NoticeKey; values?: Record<string, string | number> }
  | { kind: "error"; error: ErrorKey; run?: RunFailureDetails }
) & {
  /** What the app wrote in the query, and what there was: it can be left as it was. */
  rewritten?: Rewritten;
  /** The columns that were taken out, each with its place: they can be put back. */
  removed?: readonly (readonly [number, DatasetColumn])[];
};

interface Rewritten {
  readonly before: string;
  readonly after: string;
}

/** The notice of a failure, with the engine details if it brings them. */
const failureNotice = (key: ErrorKey, failure: Pick<ApiFailure, "run">): Notice =>
  failure.run ? { kind: "error", error: key, run: failure.run } : { kind: "error", error: key };

/** How the table is looked at: only its rows, or also the query they come from. */
type View = "rows" | "sql";

/** Which query is run: the one being written, or the one readers see. */
type RunSource = "draft" | "published";
interface VersionInput {
  readonly note: string | null;
  readonly publish: boolean;
}

/** Why there are no rows to see yet, when nothing failed. */
type Unread = "empty" | "costs" | "values" | "stopped" | "failed" | "blocked";

/** Whoever says who sees each column can put right a table its own rules keep closed. */
const unreadBy = (key: ErrorKey, managesAccess: boolean): Unread =>
  managesAccess && key === "access_policy_not_applicable" ? "blocked" : "failed";

/**
 * A table (ADR 0359): its rows in the middle, already read; its columns and the rest of the data at
 * the left; where it comes from, how often it is read and what each column is, in one line over
 * them. The query is one more way of looking at it, and what is asked for less often opens beside.
 */
export function DatasetEditor({
  slug,
  initial,
  currentUserId,
  cutDefaults,
  canManageAccess,
  datasets,
  models,
  environment,
  startColumn,
}: {
  slug: string;
  initial: EditorDto;
  /** Who edits: the history says "by you" on their runs and filters theirs. */
  currentUserId: string;
  /** What a new date cutoff in «Resumen de» starts with: what the workspace says. */
  cutDefaults: CutDefaults;
  /** Whoever edits also administers data access: they see who sees each column. */
  canManageAccess: boolean;
  /** The published tables and models the person can use, to go from one to another. */
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  /** How the workspace writes numbers, amounts and dates. */
  environment: TableEnvironment;
  /** The column whoever arrives came for. */
  startColumn: string | null;
}) {
  const t = useTranslations("datasets");
  const table = useTranslations("datasets.table");
  const data = useTranslations("pages.data");
  const locale = useLocale();
  const format = useAppFormat();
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
  const unwritten = initial.draft.query.trim() === "";
  const [view, setView] = useState<View>(unwritten ? "sql" : "rows");
  /** What is open beside the rows. */
  const [panel, setPanel] = useState<TablePanel | null>(
    derived && initial.draft.definition.references.length === 0 ? "about" : null,
  );
  const [selected, setSelected] = useState<string | null>(startColumn);
  /** On a phone, the list of data is up. */
  const [listed, setListed] = useState(false);
  /** The workspace datasets and what each one reads. `null`: not arrived yet. */
  const [chain, setChain] = useState<ChainDatasetDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [staleDraft, setStaleDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<VersionSummaryDto | null>(null);
  const [runSource, setRunSource] = useState<RunSource>("draft");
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
  /** When the rows that are seen left the source. */
  const [readAt, setReadAt] = useState<Date | null>(null);
  const [unread, setUnread] = useState<Unread | null>(null);
  /** The query those rows come from: with another one written, they are from before. */
  const [readQuery, setReadQuery] = useState<string | null>(null);
  /** The query the columns of the definition are of: with another one, nobody knows its columns. */
  const [columnsFrom, setColumnsFrom] = useState<string | null>(() =>
    initial.draft.dirty || initial.draft.definition.columns.length === 0
      ? null
      : initial.draft.query,
  );
  /** The version that is saved as soon as the columns of its query are known (ADR 0465). */
  const [waiting, setWaiting] = useState<VersionInput | null>(null);
  /** What was asked for to bring them. */
  const [readWith, setReadWith] = useState<RowsAsked | null>(null);
  /** What the app just wrote in the query, until its rows are read. */
  const rewriting = useRef<Rewritten | null>(null);
  const [turn, setTurn] = useState(0);
  /** The rows the table opens with are on their way. */
  const [opening, setOpening] = useState(false);
  const abortOpening = useRef<AbortController | null>(null);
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
    /** The rows were asked for, not running the query. */
    again: boolean;
    from: RunSource;
  } | null>(null);
  /** What uses the table. `null`: not known yet. */
  const [usages, setUsages] = useState<readonly TableUsage[] | null>(null);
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

  const localDirty = query !== saved.query || JSON.stringify(definition) !== saved.definition;
  /**
   * What was chosen about who sees each column and not yet saved. It lives here and not in its
   * panel: opening another does not lose it.
   */
  const [accessDraft, setAccessDraft] = useState<AccessDraft>(EMPTY_ACCESS_DRAFT);
  const accessUnsaved = useMemo(
    () => unsavedClasses(accessDraft, definition.columns),
    [accessDraft, definition.columns],
  );
  // What is typed and not saved in the panels that save on their own (ADR 0341). Like the access
  // draft, it lives here.
  const detailsDraft = useState<TabDraft<DetailsFields>>(noDraft);
  const policyDraft = useState<TabDraft<PolicyFormState>>(noDraft);
  const staleCacheDraft = useState<TabDraft<StaleFormState>>(noDraft);
  const savedCopyDraft = useState<TabDraft<SavedFormState>>(noDraft);
  const { columns: drafted } = definition;
  const desk = useMaking({
    read: last,
    drafted,
    environment,
    opens: startColumn,
    onChange: (next) => changeColumn(next),
  });
  const { making, shown } = desk;
  const unsavedPanels: Readonly<Record<TablePanel, boolean>> = {
    access: accessUnsaved > 0,
    reading: policyDraft[0].unsaved || staleCacheDraft[0].unsaved || savedCopyDraft[0].unsaved,
    about: detailsDraft[0].unsaved,
    values: false,
    history: false,
  };
  /** Something would be lost on leaving: of the draft or of a panel. */
  const unadded = desk.isNew && making !== null && isStarted(making);
  const unsaved = localDirty || unadded || Object.values(unsavedPanels).some(Boolean);
  const problems = useMemo(() => definitionProblems(definition), [definition]);
  const definitionValid = problems.length === 0;
  /** The calculated columns that cannot be worked out with what there is now: with them it is not saved. */
  const unmade = useMemo(
    () =>
      definition.columns.filter(
        ({ formula }, at) =>
          formula !== undefined && problems.some(({ path }) => path.startsWith(`columns[${at}].`)),
      ),
    [definition.columns, problems],
  );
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
  const chainPanel = panel === "about" || panel === "reading" ? panel : null;
  const chainVersion = dataset.published?.id ?? null;
  /** How many times how this dataset is saved was changed from here. */
  const [savedChanges, setSavedChanges] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: publishing, saving the mode or opening a panel renews it.
  useEffect(() => {
    let live = true;
    void client.chain(datasetId).then((response) => {
      if (live && response.ok) setChain(response.value);
    });
    return () => {
      live = false;
    };
  }, [client, datasetId, chainVersion, chainPanel, savedChanges]);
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
   * The columns the draft is saved with. Opening the table reads its rows without writing anything:
   * those that are seen are kept with the first thing that is saved, if they are of this query.
   * Only saving on purpose is enough to write them: comparing with nothing changed writes nothing.
   */
  const measured = last !== null && readQuery === query ? shown : drafted;
  /**
   * Saves the draft if it changed and returns its revision. Returns `null` if it could not, and the
   * screen says why. `onPurpose`: the person asked to save, so the columns that are seen are kept
   * too.
   */
  const writeDraft = useCallback(
    async (onPurpose: boolean): Promise<number | null> => {
      const next = measured === drafted ? definition : { ...definition, columns: [...measured] };
      if (!localDirty && !(onPurpose && JSON.stringify(next) !== saved.definition)) return revision;
      if (!definitionValid) {
        setNotice(
          unmade.length === 0
            ? { kind: "error", key: "definitionInvalid" }
            : { kind: "error", key: "calculatedInvalid" },
        );
        return null;
      }
      const response = await client.saveDraft(datasetId, {
        query,
        definition: next,
        expectedRevision: revision,
      });
      if (!response.ok) {
        fail(response);
        return null;
      }
      // What was changed while it was being saved stays.
      setDefinition((now) => (now === definition ? next : now));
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
    },
    [
      client,
      datasetId,
      definition,
      definitionValid,
      drafted,
      fail,
      localDirty,
      measured,
      unmade,
      query,
      revision,
      saved.definition,
    ],
  );

  /**
   * Saves the draft, one at a time. If there is already a save on its way (the shortcut twice, or
   * running while saving), another with the same revision is not sent, which the server would
   * reject as if the draft had changed in another tab: the one on its way is waited for.
   */
  const saveDraft = useCallback(
    (onPurpose = false): Promise<number | null> => {
      if (savingDraft.current) return savingDraft.current;
      const task = writeDraft(onPurpose).finally(() => {
        savingDraft.current = null;
      });
      savingDraft.current = task;
      return task;
    },
    [writeDraft],
  );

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

  const onSaveDraft = () =>
    guarded(async () => {
      if ((await saveDraft(true)) !== null) setNotice({ kind: "ok", key: "draftSaved" });
    });

  const { pending: impact, check: checkImpact, close: closeImpact } = usePublishImpact();

  /** `warned`: the person already saw what stops working. */
  const onSaveVersion = (input: VersionInput, warned = false) =>
    guarded(async () => {
      const current = await saveDraft(true);
      if (current === null) return;
      if (input.publish && !warned) {
        const again = () => void onSaveVersion(input, true);
        if (!(await checkImpact(client.impact(datasetId), again))) return;
      }
      const response = await client.saveVersion(datasetId, {
        note: input.note,
        publish: input.publish,
        expectedRevision: current,
      });
      if (!response.ok) return fail(response);
      setPublishing(false);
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

  /**
   * A version says which columns its query brings, and what uses the table goes by them: with a query
   * nobody has run yet, it is run first (ADR 0465).
   */
  const onFreeze = (input: VersionInput) => {
    if (columnsFrom === query) return void onSaveVersion(input);
    setPublishing(false);
    setWaiting(input);
    void run("direct", undefined, false, "draft");
  };
  /** It could not be read: what waited for it is not saved, and the screen says why. */
  const stopWaiting = () => setWaiting(null);
  // The save goes with the columns that have just arrived, which are only there in the next drawing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it waits for is that the run ends
  useEffect(() => {
    if (waiting === null || running || columnsFrom !== query) return;
    setWaiting(null);
    void onSaveVersion(waiting);
  }, [waiting, running, columnsFrom, query]);

  const onPublish = (version: VersionSummaryDto, warned = false) =>
    guarded(async () => {
      if (!warned) {
        const again = () => void onPublish(version, true);
        if (!(await checkImpact(client.impact(datasetId, version.id), again))) return;
      }
      const response = await client.publish(datasetId, version.id);
      if (!response.ok) return fail(response);
      await refresh();
      setNotice({ kind: "ok", key: "published", values: { number: version.number } });
    });

  const restore = (version: VersionSummaryDto, force: boolean) =>
    guarded(async () => {
      setPendingRestore(null);
      const response = await client.restore(datasetId, version.id, force);
      if (!response.ok) return fail(response);
      setQuery(response.value.query);
      setDefinition(response.value.definition);
      setColumnsFrom(response.value.definition.columns.length === 0 ? null : response.value.query);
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: publishing or a change of the source renews it
  useEffect(() => {
    let live = true;
    void client.usages(datasetId).then((response) => {
      if (live && response.ok) setUsages(response.value);
    });
    return () => {
      live = false;
    };
  }, [client, datasetId, chainVersion, schemaChangeKey]);

  // Who sees each column is only asked for when a column is looked at.
  const wantsAccess =
    canManageAccess && (selected !== null || making !== null) && accessDraft.sheet === null;
  useEffect(() => {
    if (!wantsAccess) return;
    let live = true;
    void accessClient.sheet(datasetId).then((response) => {
      if (!live || !response.ok) return;
      setAccessDraft((before) =>
        before.sheet === null ? { ...before, sheet: response.value } : before,
      );
    });
    return () => {
      live = false;
    };
  }, [wantsAccess, accessClient, datasetId]);

  /** The rows that arrived, and when they left the source. */
  const showRows = (result: RunResponseDto, from: string | null, asked: RowsAsked) => {
    setLast(result);
    setReadWith(asked);
    setReadQuery(from);
    if (from !== null) setColumnsFrom(from);
    setUnread(null);
    setReadAt(
      result.saved
        ? new Date(result.saved.readAt)
        : new Date(Date.now() - (result.ageSeconds ?? 0) * 1000),
    );
  };

  /**
   * The rows the table opens with (ADR 0359). Nobody asked to read them, so they come from what is
   * kept or from a source where looking does not cost, and nothing of the draft is written. What
   * readers see is enough while the draft says the same.
   */
  const openRows = async (signal: AbortSignal) => {
    const { draft, versions: known, dataset: own } = initial;
    const same = !draft.dirty && own.published !== null && known[0]?.id === own.published.id;
    if (unwritten || (derived && draft.definition.references.length === 0)) {
      return setUnread("empty");
    }
    const { params, missing } = buildRunParams(draft.definition.parameters, {});
    if (missing.length > 0) return setUnread("values");
    setOpening(true);
    const asked: RowsAsked = { datasetId, source: same ? "published" : "draft", params };
    const response = await client.run({ ...asked, unasked: true, skipDateReview: true }, signal);
    if (signal.aborted) return;
    setOpening(false);
    if (response.ok) return showRows(response.value, draft.query, asked);
    if (response.confirm) {
      return setPending({ mode: "direct", ask: response.confirm, again: true, from: runSource });
    }
    if (response.reason === "nothing_kept") return setUnread("costs");
    setUnread(unreadBy(errorKey(response), canManageAccess));
    if (response.status === 404 || response.status === 501) {
      return setNotice({ kind: "error", key: "runUnavailable" });
    }
    setNotice(failureNotice(errorKey(response), response));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on opening the table
  useEffect(() => {
    const controller = new AbortController();
    abortOpening.current = controller;
    void openRows(controller.signal);
    return () => controller.abort();
  }, []);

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
    again = false,
    from: RunSource = runSource,
  ) => {
    if (working.current) return stopWaiting();
    // What was asked for goes before what came on its own.
    abortOpening.current?.abort();
    setOpening(false);
    setNotice(null);
    setPending(null);
    const parameters = from === "draft" ? definition.parameters : await loadPublishedParameters();
    if (parameters === null) return;
    const built = buildRunParams(parameters, inputs);
    if (built.invalid.length > 0) {
      stopWaiting();
      return setNotice({
        kind: "error",
        key: "invalidParameters",
        values: { names: built.invalid.join(", ") },
      });
    }
    if (built.missing.length > 0) {
      stopWaiting();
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
    // Reading again what is already saved changes nothing of the draft, the same as opening it.
    // Running the query, on the other hand, is how its columns are measured.
    const measures = !again || localDirty;
    try {
      if (from === "draft" && (await saveDraft()) === null) return stopWaiting();
      const asked: RowsAsked = { datasetId, source: from, params: built.params };
      const request = {
        ...asked,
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
        if (response.confirm) return setPending({ mode, ask: response.confirm, again, from });
        const rewritten = takeRewritten();
        // Without the query engine (yet) the route does not exist: it is said apart, not as an
        // error.
        setUnread(unreadBy(errorKey(response), canManageAccess));
        const unavailable = response.status === 404 || response.status === 501;
        // Where nothing can be run, the text is kept all the same: there is no other way to know more.
        if (unavailable) setColumnsFrom(query);
        else stopWaiting();
        const key: ErrorKey = unavailable ? "unavailable" : errorKey(response);
        setNotice({
          ...(unavailable
            ? { kind: "error", key: "runUnavailable" }
            : failureNotice(key, response)),
          ...rewritten,
        });
        return;
      }
      const result = response.value;
      // Those of the published version say nothing of the query that is being written.
      showRows(result, from === "draft" ? query : null, asked);
      const rewritten = takeRewritten();
      if (rewritten !== null) {
        const rows = result.rows.length;
        setNotice({
          kind: "ok",
          ...(result.truncated
            ? { key: "onlyThoseKept" }
            : { key: "rowsKept", values: { rows, written: format.number(rows) } }),
          ...rewritten,
        });
      }
      // The result columns become those of the dataset (they are saved with the draft) and keep
      // their settings. If they do not fit (more columns than the cap), the definition stays the
      // same.
      const read = from === "draft" ? measuredColumns(result.columns, definition.columns) : null;
      if (read) {
        setRenamedColumns(read.adjusted);
        if (offerReview && reviewDates) {
          const suggestions =
            result.dateSuggestions ??
            read.columns
              .filter((c) => c.type === "date" || c.type === "datetime")
              .map((c) => ({ column: c.name, result: "unavailable" as const }));
          setReview({ query, suggestions });
        }
        if (measures && JSON.stringify(read.columns) !== JSON.stringify(definition.columns)) {
          setDefinition((d) => ({ ...d, columns: read.columns }));
        }
      }
      // Running the published one may mark (or unmark) the schema change on the server.
      if (from === "published") await refreshSchemaChange();
    } finally {
      abortRun.current = null;
      // It ended, well or badly: whatever ran is already in the server history.
      setHistoryRefresh((n) => n + 1);
      setRunning(false);
      setBackground(null);
      setCancelling(false);
    }
  };

  /** What the app wrote, if it is what was just read: it is said once, with its way back. */
  const takeRewritten = (): { readonly rewritten: Rewritten } | null => {
    const own = rewriting.current;
    rewriting.current = null;
    return own === null || own.after !== query ? null : { rewritten: own };
  };
  // The query is written first, and read with it already in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each turn is a query to read
  useEffect(() => {
    if (turn > 0) void run();
  }, [turn]);

  // ── Only some of the rows ────────────────────────────────────────────────────────────
  // They are of the query that was read: with another one written, the whole table is another one.
  const isRead = readWith !== null && (readWith.source === "published" || readQuery === query);
  const isCalculated = (name: string) =>
    drafted.some((one) => one.name === name && one.formula !== undefined);
  const looking = useLooks(
    desk.table,
    last?.findable === true && isRead
      ? async (looks, confirmRead, signal) => {
          // The source calculates with what the draft says, so that is written first.
          const ownDraft = looks.some((one) => isCalculated(one.column));
          if (ownDraft && (await saveDraft()) === null) return null;
          const answer = await client.run(
            {
              ...readWith,
              ...(ownDraft ? { source: "draft" as const } : {}),
              looks,
              datetimes: desk.table === null ? {} : datetimesSeen(desk.table),
              skipDateReview: true,
              ...(confirmRead === undefined ? {} : { confirmRead }),
            },
            signal,
          );
          return answer.ok ? { ...answer, value: desk.over(answer.value) } : answer;
        }
      : null,
  );
  const looks: Looks = {
    ...looking,
    choose: (at, next) => {
      desk.close();
      setSelected(null);
      looking.choose(at, next);
    },
  };
  /** Writes in the query that only those rows are brought, and reads it. */
  const keepLooked = async () => {
    let written: Rewritten | null = null;
    await guarded(async () => {
      const answer = await client.keepLooked(datasetId, {
        query,
        looks: looking.chosen.map((one) => one.of),
      });
      if (!answer.ok) return fail(answer);
      if (answer.value.query === null) return setNotice({ kind: "error", key: "cannotKeep" });
      written = { before: query, after: answer.value.query };
    });
    if (written !== null) write(written);
  };
  const write = (next: Rewritten) => {
    rewriting.current = next;
    setRunSource("draft");
    setQuery(next.after);
    setTurn((before) => before + 1);
  };
  const leaveAsItWas = ({ before }: Rewritten) => {
    setRunSource("draft");
    setQuery(before);
    setTurn((now) => now + 1);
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
    if ("key" in n && n.key === "calculatedInvalid") {
      const names = format.list(unmade.map((one) => one.label ?? one.name));
      return t("notices.calculatedInvalid", { count: unmade.length, names });
    }
    if (!("error" in n)) return t(`notices.${n.key}`, n.values);
    return n.run?.help ? helpText(n.run.help, locale) : t(`errors.${n.error}`);
  };

  const readsText = usePolicySummary();
  const now = useMinute();
  const reading = useTableReading(client, datasetId, derived, savedChanges);
  const reads =
    reading === null
      ? null
      : reading.saved
        ? table("fromCopy")
        : reading.policy === null
          ? table("live")
          : readsText(reading.policy);
  const { connectionName, connectorId } = dataset;
  const source = useMemo<EditorSource | null>(
    () =>
      connectionName === null || connectorId === null
        ? null
        : (datasets.find((one) => one.id === datasetId)?.source ?? {
            name: connectionName,
            connector: connectorId,
            family: null,
          }),
    [datasets, datasetId, connectionName, connectorId],
  );
  const named = useMakingName();
  const madeName = making === null ? null : named(making, desk.in.columns, environment.locale);
  const ownName = desk.isNew ? (madeName?.name ?? null) : null;
  const added = desk.isNew ? (making?.column ?? null) : null;
  const tables = useMemo(
    () =>
      withOpenTable(datasets, {
        id: datasetId,
        name: dataset.name,
        // The one that is being made is already among them.
        columns: added === null ? shown : [...shown, { ...added, label: ownName }],
        source,
      }),
    [datasets, datasetId, dataset.name, shown, added, ownName, source],
  );
  const model = modelOf(models, datasetId);
  const column = making === null ? (shown.find((one) => one.name === selected) ?? null) : null;
  // A chosen column is what the line talks about; what is looked at goes on being so.
  const isLooking = making === null && column === null && looks.chosen.length > 0;
  const goTo = (name: string) => {
    const own = shown.find((one) => one.name === name);
    if (own?.formula === undefined) {
      desk.close();
      return setSelected((before) => (before === name ? null : name));
    }
    setSelected(null);
    looking.clear();
    desk.openOn(own);
  };
  /** A column was touched, over its rows or in the list: it goes where one waits for it, or it is gone to. */
  const choose = (name: string) => {
    if (name === NEW_COLUMN || name === making?.of) return;
    if (desk.takes) return desk.serves(name) === true ? desk.place(name) : undefined;
    if (!desk.isNew) goTo(name);
  };
  const startColumnHere = () => {
    setSelected(null);
    setPanel(null);
    looking.clear();
    desk.start();
  };
  const addColumn = () => {
    if (making === null) return;
    const next = addedColumn(making, madeName?.name ?? "", shown);
    if (next === null) return;
    setDefinition((before) => ({
      ...before,
      columns: withAddedColumn(before.columns, shown, next),
    }));
    desk.close();
  };
  const removeColumns = (names: readonly string[]) => {
    const removed = drafted.flatMap((one, at) =>
      names.includes(one.name) ? [[at, one] as const] : [],
    );
    setDefinition((before) => ({
      ...before,
      columns: before.columns.filter((one) => !names.includes(one.name)),
    }));
    desk.close();
    const labels = removed.map(([, one]) => one.label ?? one.name);
    setNotice({
      kind: "ok",
      key: "columnsRemoved",
      values: { count: labels.length, names: format.list(labels) },
      removed,
    });
  };
  const gridMaking: GridMaking | null =
    making === null
      ? null
      : {
          name: desk.name,
          label: madeName?.name ?? "",
          stale: desk.reading?.problem != null,
          fresh: desk.fresh,
          uses: desk.uses,
          serves: desk.serves,
          onTouch: desk.takes || !desk.isNew ? choose : null,
          only: desk.only,
        };
  const changeColumn = (next: DatasetColumn) =>
    setDefinition((before) => ({
      ...before,
      columns: changedColumns(before.columns, shown, next),
    }));
  const accessOf = (name: string): ColumnAccess | null => {
    if (accessDraft.sheet === null) return null;
    const { sheet, choices } = accessDraft;
    return effectiveClass(
      name,
      added === null ? shown : [...shown, added],
      (one) =>
        choices.get(one) ?? sheet.columns.find((rule) => rule.column === one)?.class ?? "normal",
    );
  };
  const stopping = cancelling || (background !== null && background.jobId === null);
  const stopReading = () => {
    if (!opening) return cancelRun();
    abortOpening.current?.abort();
    setOpening(false);
    setUnread("stopped");
  };
  const openPanel = (next: TablePanel | null) => {
    setListed(false);
    setPanel(next);
  };
  // What is seen may bring columns the version does not know: that is worth publishing, although
  // nobody changed anything here.
  const unknownColumns =
    measured !== drafted && JSON.stringify(measured) !== JSON.stringify(drafted);
  const publishable =
    localDirty ||
    draftMeta.dirty ||
    unknownColumns ||
    dataset.published === null ||
    versions[0]?.id !== publishedId;
  const unsavedPanel = PANELS.find((one) => unsavedPanels[one]) ?? null;
  const usesValues = runParameters.length > 0;

  /** The dates nobody said yet what each row of them stands for. */
  const suggested =
    review?.query === query && runSource === "draft" && !versions.length
      ? review.suggestions.filter((suggestion, index) => {
          const own = drafted.find((one) => one.name === suggestion.column);
          if (own?.dateUnit || (own && own.type !== "date" && own.type !== "datetime"))
            return false;
          return (
            suggestion.result !== "ambiguous" ||
            review.suggestions.findIndex((one) => one.column === suggestion.column) === index
          );
        })
      : [];

  const [firstUnmade] = unmade;
  const ofUnmade = notice !== null && "key" in notice && notice.key === "calculatedInvalid";
  const notices = (
    <>
      {/* Once they are mended there is nothing left to say. */}
      {notice && !(ofUnmade && firstUnmade === undefined) ? (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`flex items-start gap-3 rounded-theme border px-3 py-2 text-body ${notice.kind === "error" ? "border-danger text-danger" : ""}`}
        >
          <div className="flex min-h-8 min-w-0 flex-1 flex-col justify-center gap-1">
            <span>{noticeText(notice)}</span>
            {"run" in notice && notice.run ? <RunFailureList run={notice.run} /> : null}
          </div>
          {ofUnmade && firstUnmade !== undefined && making?.of !== firstUnmade.name ? (
            <button
              type="button"
              onClick={() => goTo(firstUnmade.name)}
              className={`${buttonSecondary} h-8 px-3`}
            >
              {t("calculated.see", { name: firstUnmade.label ?? firstUnmade.name })}
            </button>
          ) : null}
          {notice.removed === undefined ? null : (
            <button
              type="button"
              onClick={() => {
                const { removed = [] } = notice;
                setNotice(null);
                setDefinition((before) => ({
                  ...before,
                  columns: withColumnsBack(before.columns, removed),
                }));
              }}
              className={`${buttonSecondary} h-8 px-3`}
            >
              {table("looking.undo")}
            </button>
          )}
          {notice.rewritten !== undefined && notice.rewritten.after === query ? (
            <button
              type="button"
              disabled={running || busy}
              onClick={() => notice.rewritten && leaveAsItWas(notice.rewritten)}
              className={`${buttonSecondary} h-8 px-3`}
            >
              {table("looking.undo")}
            </button>
          ) : null}
          {staleDraft ? (
            <button type="button" onClick={reload} className={`${buttonSecondary} h-8 px-3`}>
              {t("actions.reload")}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={table("dismiss")}
            title={table("dismiss")}
            className={iconButtonClass("ghost", "small")}
            onClick={() => setNotice(null)}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      ) : null}
      {pendingRestore ? (
        <div
          role="alertdialog"
          aria-label={t("restore.title")}
          className="flex flex-col gap-2 rounded-theme border border-warning px-3 py-3 text-body"
        >
          <p>{t("restore.warning", { number: pendingRestore.number })}</p>
          <div className="flex flex-wrap gap-2">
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
      <LooksProblem looks={looks} />
      {dataset.schemaChange ? (
        <SchemaChangeNotice change={dataset.schemaChange} affected={usages ?? []} />
      ) : null}
      {pending ? (
        <ReadConfirmNotice
          ask={pending.ask}
          onCancel={() => {
            setPending(null);
            stopWaiting();
            if (last === null) setUnread("costs");
            // Without reading it, the table goes on being the one that is seen.
            const own = rewriting.current;
            rewriting.current = null;
            if (own !== null && own.after === query) setQuery(own.before);
          }}
          onConfirm={() =>
            void run(
              pending.mode,
              { bytesRead: pending.ask.estimatedBytesRead },
              pending.again,
              pending.from,
            )
          }
        />
      ) : null}
      {estimate ? <EstimateNotice state={estimate} onClose={() => setEstimate(null)} /> : null}
      {suggested.map((suggestion) => (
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
            setReview((before) =>
              before === null
                ? null
                : {
                    ...before,
                    suggestions: before.suggestions.filter((one) => one !== suggestion),
                  },
            );
          }}
        />
      ))}
      <StaleNotice last={last} />
      {renamedColumns > 0 ? (
        <p role="status" className="text-support text-muted-foreground">
          {t("columns.renamed", { count: renamedColumns })}
        </p>
      ) : null}
    </>
  );

  return (
    <>
      <PublishImpactDialog slug={slug} pending={impact} onClose={closeImpact} />
      <Workbench
        flush
        bar={
          <WorkbenchBar
            back={workspaceHref(slug, "/data")}
            backLabel={t("header.back")}
            title={
              <h1 className="flex min-w-0 text-body-large font-strong">
                <button
                  type="button"
                  title={table("rename")}
                  className="min-w-0 truncate rounded-theme px-1 hover:bg-accent hover:text-accent-foreground"
                  onClick={() => setPanel("about")}
                >
                  {dataset.name}
                </button>
              </h1>
            }
            state={
              <>
                {last === null ? null : (
                  <>
                    <span className="numeric @max-[26rem]/bar:sr-only">
                      {table(last.truncated ? "firstRows" : "rowCount", {
                        rows: last.rows.length,
                        written: format.number(last.rows.length),
                      })}
                    </span>
                    <span aria-hidden className="@max-[26rem]/bar:hidden">
                      ·
                    </span>
                  </>
                )}
                <span data-testid="draft-state">
                  {unadded ? (
                    <UnsavedMark>{t("header.unadded")}</UnsavedMark>
                  ) : localDirty ? (
                    <UnsavedMark>{t("header.unsaved")}</UnsavedMark>
                  ) : unsavedPanel !== null ? (
                    <button type="button" onClick={() => setPanel(unsavedPanel)}>
                      <UnsavedMark>
                        {table("unsavedPanel", { name: table(`panels.${unsavedPanel}`) })}
                      </UnsavedMark>
                    </button>
                  ) : draftMeta.dirty ? (
                    t("header.draftAhead")
                  ) : (
                    t("header.saved")
                  )}
                </span>
                <span aria-hidden className="@max-[36rem]/bar:hidden">
                  ·
                </span>
                <span className="@max-[36rem]/bar:sr-only">
                  {dataset.published
                    ? t("header.published", { number: dataset.published.number })
                    : t("header.unpublished")}
                </span>
              </>
            }
            tools={
              <button
                type="button"
                aria-label={table("history")}
                title={table("history")}
                aria-pressed={panel === "history"}
                className={iconButtonClass("ghost")}
                onClick={() => setPanel(panel === "history" ? null : "history")}
              >
                <History aria-hidden className="size-4" />
              </button>
            }
            views={
              <Segmented
                label={table("view")}
                options={[
                  { value: "rows", label: table("rows") },
                  { value: "sql", label: table("sql") },
                ]}
                value={view}
                onChange={setView}
              />
            }
          >
            <button
              type="button"
              disabled={busy || running || !localDirty}
              onClick={() => void onSaveDraft()}
              className={buttonSecondary}
            >
              {t("actions.saveDraft")}
            </button>
            <Popover
              label={t("saveVersion.title")}
              align="end"
              open={publishing}
              onOpenChange={setPublishing}
              trigger={
                <button
                  type="button"
                  disabled={busy || waiting !== null || !publishable}
                  className={buttonPrimary}
                >
                  {t("actions.publish")}
                </button>
              }
            >
              <SaveVersionForm
                busy={busy}
                publishedChanged={draftMeta.publishedChanged}
                onSave={onFreeze}
              />
            </Popover>
          </WorkbenchBar>
        }
        list={
          <TableData
            slug={slug}
            datasetId={datasetId}
            datasets={tables}
            models={models}
            selected={making === null ? selected : (making.of ?? NEW_COLUMN)}
            onSelect={choose}
            onClose={() => setListed(false)}
          />
        }
        listed={listed}
        onList={() => {
          setPanel(null);
          setListed(true);
        }}
        listName={data("label")}
        covered={panel !== null}
        strip={
          making !== null && madeName !== null ? (
            <MakingStrip
              key={making.of ?? NEW_COLUMN}
              desk={desk}
              environment={environment}
              name={madeName.name}
              proposed={madeName.proposed}
              slug={slug}
              datasetId={datasetId}
              model={model}
              access={canManageAccess && desk.name !== null ? accessOf(desk.name) : null}
              onAccess={() => openPanel("access")}
              onAdd={addColumn}
              onRemove={removeColumns}
            />
          ) : (
            <Strip
              whole={isLooking}
              label={
                isLooking
                  ? table("looking.looking")
                  : column === null
                    ? table("aboutTable")
                    : table("aboutColumn", { name: column.label ?? column.name })
              }
            >
              {isLooking ? (
                <LooksLine
                  looks={looks}
                  shown={shown}
                  environment={environment}
                  keeping={busy || running}
                  onKeep={
                    isRead &&
                    readQuery === query &&
                    looks.named &&
                    // The query does not know what is calculated after it.
                    !looks.chosen.some((one) => isCalculated(one.of.column))
                      ? () => void keepLooked()
                      : null
                  }
                />
              ) : column === null ? (
                <TableSentence
                  slug={slug}
                  source={source}
                  reads={reads}
                  values={definition.parameters.length}
                  undeclared={undeclared.length}
                  usages={usages}
                  readAt={
                    readAt === null
                      ? null
                      : format.relative(readAt, new Date(Math.max(now.getTime(), readAt.getTime())))
                  }
                  running={running || opening}
                  cancelling={stopping}
                  open={panel}
                  onOpen={openPanel}
                  onRead={() => void run("direct", undefined, true)}
                  onCancel={stopReading}
                />
              ) : (
                <ColumnSentence
                  column={column}
                  repeated={shown.filter((one) => one.name === column.name).length > 1}
                  example={exampleOf(desk.table, desk.all, column, environment)}
                  access={canManageAccess ? accessOf(column.name) : null}
                  running={running || opening}
                  cancelling={stopping}
                  onCancel={stopReading}
                  onAccess={() => openPanel("access")}
                  onChange={changeColumn}
                  onDone={() => setSelected(null)}
                />
              )}
            </Strip>
          )
        }
        side={
          panel === null ? null : (
            <SidePanel wide title={table(`panels.${panel}`)} onClose={() => setPanel(null)}>
              {panel === "history" ? (
                <HistoryPanel
                  client={client}
                  datasetId={datasetId}
                  versions={versions}
                  publishedId={publishedId}
                  saveDraftFirst={async () => (await saveDraft()) !== null}
                  onPublish={(version) => void onPublish(version)}
                  onRestore={onRestore}
                  busy={busy}
                  readOnly={false}
                  currentUserId={currentUserId}
                  refresh={historyRefresh}
                />
              ) : (
                <div className="flex flex-col gap-6 p-4 [&>*+*]:border-t [&>*+*]:pt-6">
                  {panel === "about" ? (
                    <>
                      {derived ? (
                        chain === null ? (
                          <p role="status" className="text-muted-foreground">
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
                      <DetailsForm
                        key={dataset.updatedAt}
                        dataset={dataset}
                        connections={connections}
                        busy={busy}
                        onSave={onSaveDetails}
                        draft={detailsDraft}
                      />
                    </>
                  ) : null}
                  {panel === "values" ? (
                    <ParametersPanel
                      parameters={definition.parameters}
                      columns={definition.columns}
                      onChange={(parameters) => setDefinition((d) => ({ ...d, parameters }))}
                      undeclared={undeclared}
                      problems={problems}
                    />
                  ) : null}
                  {panel === "access" ? (
                    <AccessPanel
                      slug={slug}
                      client={accessClient}
                      datasetId={datasetId}
                      publishedId={publishedId}
                      draftColumns={definition.columns}
                      draft={accessDraft}
                      onDraft={setAccessDraft}
                      chosen={making?.of ?? selected}
                    />
                  ) : null}
                  {panel === "reading" ? (
                    <>
                      <SavedDatasetPanel
                        client={client}
                        datasetId={datasetId}
                        chain={chain}
                        derived={derived}
                        onSettingsSaved={() => setSavedChanges((count) => count + 1)}
                        draft={savedCopyDraft}
                      />
                      {derived ? null : (
                        <CachePolicyForm
                          client={client}
                          datasetId={datasetId}
                          policyDraft={policyDraft}
                          staleDraft={staleCacheDraft}
                          onSaved={() => setSavedChanges((count) => count + 1)}
                        />
                      )}
                      {chain === null ? (
                        <p role="status" className="text-muted-foreground">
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
                      )}
                      <section aria-label={table("lastReading")} className="flex flex-col gap-2">
                        <h3 className="text-body font-strong">{table("lastReading")}</h3>
                        <CacheInfo last={last} />
                      </section>
                    </>
                  ) : null}
                </div>
              )}
            </SidePanel>
          )
        }
      >
        <div className="flex min-w-0 flex-col max-lg:flex-1 lg:h-full">
          <div className="flex shrink-0 flex-col gap-2 overflow-y-auto border-b p-3 empty:hidden lg:max-h-2/5">
            {notices}
          </div>
          {/* It stays mounted: the cursor and what can be undone in it are kept. */}
          <div hidden={view !== "sql"} className="shrink-0 border-b">
            <SqlEditor
              value={query}
              onChange={setQuery}
              onSave={() => void onSaveDraft()}
              onRun={() => void run()}
              sources={sources}
              catalog={catalog}
              label={t("editor.label")}
              placeholder={t("editor.placeholder")}
              keyboardHint={t("editor.keyboardHint")}
            />
            <section
              aria-label={t("run.title")}
              className="flex flex-wrap items-center gap-2 border-t px-3 py-2"
            >
              <button
                type="button"
                disabled={running || busy}
                onClick={() => void run()}
                className={`${buttonPrimary} gap-2`}
              >
                <Play aria-hidden className="size-4" />
                {running && !background ? t("run.running") : t("run.button")}
              </button>
              <div className="w-44">
                <select
                  aria-label={t("run.source")}
                  value={runSource}
                  onChange={(e) =>
                    setRunSource(e.target.value === "published" ? "published" : "draft")
                  }
                  className={inputClass}
                >
                  <option value="draft">{t("run.sources.draft")}</option>
                  <option value="published" disabled={dataset.published === null}>
                    {t("run.sources.published")}
                  </option>
                </select>
              </div>
              {derived ? null : (
                <>
                  <button
                    type="button"
                    disabled={running || busy}
                    onClick={() => void run("background")}
                    className={buttonGhost}
                  >
                    {background ? t("run.backgroundRunning") : t("run.background")}
                  </button>
                  <button
                    type="button"
                    disabled={running || busy || estimate?.kind === "loading"}
                    onClick={() => void estimateCost()}
                    className={buttonGhost}
                  >
                    {estimate?.kind === "loading" ? t("estimate.estimating") : t("estimate.button")}
                  </button>
                </>
              )}
              {offerReview ? (
                <label className="flex items-center gap-2 text-support">
                  <input
                    type="checkbox"
                    checked={reviewDates}
                    disabled={running}
                    onChange={(e) => setReviewDates(e.target.checked)}
                  />
                  {t("dateUnit.check")}
                </label>
              ) : null}
              {last !== null && readQuery !== null && readQuery !== query && !running ? (
                <p role="status" className="ml-auto text-caption text-muted-foreground">
                  {table("rowsFromBefore")}
                </p>
              ) : null}
            </section>
          </div>
          {usesValues ? (
            <form
              className="flex shrink-0 flex-wrap items-end gap-3 border-b px-3 py-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run();
              }}
            >
              <RunParameters parameters={runParameters} inputs={inputs} onChange={setInputs} />
              <button type="submit" disabled={running || busy} className={buttonSecondary}>
                {table("readWith")}
              </button>
            </form>
          ) : null}
          <div className="relative min-h-0 flex-1 max-lg:min-h-60">
            {last !== null && looks.base !== null ? (
              <div className={`absolute inset-0 ${running || looks.seeking ? "opacity-50" : ""}`}>
                <ResultsGrid
                  table={looks.base}
                  shown={desk.all}
                  {...(desk.table === null ? {} : { sample: desk.table })}
                  looks={making === null ? looks : null}
                  making={gridMaking}
                  {...(running || opening ? {} : { onAdd: startColumnHere })}
                  environment={environment}
                  selected={selected}
                  onSelect={choose}
                />
              </div>
            ) : running || opening ? (
              <ReadingRows label={table("reading")} />
            ) : unread === null ? null : (
              <NoRows
                text={table(`unread.${unread}`)}
                {...(unread === "blocked" && panel !== "access"
                  ? { action: { name: table("whoSees"), act: () => setPanel("access") } }
                  : unread === "costs" ||
                      unread === "stopped" ||
                      unread === "failed" ||
                      unread === "blocked"
                    ? {
                        action: {
                          name: table("readRows"),
                          act: () => void run("direct", undefined, true),
                        },
                      }
                    : unread === "empty" && view === "rows"
                      ? derived
                        ? { action: { name: table("chooseTables"), act: () => setPanel("about") } }
                        : { action: { name: table("writeQuery"), act: () => setView("sql") } }
                      : {})}
              />
            )}
          </div>
        </div>
      </Workbench>
    </>
  );
}

/** With what some rows were asked for. */
type RowsAsked = Pick<RunRequest, "datasetId" | "source" | "params">;

const PANELS: readonly TablePanel[] = ["about", "reading", "values", "access", "history"];
