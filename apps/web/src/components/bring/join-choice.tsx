"use client";

/**
 * With which table it joins (ADR 0391): the one that was worked out, the others that could be, and
 * two columns chosen by hand. Of each one, how many rows are found in the other.
 */
import { Popover, Select } from "@mixto/ui";
import { Check, Link2, Link2Off } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { stripChip } from "@/components/workbench/strip";
import type { Joinable, JoinProposal, JoinProposals } from "@/lib/bring/api";
import { useAppFormat } from "@/lib/use-format";
import { useAnswer } from "./use-answer";
import type { Bring } from "./use-bring";

export const sameJoin = (a: JoinProposal | null, b: JoinProposal | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.datasetId === b.datasetId &&
    a.own.name === b.own.name &&
    a.other.name === b.other.name);

const called = ({ name, label }: { name: string; label: string | null }): string => label ?? name;

/** How many rows are found, in a few words. */
export function useFound() {
  const t = useTranslations("bring");
  const format = useAppFormat();
  return ({ matched, reviewed }: JoinProposal): string =>
    t("found", { matched: format.number(matched), reviewed: format.number(reviewed) });
}

export function JoinChoice({ bring, modelId }: { bring: Bring; modelId: string | null }) {
  const t = useTranslations("bring");
  const found = useFound();
  const format = useAppFormat();
  const [open, setOpen] = useState(false);
  const [byHand, setByHand] = useState(false);
  const { joins, join, joined } = bring;
  const all = joins.value;
  if (all === null) {
    return (
      <span role="status" className="text-support text-muted-foreground">
        {joins.failure === null ? t("counting") : t("countFailed")}
      </span>
    );
  }
  // One chosen by hand is one more of the list while it is the one that stays.
  const listed = all.proposals.some((one) => sameJoin(one, join)) || join === null;
  const proposals = listed ? all.proposals : [join, ...all.proposals];
  const together = format.list(joined.map((one) => one.name));
  const Icon = join === null ? Link2Off : Link2;
  const free = all.others.filter((one) => !one.joined);
  const close = (next: boolean) => {
    setOpen(next);
    if (!next) setByHand(false);
  };
  const choose = (next: JoinProposal | null) => {
    bring.chooseJoin(next);
    close(false);
  };
  return (
    <>
      {joined.length === 0 ? null : (
        // A model can have many: they are one text that is cut, and the whole of it is in the list.
        <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-support">
          <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span title={together} className="max-w-48 truncate max-md:max-w-36">
            {together}
          </span>
          <span className="text-muted-foreground">{t("alreadyJoined")}</span>
        </span>
      )}
      {free.length === 0 ? null : (
        <Popover
          label={t("joins")}
          open={open}
          onOpenChange={close}
          menu={!byHand}
          trigger={
            <button type="button" className={stripChip}>
              <Icon aria-hidden className="size-4 text-muted-foreground" />
              <span title={join?.name} className="max-w-40 truncate">
                {join !== null
                  ? join.name
                  : proposals.length > 0 || all.costs || all.large
                    ? t("chooseJoin")
                    : t("noJoin")}
              </span>
              <span className="numeric text-muted-foreground">
                {join !== null
                  ? found(join)
                  : proposals.length > 0
                    ? t("possible", { count: proposals.length })
                    : null}
              </span>
            </button>
          }
        >
          {byHand ? (
            <ByHand
              bring={bring}
              all={all}
              modelId={modelId}
              onUse={choose}
              onBack={() => setByHand(false)}
            />
          ) : (
            <div className="flex w-104 max-w-[calc(100vw-3rem)] flex-col">
              {all.costs || all.large ? (
                <div className="flex flex-col items-start gap-2 px-2 py-2">
                  <p className="text-support text-muted-foreground">
                    {t(all.costs ? "countCosts" : "countLarge")}
                  </p>
                  <button type="button" className={buttonSecondary} onClick={bring.count}>
                    {t("count")}
                  </button>
                </div>
              ) : null}
              {joined.length < 2 ? null : (
                <p className="max-h-24 overflow-y-auto border-b px-2 pt-1 pb-2 text-caption text-muted-foreground">
                  {t("joinedAre", { names: together })}
                </p>
              )}
              <ul className="flex flex-col">
                {proposals.map((one) => (
                  <Option
                    key={`${one.datasetId} ${one.own.name} ${one.other.name}`}
                    pressed={sameJoin(one, join)}
                    about={t("pair", { own: called(one.own), other: called(one.other) })}
                    end={found(one)}
                    onChoose={() => choose(one)}
                  >
                    {one.name}
                  </Option>
                ))}
                <Option pressed={join === null} onChoose={() => choose(null)}>
                  {t("dontJoin")}
                </Option>
              </ul>
              <button
                type="button"
                className="mt-1 flex h-touch items-center border-t px-2 pt-1 text-left text-support hover:text-primary md:h-9"
                onClick={() => setByHand(true)}
              >
                {t("byHand")}
              </button>
            </div>
          )}
        </Popover>
      )}
    </>
  );
}

