"use client";

import { ACCESS_COLUMN_NAME_MAX_LENGTH, COLUMN_CLASSES, type ColumnClass } from "@mixto/core";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import type { DatasetAccessDto, OpenDatasetsDto } from "@/lib/data-access-api";
import type { DataAccessClient } from "@/lib/data-access-client";
import {
  type AccessDraft,
  type AccessRow,
  accessRows,
  addedName,
  brokenColumns,
  changedRows,
  classesToSave,
  confirmationOf,
  fitsClassLimit,
  type KnownColumn,
} from "@/lib/data-access-form";
import { datasetPageHref, type ErrorKey, errorKey } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";

type Status =
  | { kind: "idle" }
  | { kind: "saved" }
  /** Otra persona cambió la política mientras se miraba: no se guardó nada. */
  | { kind: "stale" }
  | { kind: "invalid" }
  | { kind: "error"; key: ErrorKey };

/**
 * Los demás datasets publicados de la conexión que no tienen ninguna política: siguen entregando
 * todo (ADR 0032). La lista se puede leer entera, de a una página.
 */
function OpenDatasets({
  slug,
  open,
  loading,
  failed,
  onMore,
}: {
  slug: string;
  open: OpenDatasetsDto;
  loading: boolean;
  failed: boolean;
  onMore: (after: string) => void;
}) {
  const t = useTranslations("datasets.access.open");
  const titleId = useId();
  if (open.total === 0) return null;
  const { next } = open;
  return (
    <section className="flex flex-col gap-2" aria-labelledby={titleId}>
      <h4 id={titleId} className="text-body font-emphasis">
        {t("title", { count: open.total })}
      </h4>
      <p className="text-body text-muted-foreground">{t("body")}</p>
      <ul className="flex flex-col gap-1 text-body">
        {open.datasets.map((dataset) => (
          <li key={dataset.id}>
            <Link href={datasetPageHref(slug, dataset.id)} className="underline">
              {dataset.name}
            </Link>
          </li>
        ))}
      </ul>
      {next !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading}
            onClick={() => onMore(next)}
            className={`${buttonSecondary} h-8 px-3`}
          >
            {t("more", { count: open.total - open.datasets.length })}
          </button>
          {failed ? (
            <span role="alert" className="text-body text-danger">
              {t("moreFailed")}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * La clase de cada columna de un dataset: normal, sensible u oculta (ADR 0273). La ve quien
 * administra el acceso a datos. Lo que se marca vale para todas las versiones del dataset y lo
 * aplica el motor a quien lea. Habla con `/api/w/[slug]/datasets/[id]/access`.
 */
export function AccessPanel({
  slug,
  client,
  datasetId,
  publishedId,
  draftColumns,
  draft,
  onDraft,
}: {
  slug: string;
  client: DataAccessClient;
  datasetId: string;
  /** La versión publicada que conoce el editor: si cambia, la ficha se vuelve a pedir. */
  publishedId: string | null;
  /** Las columnas del borrador de quien mira, que pueden no estar publicadas todavía. */
  draftColumns: readonly KnownColumn[];
  /**
   * Lo elegido sin guardar y la última ficha leída. Lo lleva quien muestra el panel, que vive más
   * que esta pestaña: así salir de ella no pierde lo elegido.
   */
  draft: AccessDraft;
  /** Cambia lo anterior, a partir de como esté en ese momento. */
  onDraft: (change: (draft: AccessDraft) => AccessDraft) => void;
}) {
  const t = useTranslations("datasets.access");
  const titleId = useId();
  /** La ficha ya se leyó en esta visita a la pestaña: lo que se muestra es de ahora. */
  const [read, setRead] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Sube para volver a pedir la ficha sin perder lo elegido en pantalla. */
  const [reload, setReload] = useState(0);

  // Qué ficha se pide. Es otra cuando el editor publica una versión nueva y cuando quien mira pide
  // cargar lo guardado, aunque el dataset sea el mismo: por eso el pedido lleva las tres cosas.
  const request = useMemo(
    () => ({ datasetId, publishedId, reload }),
    [datasetId, publishedId, reload],
  );
  const { sheet } = draft;
  /** La ficha que hay ahora, para saber después con cuál partió cada lectura. */
  const sheetNow = useRef(sheet);
  useEffect(() => {
    sheetNow.current = sheet;
  });
  useEffect(() => {
    let live = true;
    const before = sheetNow.current;
    void client.sheet(request.datasetId).then((result) => {
      if (!live) return;
      if (!result.ok) return setFailed(true);
      setFailed(false);
      setRead(true);
      // Si mientras tanto un guardado dejó su ficha, esa es más nueva que esta lectura, que pudo
      // salir del servidor antes de que el guardado entrara: no se pisa.
      onDraft((previous) =>
        previous.sheet === before ? { ...previous, sheet: result.value } : previous,
      );
    });
    return () => {
      live = false;
    };
  }, [client, request, onDraft]);

  return (
    <section className="flex max-w-3xl flex-col gap-4" aria-labelledby={titleId}>
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </div>
      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-body text-danger">
            {t("loadFailed")}
          </p>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setReload((n) => n + 1);
            }}
            className={`${buttonSecondary} h-8 px-3`}
          >
            {t("retry")}
          </button>
        </div>
      ) : !read || sheet === null ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("loading")}
        </p>
      ) : (
        <AccessForm
          slug={slug}
          client={client}
          datasetId={datasetId}
          sheet={sheet}
          draftColumns={draftColumns}
          added={draft.added}
          choices={draft.choices}
          saving={draft.saving}
          onDraft={onDraft}
          onReload={() => setReload((n) => n + 1)}
        />
      )}
    </section>
  );
}

