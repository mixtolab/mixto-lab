"use client";

/** The sentence a calculated column is made with: its shape, its places and what it says as a formula. */
import { iconButtonClass, Popover } from "@mixto/ui";
import { Pencil, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { FormulaEditor } from "@/components/formula-editor/formula-editor";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { StripMenu } from "@/components/workbench/strip-menu";
import {
  exampleColumns,
  makingCheck,
  OTHER_FUNCTIONS,
  withKind,
  withOperand,
  withRecipe,
} from "@/lib/calculated-column/making";
import { writeNumber } from "@/lib/calculated-column/numbers";
import {
  anotherLimit,
  inSlot,
  MATH_OPERATORS,
  type Operand,
  partsOf,
  RECIPE_KINDS,
  type Recipe,
  type RecipeKind,
  type Slot,
  servesIn,
} from "@/lib/calculated-column/recipe";
import type { TableEnvironment } from "../results-grid";
import { fieldClass, NumberField, widthOf } from "./number-field";
import type { MakingDesk } from "./use-making";

const SIGNS = { subtract: "−", add: "+", multiply: "×", divide: "÷", share: "%" } as const;

const Joined = ({ children }: { children: ReactNode }) => (
  <span className="whitespace-nowrap text-muted-foreground">{children}</span>
);

export function MakingSentence({
  desk,
  name,
  environment,
  saidIn,
}: {
  desk: MakingDesk;
  /** What it is called now: by hand, its formula does not say it any more. */
  name: string;
  environment: TableEnvironment;
  /** Where what is wrong is said. */
  saidIn: string;
}) {
  const t = useTranslations("datasets.calculated");
  const { making, in: place, words, usable, reading } = desk;
  const { locale } = environment;
  if (making === null) return null;
  const { recipe } = making;
  const line =
    "flex min-h-10 flex-wrap items-center gap-2 px-4 pt-0.5 pb-1.5 text-support max-md:px-3";
  if (recipe === null) {
    return (
      <div className={line}>
        <span className="mr-1 text-muted-foreground max-sm:basis-full">{t("with")}</span>
        {RECIPE_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className="h-control whitespace-nowrap rounded-theme bg-muted px-3 font-emphasis motion-colors hover:bg-primary/10 hover:text-primary md:h-8"
            onClick={() => desk.change(withKind(making, kind, place))}
          >
            {t(`kinds.${kind}`)}
          </button>
        ))}
      </div>
    );
  }
  const change = (next: Recipe) => desk.change(withRecipe(making, next, place));
  const slot = (name: Slot) => <Place desk={desk} slot={name} recipe={recipe} locale={locale} />;
  const start = (next: RecipeKind) => {
    const isNamed = making.of !== null || making.label.trim() !== "";
    const kept = next === "formula" && reading?.formula != null && !isNamed;
    desk.change(withKind(kept ? { ...making, label: name } : making, next, place));
  };
  const kind = (
    <StripMenu
      label={t("how")}
      value={recipe.kind}
      options={RECIPE_KINDS.map((one) => ({ value: one, label: t(`kinds.${one}`) }))}
      onChange={start}
    />
  );
  const formula = reading?.formula ?? null;
  const written = formula === null ? null : words.write(formula);
  const byHand =
    written === null ? null : (
      <>
        {recipe.kind === "bands" ? null : (
          <code
            title={written}
            className="min-w-0 flex-initial truncate font-mono text-caption text-muted-foreground max-md:hidden"
          >
            = {written}
          </code>
        )}
        <button
          type="button"
          aria-label={t("byHand")}
          title={t("byHand")}
          className={iconButtonClass("ghost", "small")}
          onClick={() => start("formula")}
        >
          <Pencil aria-hidden className="size-3.5" />
        </button>
      </>
    );

  switch (recipe.kind) {
    case "math":
      return (
        <div className={line}>
          {kind}
          {slot("left")}
          <StripMenu
            label={t("operation")}
            value={recipe.op}
            options={MATH_OPERATORS.map((op) => ({
              value: op,
              label: t(`operators.${op}`),
              sign: SIGNS[op],
            }))}
            onChange={(op) => change({ ...recipe, op })}
          />
          {slot("right")}
          {byHand}
        </div>
      );
    case "texts":
      return (
        <div className={line}>
          {kind}
          {slot("first")}
          <Joined>{t("and")}</Joined>
          <input
            aria-label={t("between")}
            className={fieldClass}
            style={widthOf(recipe.between, 3)}
            value={recipe.between}
            onChange={({ target }) => change({ ...recipe, between: target.value })}
          />
          {slot("second")}
          {byHand}
        </div>
      );
    case "date": {
      const type = place.columns.find((one) => one.name === recipe.of)?.type ?? null;
      const timed = usable.some((one) => one.type === "datetime");
      const parts = partsOf(type ?? (timed ? "datetime" : null));
      return (
        <div className={line}>
          {kind}
          <StripMenu
            label={t("part")}
            value={recipe.part}
            options={parts.map((part) => ({ value: part, label: t(`parts.${part}`) }))}
            onChange={(part) => change({ ...recipe, part })}
          />
          <Joined>{t("of")}</Joined>
          {slot("of")}
          {byHand}
        </div>
      );
    }
    case "fill": {
      const type = place.columns.find((one) => one.name === recipe.of)?.type ?? null;
      return (
        <div className={line}>
          {kind}
          {slot("of")}
          {type === null ? null : (
            <>
              <Joined>{t("ifEmpty")}</Joined>
              {type === "date" ? (
                <input
                  type="date"
                  aria-label={t("filling")}
                  className={fieldClass}
                  value={recipe.with}
                  onChange={({ target }) => change({ ...recipe, with: target.value })}
                />
              ) : type === "text" ? (
                <input
                  aria-label={t("filling")}
                  className={fieldClass}
                  style={widthOf(recipe.with, 10)}
                  value={recipe.with}
                  onChange={({ target }) => change({ ...recipe, with: target.value })}
                />
              ) : (
                <NumberField
                  locale={locale}
                  label={t("filling")}
                  value={recipe.with === "" ? null : recipe.with}
                  onChange={(value) => change({ ...recipe, with: value ?? "" })}
                />
              )}
            </>
          )}
          {byHand}
        </div>
      );
    }
    case "bands": {
      const { limits } = recipe;
      const at = (index: number, next: Partial<(typeof limits)[number]>) =>
        change({
          ...recipe,
          limits: limits.map((one, other) => (other === index ? { ...one, ...next } : one)),
        });
      return (
        <div className={line}>
          {kind}
          {slot("of")}
          {recipe.of === null ? null : (
            <>
              {limits.map(({ under, name }, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: each band is its place
                  key={index}
                  className="group/band relative inline-flex items-center gap-1.5 md:ml-2"
                >
                  <Joined>{t("under")}</Joined>
                  <NumberField
                    locale={locale}
                    label={t("limit", { at: index + 1 })}
                    value={under}
                    onChange={(value) => at(index, { under: value })}
                  />
                  <Joined>→</Joined>
                  <input
                    aria-label={t("bandName", { at: index + 1 })}
                    className={fieldClass}
                    style={widthOf(name, 8)}
                    value={name}
                    onChange={({ target }) => at(index, { name: target.value })}
                  />
                  {limits.length < 2 ? null : (
                    <button
                      type="button"
                      aria-label={t("removeBand", { name })}
                      title={t("removeBand", { name })}
                      className={`${iconButtonClass("ghost", "small")} absolute inset-y-0 right-0.5 my-auto md:opacity-0 md:focus-visible:opacity-100 md:group-focus-within/band:opacity-100 md:group-hover/band:opacity-100`}
                      onClick={() =>
                        change({ ...recipe, limits: limits.filter((_, other) => other !== index) })
                      }
                    >
                      <X aria-hidden className="size-3.5" />
                    </button>
                  )}
                </span>
              ))}
              <span className="inline-flex items-center gap-1.5 md:ml-2">
                <Joined>{t("rest")}</Joined>
                <input
                  aria-label={t("restName")}
                  className={fieldClass}
                  style={widthOf(recipe.rest, 6)}
                  value={recipe.rest}
                  onChange={({ target }) => change({ ...recipe, rest: target.value })}
                />
              </span>
              <button
                type="button"
                aria-label={t("addBand")}
                title={t("addBand")}
                className={iconButtonClass("ghost", "small")}
                onClick={() =>
                  change({
                    ...recipe,
                    limits: [
                      ...limits,
                      { under: anotherLimit(limits), name: t("band", { at: limits.length + 1 }) },
                    ],
                  })
                }
              >
                <Plus aria-hidden className="size-3.5" />
              </button>
            </>
          )}
          {byHand}
        </div>
      );
    }
    case "formula":
      return (
        <div className={`${line} items-start`} onFocusCapture={desk.onWriting}>
          {kind}
          <FormulaEditor
            // Each column has its own, with what can be undone in it.
            key={making.of ?? ""}
            label={t("formula")}
            value={recipe.text}
            onChange={(text) => change({ kind: "formula", text })}
            names={words.names}
            naming={words.read}
            check={makingCheck(making, place)}
            problemText={() => ""}
            hiddenFunctions={OTHER_FUNCTIONS}
            placeholder={t("placeholder", {
              example: exampleColumns(usable)
                .flatMap(({ name }) => words.column(name)?.insert ?? [])
                .join(" / "),
            })}
            saidIn={saidIn}
            onSuggesting={desk.onSuggesting}
            handle={desk.editor}
          />
        </div>
      );
  }
}