function Option({
  pressed,
  about = null,
  end = null,
  onChoose,
  children,
}: {
  pressed: boolean;
  about?: string | null;
  end?: string | null;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={pressed}
        className="flex h-touch w-full min-w-0 items-center gap-2 rounded-theme px-2 text-left text-support hover:bg-accent hover:text-accent-foreground md:h-8"
        onClick={onChoose}
      >
        <span className="flex size-4 shrink-0 items-center">
          {pressed ? <Check aria-hidden className="size-4 text-primary" /> : null}
        </span>
        <span className="max-w-2/5 shrink-0 truncate">{children}</span>
        <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">{about}</span>
        <span className="numeric shrink-0 text-caption text-muted-foreground">{end}</span>
      </button>
    </li>
  );
}

/** What can be equal: dates go by the calendar, and a figure is not what tells two rows apart. */
const KEYS: ReadonlySet<string> = new Set(["text", "integer"]);

/** Two columns chosen one by one: they are counted before they are joined. */
function ByHand({
  bring,
  all,
  modelId,
  onUse,
  onBack,
}: {
  bring: Bring;
  all: JoinProposals;
  modelId: string | null;
  onUse: (proposal: JoinProposal) => void;
  onBack: () => void;
}) {
  const t = useTranslations("bring");
  const found = useFound();
  const others = all.others.filter((one) => !one.joined);
  const [other, setOther] = useState(others[0]?.datasetId ?? "");
  const [mine, setMine] = useState("");
  const [theirs, setTheirs] = useState("");
  const their = others.find((one) => one.datasetId === other);
  const own = all.columns.filter((one) => KEYS.has(one.type));
  const type = own.find((one) => one.name === mine)?.type;
  const fitting = (their?.columns ?? []).filter((one) =>
    type === undefined ? KEYS.has(one.type) : one.type === type,
  );
  const by = fitting.some((one) => one.name === theirs) ? theirs : "";
  const table: Joinable | null = bring.here === null ? bring.table : { datasetId: bring.here };
  const ready = mine !== "" && by !== "" && table !== null;
  const tried = useAnswer(ready ? `${bring.key} ${other} ${mine} ${by}` : null, (signal) =>
    bring.client.joins(
      {
        table: table ?? { datasetId: other },
        modelId,
        only: { datasetId: other, columns: { own: mine, other: by } },
        // Whoever chooses two columns asks for them to be counted.
        asked: true,
      },
      signal,
    ),
  );
  const [proposal = null] = tried.value?.proposals ?? [];
  const columns = (
    label: string,
    value: string,
    from: JoinProposals["columns"],
    onChange: (name: string) => void,
  ) => (
    <Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t("chooseColumn")}</option>
      {from.map((one) => (
        <option key={one.name} value={one.name}>
          {called(one)}
        </option>
      ))}
    </Select>
  );
  return (
    <form
      className="flex w-80 max-w-[calc(100vw-3rem)] flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (proposal !== null && proposal.one !== null) onUse(proposal);
      }}
    >
      {columns(t("columnOf", { table: bring.name }), mine, own, setMine)}
      <Select
        label={t("withTable")}
        value={other}
        onChange={(event) => {
          setOther(event.target.value);
          setTheirs("");
        }}
      >
        {others.map((one) => (
          <option key={one.datasetId} value={one.datasetId}>
            {one.name}
          </option>
        ))}
      </Select>
      {columns(t("columnOf", { table: their?.name ?? "" }), by, fitting, setTheirs)}
      <p role="status" className="min-h-10 text-support text-muted-foreground">
        {!ready
          ? null
          : tried.waiting
            ? t("counting")
            : proposal === null
              ? t("countFailed")
              : proposal.one === null
                ? t("repeated")
                : found(proposal)}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={proposal === null || proposal.one === null}
          className={`flex-1 ${buttonPrimary}`}
        >
          {t("useJoin")}
        </button>
        <button type="button" className={buttonSecondary} onClick={onBack}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