/**
 * La ficha ya leída: la lista de columnas con su clase, lo que hay que saber antes de cambiarla y
 * el guardado. La ficha y lo elegido en pantalla son de quien muestra el panel: se conservan si la
 * ficha se vuelve a leer y si se sale de la pestaña.
 */
export function AccessForm({
  slug,
  client,
  datasetId,
  sheet,
  draftColumns,
  added,
  choices,
  saving,
  onDraft,
  onReload,
}: {
  slug: string;
  client: DataAccessClient;
  datasetId: string;
  sheet: DatasetAccessDto;
  draftColumns: readonly KnownColumn[];
  /** Los nombres agregados a mano y lo elegido por columna, todavía sin guardar. */
  added: AccessDraft["added"];
  choices: AccessDraft["choices"];
  /** Hay un guardado en camino. */
  saving: boolean;
  /** Cambia lo elegido, o deja la ficha como quedó después de guardar. */
  onDraft: (change: (draft: AccessDraft) => AccessDraft) => void;
  /** Pide leer la ficha otra vez: otra persona la cambió. */
  onReload: () => void;
}) {
  const t = useTranslations("datasets.access");
  const errors = useTranslations("datasets.errors");
  const tTypes = useTranslations("datasets.grid.types");
  const format = useAppFormat();
  const addId = useId();

  const [typed, setTyped] = useState("");
  const [addProblem, setAddProblem] = useState<"invalid" | "exists" | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [confirming, setConfirming] = useState(false);
  /** Las páginas de datasets sin política que se pidieron de más, y de qué ficha son. */
  const [more, setMore] = useState<{ of: DatasetAccessDto; page: OpenDatasetsDto } | null>(null);
  const [moreState, setMoreState] = useState<"idle" | "loading" | "failed">("idle");
  const cancelConfirm = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) cancelConfirm.current?.focus();
  }, [confirming]);

  // Lo pedido de más vale solo para la ficha con que se pidió: una ficha nueva parte de su
  // primera página.
  const connection = sheet.connection;
  const first = connection?.open ?? { total: 0, datasets: [], next: null };
  const open: OpenDatasetsDto =
    more !== null && more.of === sheet
      ? { ...more.page, datasets: [...first.datasets, ...more.page.datasets] }
      : first;

  const rows = accessRows({ sheet, draftColumns, added, choices });
  const changes = changedRows(rows);
  const toSave = classesToSave(rows);
  const broken = brokenColumns(sheet, rows);
  const ask = confirmationOf(sheet, rows);
  const fits = fitsClassLimit(rows);
  const names = (list: readonly string[]) => format.list(list);

  const touch = () => {
    setConfirming(false);
    if (status.kind === "saved" || status.kind === "invalid" || status.kind === "error") {
      setStatus({ kind: "idle" });
    }
  };

  const choose = (row: AccessRow, chosen: ColumnClass) => {
    touch();
    onDraft((previous) => {
      const next = new Map(previous.choices);
      if (chosen === row.stored) next.delete(row.name);
      else next.set(row.name, chosen);
      return { ...previous, choices: next };
    });
  };

  /** Deja lo elegido como está guardado. */
  const discard = () => {
    touch();
    onDraft((previous) => ({ ...previous, added: [], choices: new Map() }));
  };

  const add = () => {
    // Mientras se guarda, la lista es la que se mandó: lo que se agregue ahora se perdería.
    if (saving) return;
    const result = addedName(rows, typed);
    if (!result.ok) {
      // Un campo vacío no es un error que decir: no hay nada que agregar.
      setAddProblem(result.problem === "empty" ? null : result.problem);
      return;
    }
    touch();
    onDraft((previous) => ({ ...previous, added: [...previous.added, result.name] }));
    setTyped("");
    setAddProblem(null);
  };

  const save = () => {
    setConfirming(false);
    onDraft((previous) => ({ ...previous, saving: true }));
    void client
      .setColumnClasses(datasetId, { expectedRevision: sheet.revision, columns: toSave })
      .then((result) => {
        // Lo que sigue vale también si quien guardó ya salió de la pestaña: el guardado es del
        // editor. Lo que dice esta pantalla (guardado, o por qué no) lo ve solo quien sigue en ella.
        if (!result.ok) {
          onDraft((previous) => ({ ...previous, saving: false }));
          if (result.reason === "stale_access") return setStatus({ kind: "stale" });
          if (result.reason === "invalid_access_policy") return setStatus({ kind: "invalid" });
          return setStatus({ kind: "error", key: errorKey(result) });
        }
        // Mientras se guarda no se puede elegir nada, así que lo elegido es justo lo que se guardó.
        onDraft(() => ({ sheet: result.value, added: [], choices: new Map(), saving: false }));
        setStatus({ kind: "saved" });
      });
  };

  const loadMoreOpen = (after: string) => {
    setMoreState("loading");
    void client.moreOpenDatasets(datasetId, after).then((result) => {
      if (!result.ok) return setMoreState("failed");
      setMore((previous) => ({
        of: sheet,
        page:
          previous !== null && previous.of === sheet
            ? { ...result.value, datasets: [...previous.page.datasets, ...result.value.datasets] }
            : result.value,
      }));
      setMoreState("idle");
    });
  };

  const openList = (
    <OpenDatasets
      slug={slug}
      open={open}
      loading={moreState === "loading"}
      failed={moreState === "failed"}
      onMore={loadMoreOpen}
    />
  );
  const confirmingNow = confirming && ask !== null;
  // Los datasets sin política importan cuando la conexión ya protege algo o está por hacerlo.
  // Un dataset que lee de otros no tiene conexión, y nada de esto le toca.
  const openMatters = connection !== null && (connection.governed || toSave.length > 0);

  return (
    <>
      <dl className="grid gap-x-4 gap-y-1 text-body sm:grid-cols-[max-content_1fr]">
        {COLUMN_CLASSES.map((kind) => (
          <div key={kind} className="contents">
            <dt className="font-emphasis">{t(`classes.${kind}`)}</dt>
            <dd className="text-muted-foreground">{t(`legend.${kind}`)}</dd>
          </div>
        ))}
      </dl>

      <p className="text-body text-muted-foreground">
        {sheet.published === null
          ? t("published.none")
          : sheet.published.columns === null
            ? t("published.unknown", { number: sheet.published.number })
            : t("published.known", { number: sheet.published.number })}
      </p>

      {broken.length > 0 ? (
        <p role="alert" className="rounded-theme border border-warning px-3 py-2 text-body">
          {t("broken", { count: broken.length, columns: names(broken) })}
        </p>
      ) : null}

      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (changes.length === 0 || !fits || saving) return;
          if (ask !== null && !confirming) return setConfirming(true);
          save();
        }}
      >
        {rows.length === 0 ? (
          <p className="text-body text-muted-foreground">{t("noColumns")}</p>
        ) : (
          <ul
            aria-label={t("columnsLabel")}
            className="flex flex-col rounded-theme border bg-surface text-surface-foreground"
          >
            {rows.map((row) => (
              <li
                key={row.name}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3 last:border-b-0"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="min-w-0 break-all font-mono text-body font-emphasis">
                      {row.name}
                    </span>
                    {row.label !== null ? <span className="text-body">{row.label}</span> : null}
                    {row.type !== null ? (
                      <span className="text-caption text-muted-foreground">{tTypes(row.type)}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5 empty:hidden">
                    {row.origin === "draft" ? (
                      <StatusChip tone="warning">{t("flags.draft")}</StatusChip>
                    ) : null}
                    {row.origin === "stored" ? (
                      <StatusChip tone="warning">{t("flags.absent")}</StatusChip>
                    ) : null}
                    {row.origin === "added" ? (
                      <StatusChip tone="neutral">{t("flags.added")}</StatusChip>
                    ) : null}
                    {row.adjusted ? (
                      <StatusChip tone="warning">{t("flags.adjusted")}</StatusChip>
                    ) : null}
                    {row.times > 1 ? (
                      <StatusChip tone="neutral">
                        {t("flags.repeated", { count: row.times })}
                      </StatusChip>
                    ) : null}
                    {row.chosen !== row.stored ? (
                      <StatusChip tone="neutral">{t("flags.unsaved")}</StatusChip>
                    ) : null}
                  </div>
                </div>
                <select
                  aria-label={t("classFor", { column: row.name })}
                  value={row.chosen}
                  disabled={saving}
                  onChange={(event) => {
                    const chosen = COLUMN_CLASSES.find((kind) => kind === event.target.value);
                    if (chosen !== undefined) choose(row, chosen);
                  }}
                  className={`${inputClass} w-40`}
                >
                  {COLUMN_CLASSES.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`classes.${kind}`)}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={addId} className="text-body font-emphasis">
            {t("add.label")}
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={addId}
              value={typed}
              maxLength={ACCESS_COLUMN_NAME_MAX_LENGTH}
              onChange={(event) => {
                setTyped(event.target.value);
                setAddProblem(null);
              }}
              onKeyDown={(event) => {
                // Intro agrega la columna: no manda el formulario de las clases.
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
              aria-describedby={`${addId}-hint`}
              className={`${inputClass} w-64 font-mono`}
            />
            <button type="button" disabled={saving} onClick={add} className={buttonSecondary}>
              {t("add.button")}
            </button>
          </div>
          <p id={`${addId}-hint`} className="text-caption text-muted-foreground">
            {t("add.hint")}
          </p>
          {addProblem !== null ? (
            <p role="alert" className="text-body text-danger">
              {t(`add.${addProblem}`)}
            </p>
          ) : null}
        </div>

        {sheet.rowPolicies > 0 ? (
          <p className="text-body text-muted-foreground">
            {t("rowPolicies", { count: sheet.rowPolicies })}
          </p>
        ) : null}

        {confirmingNow ? (
          <div
            role="alertdialog"
            aria-label={t("confirm.title")}
            className="flex flex-col gap-3 rounded-theme border border-warning px-3 py-3 text-body"
          >
            <p className="font-emphasis">{t("confirm.title")}</p>
            {ask.firstProtection && connection !== null ? (
              <>
                <p>{t("confirm.first", { connection: connection.name })}</p>
                <p>{sheet.viewer.seesSensitive ? t("confirm.youKeep") : t("confirm.youLose")}</p>
                {openList}
              </>
            ) : null}
            {ask.unconfirmed.length > 0 ? (
              <p>
                {t("confirm.unconfirmed", {
                  count: ask.unconfirmed.length,
                  columns: names(ask.unconfirmed),
                })}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={saving} className={`${buttonPrimary} h-8 px-3`}>
                {t("confirm.save")}
              </button>
              <button
                ref={cancelConfirm}
                type="button"
                onClick={() => setConfirming(false)}
                className={`${buttonSecondary} h-8 px-3`}
              >
                {t("confirm.cancel")}
              </button>
            </div>
          </div>
        ) : null}

        {status.kind === "stale" ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-theme border border-warning px-3 py-3 text-body"
          >
            <p>{t("stale")}</p>
            <div>
              <button
                type="button"
                onClick={() => {
                  setStatus({ kind: "idle" });
                  onReload();
                }}
                className={`${buttonSecondary} h-8 px-3`}
              >
                {t("reload")}
              </button>
            </div>
          </div>
        ) : null}

        {!fits ? (
          <p role="alert" className="text-body text-danger">
            {t("tooMany")}
          </p>
        ) : null}

        {confirmingNow ? null : (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={changes.length === 0 || !fits || saving || status.kind === "stale"}
              className={buttonPrimary}
            >
              {saving ? t("saving") : t("save")}
            </button>
            {changes.length > 0 || added.length > 0 ? (
              <button type="button" disabled={saving} onClick={discard} className={buttonSecondary}>
                {t("discard")}
              </button>
            ) : null}
            {changes.length > 0 ? (
              <span className="text-body text-muted-foreground">
                {t("changes", { count: changes.length })}
              </span>
            ) : null}
            {status.kind === "saved" ? (
              <span role="status" className="text-body text-muted-foreground">
                {t("saved")}
              </span>
            ) : null}
            {status.kind === "invalid" ? (
              <span role="alert" className="text-body text-danger">
                {t("invalid")}
              </span>
            ) : null}
            {status.kind === "error" ? (
              <span role="alert" className="text-body text-danger">
                {errors(status.key)}
              </span>
            ) : null}
          </div>
        )}
      </form>

      {connection?.governed ? (
        <p className="text-body text-muted-foreground">
          {t("governed", { connection: connection.name })}
        </p>
      ) : null}
      {openMatters && !(confirmingNow && ask.firstProtection) ? openList : null}
    </>
  );
}
