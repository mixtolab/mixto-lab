"use client";

/**
 * Over the rows, a calculated column while it is made or changed (ADR 0520), in three lines: what it is called and how
 * it is seen, the sentence it is made with, and what comes out of it.
 */
import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumn, isNumberFormat } from "@mixto/core";
import { Popover } from "@mixto/ui";
import { ChevronDown, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useRef } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { Segmented } from "@/components/workbench/segmented";
import { StripPart, stripChip } from "@/components/workbench/strip";
import { comingFrom, type Making } from "@/lib/calculated-column/making";
import { writeNumber } from "@/lib/calculated-column/numbers";
import { type Operand, proposedName } from "@/lib/calculated-column/recipe";
import { exampleOf } from "@/lib/dataset-table/write-value";
import type { EditorModel } from "@/lib/page-editor/model";
import { ColumnLook } from "../column-look";
import type { TableEnvironment } from "../results-grid";
import type { ColumnAccess } from "../table-strip";
import { MakingSays } from "./says";
import { MakingSentence } from "./sentence";
import type { MakingDesk } from "./use-making";

/** What it is called: what was typed or, until then, what its sentence says. */
export function useMakingName() {
  const t = useTranslations("datasets.calculated");
  return (
    { of, recipe, label }: Making,
    columns: readonly DatasetColumn[],
    locale: string,
  ): { readonly name: string; readonly proposed: string | null } => {
    // One that is already there has its own name, whatever it is made with.
    if (of !== null) return { name: label.trim() === "" ? of : label, proposed: of };
    const proposal = proposedName(recipe);
    const said = (what: Operand) =>
      what.kind === "number"
        ? writeNumber(what.value, locale)
        : (columns.find((one) => one.name === what.name)?.label ?? what.name);
    const proposed =
      proposal === null
        ? null
        : proposal.is === "date"
          ? t(`parts.${proposal.part}`)
          : "b" in proposal
            ? t(`names.${proposal.is}`, { a: said(proposal.a), b: said(proposal.b) })
            : t(`names.${proposal.is}`, { a: said(proposal.a) });
    const cut = proposed?.slice(0, DATASET_COLUMN_LABEL_MAX_LENGTH) ?? null;
    return { name: label.trim() === "" ? (cut ?? t("new")) : label, proposed: cut };
  };
}

