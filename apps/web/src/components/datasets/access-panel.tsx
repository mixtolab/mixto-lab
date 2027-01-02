"use client";

import { ACCESS_COLUMN_NAME_MAX_LENGTH, COLUMN_CLASSES, type ColumnClass } from "@mixto/core";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { DataGlyph } from "@/components/workbench/data-glyph";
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
  columnsToConfirm,
  confirmationOf,
  fitsClassLimit,
  inheritedClass,
  isMoreClosed,
  type KnownColumn,
} from "@/lib/data-access-form";
import { datasetPageHref, type ErrorKey, errorKey } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";

type Status =
  | { kind: "idle" }
  | { kind: "saved" }
  /** It was confirmed that the columns known by their place are still the same (ADR 0349). */
  | { kind: "confirmed" }
  /** Another person changed the policy while looking: nothing was saved. */
  | { kind: "stale" }
  | { kind: "invalid" }
  | { kind: "error"; key: ErrorKey };

/**
 * The other published datasets of the connection that have no policy: they keep delivering
 * everything (ADR 0032). The list can be read whole, one page at a time.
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
 * The class of each column of a dataset: normal, sensitive or hidden (ADR 0273). Whoever
 * administers data access sees it. What is marked holds for all versions of the dataset and the
 * engine applies it to whoever reads. It talks to `/api/w/[slug]/datasets/[id]/access`.
 */
export function AccessPanel({
  slug,
  client,
  datasetId,
  publishedId,
  draftColumns,
  draft,
  onDraft,
  chosen = null,
}: {
  slug: string;
  client: DataAccessClient;
  datasetId: string;
  /** The published version the editor knows: if it changes, the sheet is requested again. */
  publishedId: string | null;
  /** The draft columns of whoever looks, which may not be published yet. */
  draftColumns: readonly KnownColumn[];
  /**
   * What was chosen without saving and the last sheet read. Whoever shows the panel carries it,
   * which lives longer than this tab: that way leaving it does not lose what was chosen.
   */
  draft: AccessDraft;
  /** Changes the above, starting from however it is at that moment. */
  onDraft: (change: (draft: AccessDraft) => AccessDraft) => void;
  /** The column that is chosen in the table: it is marked in the list. */
  chosen?: string | null;
}) {
  const t = useTranslations("datasets.access");
  const titleId = useId();
  /** The sheet was already read in this visit to the tab: what is shown is current. */
  const [read, setRead] = useState(false);
  const [failed, setFailed] = useState(false);
  /** It goes up to request the sheet again without losing what was chosen on screen. */
  const [reload, setReload] = useState(0);

  // Which sheet is requested. It is another when the editor publishes a new version and when
  // whoever looks asks to load what is saved, even if the dataset is the same: that is why the
  // request carries all three things.
  const request = useMemo(
    () => ({ datasetId, publishedId, reload }),
    [datasetId, publishedId, reload],
  );
  const { sheet } = draft;
  /** The sheet there is now, to know afterwards which one each read started with. */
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
      // If meanwhile a save left its sheet, that one is newer than this read, which may have left
      // the server before the save got in: it is not overwritten.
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
      <h3 id={titleId} className="sr-only">
        {t("title")}
      </h3>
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
          chosen={chosen}
        />
      )}
    </section>
  );
}

