"use client";

/**
 * Bringing a table (ADR 0391): which one is being looked at, its rows, with which one it joins and
 * what leaving it here does. The list, the line over the rows and the rows are three views of this.
 */
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { useLooks } from "@/components/datasets/use-looks";
import {
  type Brought,
  type Joinable,
  type JoinInput,
  type JoinProposal,
  tableTitle,
} from "@/lib/bring/api";
import { type BringStart, createBringClient } from "@/lib/bring/client";
import { type ApiFailure, createDatasetClient } from "@/lib/dataset-client";
import type { TableRows } from "@/lib/dataset-table/table-rows";
import { useAnswer } from "./use-answer";

/** How long it waits for the rest of what is being written. */
const WRITING_MS = 200;

/** Something that holds while a table is being looked at, and not for the next one. */
type Of<T> = { readonly key: string; readonly is: T } | null;
const ofThis = <T>(said: Of<T>, key: string | null): T | undefined =>
  said !== null && said.key === key ? said.is : undefined;

/** What it is called at first: as its source calls it. */
const nameIn = (table: Joinable): string =>
  "path" in table ? tableTitle(table.path.at(-1) ?? "") : "";

export type Bring = ReturnType<typeof useBring>;
/** What is here now, and the table it was joined with. */
export type OnBrought = (brought: Brought, beside: string | null) => void;

