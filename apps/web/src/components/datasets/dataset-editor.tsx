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
import { helpText } from "@/lib/source-help";
import { AccessPanel } from "./access-panel";
import { CachePolicyForm } from "./cache-policy-form";
import { ColumnsPanel } from "./columns-panel";
import { DetailsForm } from "./details-form";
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
 * Lo que dice la franja de avisos: un texto de `datasets.notices`, o un error del servidor, con
 * lo que el motor de consultas haya contado de él.
 */
type Notice =
  | { kind: "ok" | "error"; key: NoticeKey; values?: Record<string, string | number> }
  | { kind: "error"; error: ErrorKey; run?: RunFailureDetails };

/** El aviso de un fallo, con los detalles del motor si los trae. */
const failureNotice = (key: ErrorKey, failure: Pick<ApiFailure, "run">): Notice =>
  failure.run ? { kind: "error", error: key, run: failure.run } : { kind: "error", error: key };

/**
 * La pestaña del acceso a datos (ADR 0273). No está en `TABS` porque no la ve todo el que edita:
 * solo quien administra el acceso. Va después de la de columnas, que es de lo que trata.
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
  /** Quien edita: el historial dice "por ti" en sus ejecuciones y filtra las suyas. */
  currentUserId: string;
  /** Con qué parte un corte de fecha nuevo en «Resumen de»: lo que dice el espacio. */
  cutDefaults: CutDefaults;
  /** Quien edita administra además el acceso a datos: ve la pestaña de las clases de columna. */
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
  const [revision, setRevision] = useState(initial.draft.revision);
  const [saved, setSaved] = useState(() => ({
    query: initial.draft.query,
    definition: JSON.stringify(initial.draft.definition),
  }));
  const [draftMeta, setDraftMeta] = useState({
    dirty: initial.draft.dirty,
    publishedChanged: initial.draft.publishedChanged,
  });
  // Lee de otros datasets guardados y no de una conexión (ADR 0275).
  const derived = initial.dataset.connectionId === null;
  const [tab, setTab] = useState<EditorTab>(
    derived && initial.draft.definition.references.length === 0 ? "sources" : "results",
  );
  /** Cuántas veces la persona eligió una pestaña (ver `resultsUnlessMoved`). */
  const tabChoices = useRef(0);
  const tabs: readonly EditorTab[] = (canManageAccess ? TABS_WITH_ACCESS : TABS).filter((id) =>
    derived ? id !== "cache" : id !== "sources",
  );
  /** Los datasets del espacio y qué lee cada uno. `null`: todavía no llega. */
  const [chain, setChain] = useState<ChainDatasetDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [staleDraft, setStaleDraft] = useState(false);
  const [savingVersion, setSavingVersion] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<VersionSummaryDto | null>(null);
  const [runSource, setRunSource] = useState<"draft" | "published">("draft");
  /** Los parámetros de la versión publicada, que son los que valen al ejecutarla. */
  const [publishedParameters, setPublishedParameters] = useState<{
    versionId: string;
    parameters: DatasetParameter[];
  } | null>(null);
  const [inputs, setInputs] = useState<RunInputs>({});
  const [running, setRunning] = useState(false);
  /** Corre por la cola, no dentro de la petición, y su número cuando ya se aceptó. */
  const [background, setBackground] = useState<{ jobId: string | null } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  /** Corta la petición que espera la respuesta: la consulta se cancela en la fuente. */
  const abortRun = useRef<AbortController | null>(null);
  const [last, setLast] = useState<RunResponseDto | null>(null);
  /** Sube cuando termina una ejecución: el historial vuelve a pedirse desde el principio. */
  const [historyRefresh, setHistoryRefresh] = useState(0);
  /** Lo que la fuente estima de la consulta, antes de ejecutarla (ADR 0090). */
  const [estimate, setEstimate] = useState<EstimateState | null>(null);
  const abortEstimate = useRef<AbortController | null>(null);
  /**
   * Lo que se pidió ejecutar y el motor detuvo hasta que se confirme (ADR 0090), con lo que dijo
   * su rechazo: lo que la fuente estima y el umbral de la conexión.
   */
  const [pending, setPending] = useState<{
    mode: "direct" | "background";
    ask: ReadConfirmationAsk;
  } | null>(null);
  /** Lo que consume el dataset, para decir qué afecta un cambio de esquema de la fuente. */
  const [affected, setAffected] = useState<{ kind: string; id: string; name: string }[]>([]);
  /** Columnas de la última medición a las que se les cambió el nombre (vacío o demasiado largo). */
  const [renamedColumns, setRenamedColumns] = useState(0);
  /** Hay una acción en curso (guardar, publicar, volver): otra no parte hasta que termine. */
  const working = useRef(false);
  /** El guardado del borrador que está en camino, si hay uno. */
  const savingDraft = useRef<Promise<number | null> | null>(null);
  const cancelRestore = useRef<HTMLButtonElement | null>(null);
  /** La caja que desplaza la barra de pestañas cuando no cabe a lo ancho. */
  const tabScroller = useRef<HTMLDivElement | null>(null);

  const localDirty = query !== saved.query || JSON.stringify(definition) !== saved.definition;
  /**
   * Lo elegido en «Acceso» y todavía sin guardar. Vive aquí y no en la pestaña: cambiar de
   * pestaña, o que ejecutar lleve a Resultados, no lo pierde.
   */
  const [accessDraft, setAccessDraft] = useState<AccessDraft>(EMPTY_ACCESS_DRAFT);
  const accessUnsaved = useMemo(
    () => unsavedClasses(accessDraft, definition.columns),
    [accessDraft, definition.columns],
  );
  /** Algo se perdería al irse de la página: del borrador o de las clases de columna. */
  const unsaved = localDirty || accessUnsaved > 0;
  const problems = useMemo(() => definitionProblems(definition), [definition]);
  const definitionValid = problems.length === 0;
  const undeclared = useMemo(
    () => undeclaredParameters(query, definition.parameters),
    [query, definition.parameters],
  );
  // Las tablas y columnas de la conexión del dataset. Si la persona no ve toda la conexión, el
  // servidor se niega y el editor no ofrece nombres (ADR 0111). Uno que lee de otros ofrece las
  // tablas y columnas de los orígenes que nombra.
  const catalog = useMemo(
    () =>
      dataset.connectionId === null
        ? referenceCatalog(definition.references, chain ?? [])
        : createCatalogLookup(slug, dataset.connectionId),
    [slug, dataset.connectionId, definition.references, chain],
  );
  // Lo que se sabe de la cadena cambia al publicar, y se vuelve a pedir al abrir lo que lo usa.
  const chainTab = tab === "sources" || tab === "summary" || tab === "saved" ? tab : null;
  const chainVersion = dataset.published?.id ?? null;
  /** Cuántas veces se cambió desde aquí cómo se guarda este dataset. */
  const [savedChanges, setSavedChanges] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: publicar, guardar el modo o cambiar de pestaña lo renueva.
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

  // Con cambios sin guardar, salir pide confirmar: el navegador avisa al cerrar o recargar, y un
  // enlace de la propia app (la barra lateral, «volver») pregunta antes de cambiar de pantalla.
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

  // La confirmación de reemplazar el borrador toma el foco al aparecer, en la opción que no pierde nada.
  useEffect(() => {
    if (pendingRestore) cancelRestore.current?.focus();
  }, [pendingRestore]);

  // La pestaña elegida queda a la vista dentro de la barra, la elija un clic, el teclado o el
  // código (ejecutar pasa a Resultados). Solo se mueve la barra, de lado: la página no salta.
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

  // Salir del editor corta lo que espera respuesta (la consulta se cancela en la fuente) y deja
  // de preguntar por una consulta larga, que sigue en la cola (revisión).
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
   * Los parámetros con que se ejecuta lo elegido: los del borrador, o los de la versión
   * publicada, que se piden una vez por versión. `null` si no se pudieron leer (y lo dice).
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

  /** Pone al día la ficha, las versiones y el estado del borrador, sin tocar lo que se está escribiendo. */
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
   * Guarda el borrador si cambió y devuelve su revisión. Devuelve `null` si no se pudo, y la
   * pantalla dice por qué.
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
   * Guarda el borrador, de a uno. Si ya hay un guardado en camino (dos veces el atajo, o ejecutar
   * mientras se guarda), no se manda otro con la misma revisión, que el servidor rechazaría como
   * si el borrador hubiera cambiado en otra pestaña: se espera el que está en camino.
   */
  const saveDraft = useCallback((): Promise<number | null> => {
    if (savingDraft.current) return savingDraft.current;
    const task = writeDraft().finally(() => {
      savingDraft.current = null;
    });
    savingDraft.current = task;
    return task;
  }, [writeDraft]);

  /** Corre una acción que cambia algo. Mientras corre, otra acción no parte. */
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

  /** La pestaña que elige la persona. */
  const chooseTab = (next: EditorTab) => {
    tabChoices.current += 1;
    setTab(next);
  };

  /**
   * Se llama al pedir algo que termina en Resultados. Lo que devuelve pasa a esa pestaña solo si
   * la persona no eligió otra mientras el servidor respondía.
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

  const onSaveDetails = (change: Parameters<typeof client.update>[1]) =>
    guarded(async () => {
      const response = await client.update(datasetId, change);
      if (!response.ok) return fail(response);
      setDataset(response.value);
      setNotice({ kind: "ok", key: "detailsSaved" });
    });

  const reload = () => {
    window.location.reload();
  };

  /** Vuelve a leer la ficha: el servidor deja ahí el aviso de cambio de esquema. */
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: leer de nuevo solo cuando cambia el aviso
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

  // Una estimación es de lo que se ve cuando se pidió: si cambia el texto, los valores, qué se
  // ejecuta o la conexión, deja de valer y se quita.
  // biome-ignore lint/correctness/useExhaustiveDependencies: lo que cambia es justo lo que invalida.
  useEffect(() => {
    abortEstimate.current?.abort();
    setEstimate(null);
    setPending(null);
  }, [query, definition.parameters, inputs, runSource, dataset.connectionId]);

  /**
   * Ejecuta. El umbral de aviso de la conexión lo hace cumplir el motor (ADR 0090): si lo que la
   * fuente estima lo alcanza, la ejecución vuelve rechazada sin haber corrido, con lo estimado y
   * el umbral, y aquí se pide confirmar (`pending`). `accepted` es lo que quien confirma aceptó
   * leer: viaja con la petición, y el motor vuelve a pedir si lo que ahora estima es más.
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
          : await client.run(request, controller.signal);
      if (!response.ok) {
        // El motor pide confirmar la lectura: nada se ejecutó. Se muestra lo que dijo y se espera.
        if (response.confirm) return setPending({ mode, ask: response.confirm });
        // Sin el motor de consultas (todavía) la ruta no existe: se dice aparte, no como un error.
        const unavailable = response.status === 404 || response.status === 501;
        const key: ErrorKey = unavailable ? "unavailable" : errorKey(response);
        setNotice(
          unavailable ? { kind: "error", key: "runUnavailable" } : failureNotice(key, response),
        );
        return;
      }
      const result = response.value;
      setLast(result);
      // Antes de esperar nada más: quien elija otra pestaña mientras tanto se queda en ella.
      showResults();
      // Las columnas del resultado pasan a ser las del dataset (se guardan con el borrador) y
      // conservan sus ajustes. Si no caben (más columnas que el tope), la definición queda igual.
      const measured =
        runSource === "draft" ? measuredColumns(result.columns, definition.columns) : null;
      if (measured) {
        setRenamedColumns(measured.adjusted);
        if (JSON.stringify(measured.columns) !== JSON.stringify(definition.columns)) {
          setDefinition((d) => ({ ...d, columns: measured.columns }));
        }
      }
      // Ejecutar la publicada puede marcar (o desmarcar) el cambio de esquema en el servidor.
      if (runSource === "published") await refreshSchemaChange();
    } finally {
      abortRun.current = null;
      // Terminó, bien o mal: lo que haya corrido ya está en el historial del servidor.
      setHistoryRefresh((n) => n + 1);
      setRunning(false);
      setBackground(null);
      setCancelling(false);
    }
  };

  /**
   * Estima lo que costaría ejecutar lo elegido, sin ejecutarlo (ADR 0090): pide los mismos
   * valores que `run`, guarda antes el borrador (la fuente estima el texto que se guardó) y le
   * pregunta a la fuente. La estimación no deja nada en el historial.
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
      // Pidió otra, o cambió la consulta mientras tanto: esta respuesta ya no es de lo que se ve.
      if (controller.signal.aborted) return;
      setEstimate(estimateStateOf(response, runSource === "published"));
    } finally {
      if (abortEstimate.current === controller) abortEstimate.current = null;
    }
  };

  /** Cancela lo que corre: cortando la petición, o pidiéndolo a la cola si corre por ella. */
  const cancelRun = () => {
    setCancelling(true);
    if (background?.jobId) void client.cancelJob(background.jobId);
    else abortRun.current?.abort();
  };

  // Un error de la fuente con ayuda dice qué hacer: reemplaza al texto general de su clase.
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
            {/* Aparte del borrador: las clases de columna se guardan en su pestaña. */}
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

      {dataset.schemaChange ? (
        <SchemaChangeNotice change={dataset.schemaChange} affected={affected} />
      ) : null}

      <section
        aria-label={t("run.title")}
        className="flex flex-col gap-3 rounded-theme-large border bg-card p-4 text-card-foreground"
      >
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
                    // Sin esto la flecha, además de cambiar de pestaña, desplaza la barra y
                    // deja cortada la pestaña que recibe el foco.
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
                  {id === ACCESS_TAB && accessUnsaved > 0 ? (
                    // Se ve desde cualquier pestaña: lo elegido sigue ahí y falta guardarlo.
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
              <CachePolicyForm client={client} datasetId={datasetId} />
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
              onSave={(change) => void onSaveDetails(change)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