/** A place of the sentence: it is filled by touching the table, or from its own list. */
function Place({
  desk,
  slot,
  recipe,
  locale,
}: {
  desk: MakingDesk;
  slot: Slot;
  recipe: Recipe;
  locale: string;
}) {
  const t = useTranslations("datasets.calculated");
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState<string | null>(null);
  const { making, in: place, usable } = desk;
  if (making === null) return null;
  const what = inSlot(recipe, slot);
  const waits = making.slot === slot;
  const nameOf = (name: string) => {
    const column = place.columns.find((one) => one.name === name);
    return column?.label ?? name;
  };
  const text =
    what === null
      ? t("touch")
      : what.kind === "column"
        ? nameOf(what.name)
        : writeNumber(what.value, locale);
  const put = (next: Operand) => {
    setOpen(false);
    desk.change(withOperand({ ...making, slot }, next, place));
  };
  const fits = usable.filter((column) => servesIn(recipe, column));
  const look = waits
    ? "border-primary text-primary ring-3 ring-primary/30"
    : what === null
      ? "border-dashed border-input-border text-muted-foreground"
      : "border-transparent bg-primary/10 text-primary";
  return (
    <Popover
      label={t(`slots.${slot}`)}
      open={open}
      menu
      onOpenChange={(next) => {
        setOpen(next);
        setNumber(what?.kind === "number" ? what.value : null);
        if (next) desk.change({ ...making, slot });
      }}
      trigger={
        <button
          type="button"
          aria-label={`${t(`slots.${slot}`)}: ${text}`}
          className={`inline-flex h-control min-w-23 max-w-60 items-center rounded-theme border px-2.5 text-left motion-colors md:h-8 ${what === null ? "" : "font-emphasis"} ${look}`}
        >
          <span className="truncate">{text}</span>
        </button>
      }
    >
      <ul className="max-h-72 w-60 overflow-y-auto text-support">
        {fits.length === 0 ? (
          <li className="px-2 py-1.5 text-muted-foreground">{t("noneFits")}</li>
        ) : null}
        {fits.map((column) => (
          <li key={column.name}>
            <button
              type="button"
              aria-pressed={what?.kind === "column" && what.name === column.name}
              className="flex min-h-control w-full items-center gap-2 rounded-theme px-2 text-left hover:bg-accent hover:text-accent-foreground aria-pressed:bg-accent"
              onClick={() => put({ kind: "column", name: column.name })}
            >
              <DataGlyph
                type={column.type}
                calculated={column.formula !== undefined}
                className="text-muted-foreground"
              />
              <span className="min-w-0 truncate">{column.label ?? column.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {recipe.kind === "math" ? (
        <form
          className="mt-1 flex items-center gap-2 border-t px-2 pt-2 pb-1 text-support"
          onSubmit={(event) => {
            event.preventDefault();
            if (number !== null) put({ kind: "number", value: number });
          }}
        >
          <span className="text-muted-foreground">{t("orNumber")}</span>
          <NumberField locale={locale} label={t("number")} value={number} onChange={setNumber} />
          <button
            type="submit"
            disabled={number === null}
            className="ml-auto h-control rounded-theme px-2 font-emphasis text-primary hover:bg-primary/10 disabled:opacity-50 md:h-8"
          >
            {t("putNumber")}
          </button>
        </form>
      ) : null}
    </Popover>
  );
}