export function MakingStrip({
  desk,
  environment,
  name,
  proposed,
  slug,
  datasetId,
  model,
  access,
  onAccess,
  onAdd,
  onRemove,
}: {
  desk: MakingDesk;
  environment: TableEnvironment;
  name: string;
  proposed: string | null;
  slug: string;
  datasetId: string;
  model: EditorModel | null;
  /** Who sees it; `null` if whoever looks does not administer that, or it is not known yet. */
  access: ColumnAccess | null;
  onAccess: () => void;
  onAdd: () => void;
  /** Takes it out, with those that come out of it. */
  onRemove: (names: readonly string[]) => void;
}) {
  const t = useTranslations("datasets.calculated");
  const table = useTranslations("datasets.table");
  const formats = useTranslations("datasets.columns.formats");
  const saidIn = useId();
  const strip = useRef<HTMLElement>(null);
  const { making, reading, table: rows, all, shown, seen } = desk;
  if (making === null) return null;
  const { column, of } = making;
  const own = of === null ? null : (shown.find((one) => one.name === of) ?? null);
  const example = column === null || seen === null ? null : exampleOf(rows, all, seen, environment);
  const look = column === null ? t("auto") : (example ?? formats(column.format ?? "auto"));
  const wrong = desk.problem !== null && !desk.isUnfinished;
  const ready = column !== null && reading?.formula != null;
  const change = (next: DatasetColumn) => desk.change({ ...making, column: next });
  const taken = of === null ? [] : comingFrom(of, shown);
  /** What it still needs or, with everything there, what adds it. */
  const onward = () =>
    strip.current?.querySelector<HTMLElement>("[data-missing]") ??
    strip.current?.querySelector<HTMLElement>("[data-adds]:enabled") ??
    null;
  /** Enter in any of its fields: it is added or, if something is missing, one gets to it. */
  const enter = (event: KeyboardEvent) => {
    const { target } = event;
    // What is in a box that opened from here is of that box.
    const isOwn = target instanceof HTMLInputElement && strip.current?.contains(target) === true;
    if (!isOwn || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (of !== null) return desk.close();
    if (ready) return onAdd();
    const missing = onward();
    if (missing === null) return desk.editor.current?.focus();
    missing.focus();
    if (missing instanceof HTMLButtonElement) missing.click();
  };
  const numeric = column !== null && column.format !== null && isNumberFormat(column.format);

  return (
    <section
      ref={strip}
      aria-label={of === null ? t("making") : table("aboutColumn", { name })}
      className="sticky top-(--mx-sticky-top) layer-sticky min-w-0 border-b bg-background text-body"
      onKeyDown={(event) => {
        if (event.key === "Enter") return enter(event);
        if (event.key !== "Escape" || event.defaultPrevented || of !== null) return;
        desk.close();
      }}
    >
      <div className="flex min-h-10 flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-1 max-md:px-3">
        <div className="flex min-w-0 items-center gap-2 max-md:flex-1">
          <DataGlyph type={column?.type ?? "text"} calculated className="size-4 text-primary" />
          <input
            aria-label={t("name")}
            // biome-ignore lint/a11y/noAutofocus: it is what starts when a column is added
            autoFocus={of === null}
            value={making.label}
            placeholder={proposed ?? t("name")}
            maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
            className="h-control w-50 min-w-0 rounded-theme border bg-surface px-2.5 text-support font-emphasis text-surface-foreground max-md:flex-1 md:h-8"
            onChange={({ target: { value } }) => {
              const label = value.trim() === "" ? null : value;
              desk.change({
                ...making,
                label: value,
                column: own === null || column === null ? column : { ...column, label },
              });
            }}
          />
        </div>
        <div
          className={`flex flex-wrap items-center gap-x-5 gap-y-1.5 max-lg:order-3 max-lg:basis-full ${column === null ? "max-md:hidden" : ""}`}
        >
          <StripPart name={table("isFor")}>
            <fieldset disabled={column === null} className="contents">
              <Segmented
                label={table("isFor")}
                options={(["measure", "dimension"] as const).map((role) => ({
                  value: role,
                  label: table(`roles.${role}`),
                }))}
                value={column?.role ?? ("" as "measure")}
                onChange={(role) => (column === null ? undefined : change({ ...column, role }))}
              />
            </fieldset>
          </StripPart>
          <StripPart name={table("looks")}>
            <Popover
              label={table("looks")}
              trigger={
                <button
                  type="button"
                  disabled={column === null}
                  aria-label={`${table("looks")} ${look}`}
                  className={`${stripChip} disabled:text-muted-foreground`}
                >
                  <span className="max-w-32 truncate">{look}</span>
                  {numeric && column !== null && column.decimals !== null ? (
                    <span className="text-caption text-muted-foreground">
                      {table("decimals", { count: column.decimals })}
                    </span>
                  ) : null}
                  <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                </button>
              }
            >
              {column === null ? null : (
                <ColumnLook column={column} repeated={false} onChange={change} />
              )}
            </Popover>
          </StripPart>
          {access === null ? null : (
            <StripPart name={table("seenBy")}>
              {of === null ? (
                <span className="text-support">{table(`access.${access}`)}</span>
              ) : (
                <button
                  type="button"
                  aria-label={`${table("seenBy")} ${table(`access.${access}`)}`}
                  className={stripChip}
                  onClick={onAccess}
                >
                  {table(`access.${access}`)}
                  <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                </button>
              )}
            </StripPart>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {of === null ? (
            <>
              <button type="button" className={buttonSecondary} onClick={desk.close}>
                {t("cancel")}
              </button>
              <button
                type="button"
                data-adds
                disabled={!ready}
                className={buttonPrimary}
                onClick={onAdd}
              >
                {t("add")}
              </button>
            </>
          ) : (
            <>
              {taken.length === 0 ? (
                <button type="button" className={buttonSecondary} onClick={() => onRemove([of])}>
                  <Trash2 aria-hidden className="size-3.5" />
                  {t("remove")}
                </button>
              ) : (
                <Popover
                  label={t("remove")}
                  align="end"
                  trigger={
                    <button type="button" className={buttonSecondary}>
                      <Trash2 aria-hidden className="size-3.5" />
                      {t("remove")}
                    </button>
                  }
                >
                  <div className="flex w-64 flex-col gap-3 text-support">
                    <p>
                      {t("removeWith", {
                        count: taken.length,
                        names: taken.map((one) => one.label ?? one.name).join(", "),
                      })}
                    </p>
                    <button
                      type="button"
                      className={buttonSecondary}
                      onClick={() => onRemove([of, ...taken.map((one) => one.name)])}
                    >
                      {t("removeAll", { count: taken.length + 1 })}
                    </button>
                  </div>
                </Popover>
              )}
              {wrong && own !== null ? (
                <button type="button" className={buttonSecondary} onClick={() => desk.openOn(own)}>
                  {t("discard")}
                </button>
              ) : null}
              <button type="button" className={buttonSecondary} onClick={desk.close}>
                {table("done")}
              </button>
            </>
          )}
        </div>
      </div>
      <MakingSentence
        desk={desk}
        name={name}
        environment={environment}
        saidIn={saidIn}
        onward={onward}
      />
      <MakingSays
        id={saidIn}
        desk={desk}
        name={name}
        slug={slug}
        datasetId={datasetId}
        model={model}
        truncated={rows?.truncated === true}
      />
    </section>
  );
}