export function useBring({
  slug,
  start,
  modelId,
  onBrought,
}: {
  slug: string;
  start: BringStart | null;
  /** The model that is being worked with. */
  modelId: string | null;
  onBrought: OnBrought;
}) {
  const t = useTranslations("bring");
  const client = useMemo(() => createBringClient(slug), [slug]);
  const datasets = useMemo(() => createDatasetClient(slug), [slug]);

  // ── What there is ────────────────────────────────────────────────────────────────────
  const [text, setText] = useState("");
  const [wanted, setWanted] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setWanted(text.trim()), WRITING_MS);
    return () => clearTimeout(timer);
  }, [text]);
  /** How many times what there is was asked again. */
  const [turn, setTurn] = useState(0);
  const again = () => setTurn((before) => before + 1);
  useEffect(() => {
    // Whoever went to connect something in another tab finds it on coming back.
    const back = () => {
      if (document.visibilityState === "visible") setTurn((before) => before + 1);
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  const list = useAnswer(`${turn} ${wanted}`, (signal) => client.sources(wanted, signal));
  const sources = list.last?.sources ?? null;

  // ── The one being looked at ──────────────────────────────────────────────────────────
  const [table, setTable] = useState<Joinable | null>(() =>
    start !== null && ("datasetId" in start || "path" in start) ? start : null,
  );
  const [openSource, setOpenSource] = useState(() =>
    start !== null && "connectionId" in start ? start.connectionId : null,
  );
  const listed = (one: Joinable): string | null =>
    "datasetId" in one
      ? one.datasetId
      : (sources
          ?.find(({ id }) => id === one.connectionId)
          ?.tables.find(({ path }) => JSON.stringify(path) === JSON.stringify(one.path))
          ?.datasetId ?? null);
  // What an address names is looked for in the list before asking for it.
  const known = table === null || (sources === null && !("datasetId" in table)) ? null : table;
  const listedId = known === null ? null : listed(known);
  const key = known === null ? null : JSON.stringify(known);
  /** How many times its rows were read again: its file was read in another way. */
  const [reading, setReading] = useState(0);
  const [asked, setAsked] =
    useState<Of<{ readonly confirmRead?: { readonly bytesRead: number | null } }>>(null);
  const asking = ofThis(asked, key);
  const seen = useAnswer(
    key === null ? null : `${key} ${reading} ${JSON.stringify(asking ?? null)}`,
    (signal) =>
      client.see(
        {
          table: known ?? { datasetId: "" },
          asked: asking !== undefined,
          ...(asking?.confirmRead === undefined ? {} : { confirmRead: asking.confirmRead }),
        },
        signal,
      ),
  );
  const read = useMemo<TableRows | null>(
    () =>
      seen.value?.rows == null
        ? null
        : { columns: seen.value.columns, rows: seen.value.rows, truncated: seen.value.more },
    [seen.value],
  );
  const looks = useLooks(
    read,
    seen.value?.findable !== true || known === null
      ? null
      : async (wanted, confirmRead, signal) => {
          const answer = await client.see(
            {
              table: known,
              asked: true,
              looks: [...wanted],
              ...(confirmRead === undefined ? {} : { confirmRead }),
            },
            signal,
          );
          if (!answer.ok) return answer;
          const { columns, rows, more, count: matching } = answer.value;
          return { ok: true, value: { columns, rows: rows ?? [], truncated: more, matching } };
        },
  );
  /** The table it already is here. */
  const here = listedId ?? seen.value?.datasetId ?? null;

  // ── With which one it joins ──────────────────────────────────────────────────────────
  const [counting, setCounting] = useState<Of<true>>(null);
  const own: Joinable | null = here === null ? known : { datasetId: here };
  const counted = ofThis(counting, key) === true;
  // Its rows go first: with what the source answered, counting does not ask it twice.
  const joins = useAnswer(
    key === null || seen.value === null
      ? null
      : `${key} ${here ?? ""} ${modelId ?? ""} ${reading} ${counted}`,
    (signal) => client.joins({ table: own ?? { datasetId: "" }, modelId, asked: counted }, signal),
  );
  const [chosen, setChosen] = useState<Of<JoinProposal | null>>(null);
  const best = joins.value?.best ?? null;
  const said = ofThis(chosen, key);
  /** The one it is left with: what the person said or, without saying anything, the best. */
  const join =
    said !== undefined ? said : best === null ? null : (joins.value?.proposals[best] ?? null);
  /** The ones it is already joined with. */
  const joined = joins.value?.others.filter((one) => one.joined) ?? [];

  // ── What it is called ────────────────────────────────────────────────────────────────
  const [named, setNamed] = useState<Of<string>>(null);
  const [modelNamed, setModelNamed] = useState<Of<string>>(null);
  const offered = seen.value?.name ?? (known === null ? "" : nameIn(known));
  const name = ofThis(named, key) ?? offered;
  const bothNames = (one: JoinProposal): string => {
    const [many, looked] = one.one === "own" ? [one.name, name] : [name, one.name];
    return t("bothNames", { many, one: looked });
  };
  const modelName =
    join === null || join.into.kind === "model"
      ? null
      : (ofThis(modelNamed, key) ?? bothNames(join));

  // ── Leaving it here ──────────────────────────────────────────────────────────────────
  const [busy, setBusy] = useState<"bringing" | "copying" | null>(null);
  const [failure, setFailure] =
    useState<Of<{ readonly of: ApiFailure; readonly left: string | null }>>(null);
  const inputOf = (one: JoinProposal): JoinInput | null =>
    one.one === null
      ? null
      : {
          datasetId: one.datasetId,
          own: one.own.name,
          other: one.other.name,
          one: one.one,
          into:
            one.into.kind === "model" ? { id: one.into.id } : { name: modelName ?? bothNames(one) },
          dateLabel: t("date"),
        };

  /** Keeps a copy of a table that is read live; what it already had decided is not changed. */
  const keepCopy = async (datasetId: string): Promise<ApiFailure | null> => {
    const now = await datasets.saved(datasetId);
    if (!now.ok) return now;
    if (!now.value.settings.enabled) {
      const set = await datasets.setSaved(datasetId, { ...now.value.settings, enabled: true });
      if (!set.ok) return set;
    }
    const done = await datasets.refreshSaved(datasetId, {});
    return done.ok ? null : done;
  };

  const bring = async () => {
    if (known === null || key === null || busy !== null) return;
    const input = join === null ? null : inputOf(join);
    const apart = input !== null && join !== null && join.copies.length > 0;
    const written = ofThis(named, key)?.trim();
    const ends = (of: ApiFailure, left: string | null) => {
      setFailure({ key, is: { of, left } });
      setBusy(null);
      // What was left here is now one of those that are already here.
      if (left !== null) again();
    };
    setBusy("bringing");
    setFailure(null);
    const first =
      here !== null && apart
        ? null
        : await client.bring({
            table: own ?? known,
            ...(here !== null || written === undefined || written === "" ? {} : { name: written }),
            ...(input === null || apart ? {} : { join: input }),
            ...(asking?.confirmRead === undefined ? {} : { confirmRead: asking.confirmRead }),
          });
    if (first?.ok === false) return ends(first, null);
    if (!apart || input === null || join === null) {
      if (first?.ok === true) onBrought(first.value, join?.datasetId ?? null);
      return;
    }
    const datasetId = first?.ok === true ? first.value.datasetId : (here ?? "");
    const left = first?.ok === true ? first.value.name : null;
    setBusy("copying");
    for (const copy of join.copies) {
      const problem = await keepCopy(copy.datasetId ?? datasetId);
      if (problem !== null) return ends(problem, left);
    }
    const last = await client.bring({ table: { datasetId }, join: input });
    if (!last.ok) return ends(last, left);
    onBrought(last.value, join.datasetId);
  };

  return {
    client,
    text,
    setText,
    /** `null`: it is not known yet. */
    sources,
    searching: wanted !== "",
    listFailure: list.failure,
    again,
    openSource,
    table,
    key,
    here,
    choose: (next: Joinable) => {
      setFailure(null);
      setTable(next);
      if ("connectionId" in next) setOpenSource(next.connectionId);
    },
    seen,
    /** Its rows, when they were read. */
    read,
    /** Which of its rows are being looked at: it changes nothing of what is brought. */
    looks,
    /** The person asks for its rows, even if it costs. */
    readNow: (confirmRead?: { readonly bytesRead: number | null }) => {
      if (key !== null) setAsked({ key, is: confirmRead === undefined ? {} : { confirmRead } });
    },
    readAgain: () => setReading((before) => before + 1),
    joins,
    count: () => {
      if (key !== null) setCounting({ key, is: true });
    },
    join,
    joined,
    chooseJoin: (next: JoinProposal | null) => {
      if (key !== null) setChosen({ key, is: next });
    },
    name,
    rename: (next: string) => {
      if (key !== null) setNamed({ key, is: next });
    },
    modelName,
    renameModel: (next: string) => {
      if (key !== null) setModelNamed({ key, is: next });
    },
    busy,
    failure: ofThis(failure, key) ?? null,
    bring,
    /** It is already here, and nothing else is asked: it is opened. */
    open: () => {
      if (here !== null) onBrought({ datasetId: here, name, model: null }, null);
    },
  };
}