/**
 * The already read sheet: the list of columns with their class, what has to be known before
 * changing it and the save. The sheet and what was chosen on screen belong to whoever shows the
 * panel: they are kept if the sheet is read again and if one leaves the tab.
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
  chosen = null,
}: {
  slug: string;
  client: DataAccessClient;
  datasetId: string;
  sheet: DatasetAccessDto;
  draftColumns: readonly KnownColumn[];
  /** The names added by hand and what was chosen per column, not yet saved. */
  added: AccessDraft["added"];
  choices: AccessDraft["choices"];
  /** There is a save on its way. */
  saving: boolean;
  /** Changes what was chosen, or leaves the sheet as it was after saving. */
  onDraft: (change: (draft: AccessDraft) => AccessDraft) => void;
  /** Asks to read the sheet again: another person changed it. */
  onReload: () => void;
  chosen?: string | null;
}) {
  const t = useTranslations("datasets.access");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const addId = useId();

  const [typed, setTyped] = useState("");
  const [addProblem, setAddProblem] = useState<"invalid" | "exists" | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [confirming, setConfirming] = useState(false);
  /**
   * The pages of datasets without a policy that were asked for additionally, and of which sheet
   * they are.
   */
  const [more, setMore] = useState<{ of: DatasetAccessDto; page: OpenDatasetsDto } | null>(null);
  const [moreState, setMoreState] = useState<"idle" | "loading" | "failed">("idle");
  const cancelConfirm = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) cancelConfirm.current?.focus();
  }, [confirming]);

  // What was asked for additionally holds only for the sheet it was asked with: a new sheet starts
  // from its first page.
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
  const toConfirm = columnsToConfirm(sheet, rows);
  const ask = confirmationOf(sheet, rows);
  const fits = fitsClassLimit(rows);
  const names = (list: readonly string[]) => format.list(list);
  const chosenOf = new Map(rows.map((row) => [row.name, row.chosen]));
  const labels = new Map(rows.map((row) => [row.name, row.label ?? row.name]));
  const labelOf = (name: string) => labels.get(name) ?? name;
  const formulaOf = (name: string) => draftColumns.find((one) => one.name === name)?.formula;
  const list = rows.map((row) => ({
    row,
    inherited: inheritedClass(row.name, draftColumns, (name) => chosenOf.get(name) ?? "normal"),
  }));

  const touch = () => {
    setConfirming(false);
    if (status.kind !== "stale") setStatus({ kind: "idle" });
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

  /** Leaves what was chosen as it is saved. */
  const discard = () => {
    touch();
    onDraft((previous) => ({ ...previous, added: [], choices: new Map() }));
  };

  const add = () => {
    // While saving, the list is the one that was sent: what is added now would be lost.
    if (saving) return;
    const result = addedName(rows, typed);
    if (!result.ok) {
      // An empty field is not an error to tell: there is nothing to add.
      setAddProblem(result.problem === "empty" ? null : result.problem);
      return;
    }
    touch();
    onDraft((previous) => ({ ...previous, added: [...previous.added, result.name] }));
    setTyped("");
    setAddProblem(null);
  };

  /**
   * Saves what was chosen or, with `confirm`, only that those columns are still the ones that were
   * protected: what is chosen and not saved stays on screen.
   */
  const save = (confirm?: readonly string[]) => {
    setConfirming(false);
    onDraft((previous) => ({ ...previous, saving: true }));
    void client
      .setColumnClasses(datasetId, {
        expectedRevision: sheet.revision,
        columns: confirm === undefined ? toSave : sheet.columns,
        ...(confirm === undefined ? {} : { confirm: [...confirm] }),
        // What is confirmed is what is on screen, even if someone has published another since.
        ...(sheet.published === null ? {} : { version: sheet.published.number }),
      })
      .then((result) => {
        // What follows holds also if whoever saved already left the tab: the save belongs to the
        // editor. What this screen says (saved, or why not) is seen only by whoever is still on it.
        if (!result.ok) {
          onDraft((previous) => ({ ...previous, saving: false }));
          if (result.reason === "stale_access") return setStatus({ kind: "stale" });
          if (result.reason === "invalid_access_policy") return setStatus({ kind: "invalid" });
          return setStatus({ kind: "error", key: errorKey(result) });
        }
        // While saving nothing can be chosen, so what was chosen is exactly what was saved.
        onDraft((previous) =>
          confirm === undefined
            ? { sheet: result.value, added: [], choices: new Map(), saving: false }
            : { ...previous, sheet: result.value, saving: false },
        );
        setStatus({ kind: confirm === undefined ? "saved" : "confirmed" });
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
  // The datasets without a policy matter when the connection already protects something or is about
  // to. A dataset that reads from others has no connection, and none of this concerns it.
  const openMatters = connection !== null && (connection.governed || toSave.length > 0);

  return (
    <>
      {sheet.published === null ? (
        <p className="text-body text-muted-foreground">{t("published.none")}</p>
      ) : sheet.published.columns === null ? (
        <p className="text-body text-muted-foreground">
          {t("published.unknown", { number: sheet.published.number })}
        </p>
      ) : null}

      {broken.length > 0 ? (
        <p role="alert" className="rounded-theme border border-warning px-3 py-2 text-body">
          {t("broken", { count: broken.length, columns: names(broken) })}
        </p>
      ) : null}

      {toConfirm.length > 0 ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-theme border border-warning px-3 py-3 text-body"
        >
          <p>{t("unconfirmed.body", { count: toConfirm.length, columns: names(toConfirm) })}</p>
          {sheet.published?.columns ? (
            <>
              <p>{t("unconfirmed.other")}</p>
              <div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => save(toConfirm)}
                  className={`${buttonSecondary} h-8 px-3`}
                >
                  {t("unconfirmed.confirm", { count: toConfirm.length })}
                </button>
              </div>
            </>
          ) : (
            <p>{t("unconfirmed.unknown")}</p>
          )}
        </div>
      ) : status.kind === "confirmed" ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("unconfirmed.confirmed")}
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
          <ul aria-label={t("columnsLabel")} className="-mx-2 flex flex-col">
            {list.map(({ row, inherited }) => (
              <li
                key={row.name}
                className={`flex items-center gap-3 rounded-theme px-2 py-1 ${row.name === chosen ? "bg-primary/10" : ""}`}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 items-center gap-2" title={row.name}>
                    {row.type === null ? null : (
                      <DataGlyph
                        type={row.type}
                        calculated={formulaOf(row.name) !== undefined}
                        className="text-muted-foreground"
                      />
                    )}
                    <span className="min-w-0 truncate">{row.label ?? row.name}</span>
                  </span>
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
                    {row.byPosition ? (
                      <StatusChip tone="warning">{t("flags.byPosition")}</StatusChip>
                    ) : null}
                    {row.times > 1 ? (
                      <StatusChip tone="neutral">
                        {t("flags.repeated", { count: row.times })}
                      </StatusChip>
                    ) : null}
                    {inherited.from.length === 0 ? null : (
                      <StatusChip tone="neutral">
                        {t("flags.inherited", {
                          count: inherited.from.length,
                          columns: names(inherited.from.map(labelOf)),
                        })}
                      </StatusChip>
                    )}
                    {row.chosen !== row.stored ? (
                      <StatusChip tone="neutral">{t("flags.unsaved")}</StatusChip>
                    ) : null}
                  </div>
                </div>
                <div className="w-44 shrink-0">
                  <select
                    aria-label={t("classFor", { column: row.name })}
                    value={isMoreClosed(inherited.class, row.chosen) ? inherited.class : row.chosen}
                    disabled={saving}
                    onChange={(event) => {
                      const chosen = COLUMN_CLASSES.find((kind) => kind === event.target.value);
                      if (chosen !== undefined) choose(row, chosen);
                    }}
                    className={inputClass}
                  >
                    {COLUMN_CLASSES.map((kind) => (
                      <option
                        key={kind}
                        value={kind}
                        disabled={isMoreClosed(inherited.class, kind)}
                      >
                        {t(`classes.${kind}`)}
                      </option>
                    ))}
                  </select>
                </div>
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
                // Enter adds the column: it does not submit the form of the classes.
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
