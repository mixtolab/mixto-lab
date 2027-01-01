"use client";

/**
 * The one place for data (ADR 0389): where it comes from, the models with their figures and their
 * tables, and the tables of no model. It is searched all at once, and what is chosen goes in the
 * address.
 */
import { buttonClass, SearchField } from "@mixto/ui";
import type { WidgetFormatEnvironment } from "@mixto/widgets";
import { CircleAlert, Lock, Plus, Settings2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { AskData } from "@/components/data-requests/ask-data";
import { DataRequests } from "@/components/data-requests/data-requests";
import { buttonSecondary } from "@/components/forms/classes";
import { NewModel } from "@/components/models/new-model";
import { Strip } from "@/components/workbench/strip";
import { bringHref } from "@/lib/bring/client";
import {
  type Chosen,
  chosenIn,
  type Narrowed,
  placeQuery,
  SEARCH_MAX,
} from "@/lib/data-place/address";
import { placeBlocks, placeMaps } from "@/lib/data-place/blocks";
import type { Place } from "@/lib/data-place/place";
import {
  ageOf,
  foldersOf,
  type PlaceProblem,
  placeProblems,
  tablesOf,
} from "@/lib/data-place/state";
import type { DataRequestDto } from "@/lib/data-requests/api";
import { REQUESTS_ASKED } from "@/lib/data-requests/href";
import { createDatasetClient, datasetPageHref } from "@/lib/dataset-client";
import { modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import { plainText } from "@/lib/plain-text";
import { useWidgetFormat } from "@/lib/use-widget-format";
import { DataBlock, useAgo } from "./data-block";
import { DataSources, sourceGlyph } from "./data-sources";

export interface DataPlaceProps {
  readonly slug: string;
  readonly place: Place;
  /** They change the data. Without it, they look at it, use it and ask for what is missing (ADR 0393). */
  readonly canEdit: boolean;
  /** They connect sources and change how they are read. */
  readonly canConnect: boolean;
  /** What was asked for: everything for whoever decides, and theirs for the rest. */
  readonly requests: readonly DataRequestDto[];
  readonly environment: WidgetFormatEnvironment;
  readonly fallbackLocale: string;
  readonly now: string;
  /** What goes before everything, such as the sources whose deletion has not finished. */
  readonly children?: ReactNode;
}

/** How long nothing is typed before asking the server. */
const WAIT_MS = 300;
const NO_TABLE: ReadonlySet<string> = new Set();

/** The tables whose query has what is searched; `null` while it is not known. */
function useInQueries(slug: string, text: string): ReadonlySet<string> | null {
  const client = useMemo(() => createDatasetClient(slug), [slug]);
  const [known, setKnown] = useState<{ text: string; tables: ReadonlySet<string> }>({
    text: "",
    tables: NO_TABLE,
  });
  useEffect(() => {
    if (text === "") return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const answer = await client.search(text, controller.signal);
      if (controller.signal.aborted) return;
      // Without an answer, what is seen is still searched.
      setKnown({ text, tables: answer.ok ? new Set(answer.value.map((one) => one.id)) : NO_TABLE });
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, text]);
  if (text === "") return NO_TABLE;
  return known.text === text ? known.tables : null;
}

/** What is chosen, which goes in the address: whoever follows a link to another one sees that one. */
function useChosen(place: Place) {
  const asked = useSearchParams();
  const here = asked.toString();
  const [chosen, setChosen] = useState<Chosen>(() => chosenIn(asked, place));
  /** What was written and the address has not said back yet: it can take longer than typing. */
  const written = useRef<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `here` is what `asked` says
  useEffect(() => {
    const own = written.current.indexOf(here);
    written.current = written.current.slice(own + 1);
    if (own >= 0) return;
    written.current = [];
    setChosen(chosenIn(asked, place));
  }, [here]);
  const query = placeQuery(chosen);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is written when what is chosen changes
  useEffect(() => {
    if (query === (written.current.at(-1) ?? here)) return;
    written.current.push(query);
    const { pathname } = window.location;
    window.history.replaceState(null, "", query === "" ? pathname : `${pathname}?${query}`);
  }, [query]);
  return [chosen, setChosen] as const;
}

/** Nothing to look at yet: what is missing and how it is begun. */
function Nothing({ title, children = null }: { title: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-4 px-4 py-16 text-center">
      <p className="max-w-md text-balance text-body text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

export function DataPlace({
  slug,
  place,
  canEdit,
  canConnect,
  requests,
  environment,
  fallbackLocale,
  now: nowText,
  children,
}: DataPlaceProps) {
  const t = useTranslations("data");
  const asks = useTranslations("dataRequests");
  const locale = useLocale();
  const now = useMemo(() => new Date(nowText), [nowText]);
  const ago = useAgo(now);
  const format = useWidgetFormat(environment, fallbackLocale);
  const order = useMemo(() => new Intl.Collator(locale, { numeric: true }), [locale]);
  const asked = useSearchParams();
  // Only on arriving: what is chosen here rewrites the address.
  const [opensRequests] = useState(() => asked.has(REQUESTS_ASKED));
  const [{ search, narrowed }, setChosen] = useChosen(place);
  const setNarrowed = (next: Narrowed) => setChosen({ search, narrowed: next });
  const searched = useDeferredValue(search);
  const { sources, tables } = place;

  // What a query says is only for whoever writes it.
  const inQuery = useInQueries(slug, canEdit ? searched.trim() : "");
  const maps = useMemo(() => placeMaps(place, order), [place, order]);
  const blocks = useMemo(
    () =>
      placeBlocks(
        place,
        maps,
        {
          search: searched,
          source: narrowed?.kind === "source" ? narrowed.id : null,
          folder: narrowed?.kind === "folder" ? narrowed.name : null,
          problems: narrowed?.kind === "problems",
          inQuery: inQuery ?? NO_TABLE,
        },
        order,
      ),
    [place, maps, searched, narrowed, inQuery, order],
  );
  const problems = useMemo(() => placeProblems(place, maps), [place, maps]);
  const chosen =
    narrowed?.kind === "source" ? sources.find((one) => one.id === narrowed.id) : undefined;
  const bring = (source?: string) =>
    bringHref(slug, source === undefined ? undefined : { connectionId: source });

  const problemOf = (problem: PlaceProblem): { text: ReactNode; action: ReactNode } => {
    const strong = (chunks: ReactNode) => <b className="font-strong">{chunks}</b>;
    const look = (href: string) => (
      <Link href={href} className={buttonSecondary}>
        {t("look")}
      </Link>
    );
    if (problem.kind === "source") {
      const { source } = problem;
      return {
        text: t.rich("problem.source", { name: source.name, tables: problem.tables, b: strong }),
        action: (
          <button
            type="button"
            className={buttonSecondary}
            onClick={() => setNarrowed({ kind: "source", id: source.id })}
          >
            {t("look")}
          </button>
        ),
      };
    }
    if (problem.kind === "gone") {
      return {
        text: t.rich("problem.gone", { name: problem.table, model: problem.name, b: strong }),
        action: look(workspaceHref(slug, modelPath(problem.model))),
      };
    }
    if (problem.kind === "missing") {
      return {
        text: t.rich("problem.missing", {
          name: problem.column,
          table: problem.table,
          model: problem.name,
          b: strong,
        }),
        action: look(workspaceHref(slug, modelPath(problem.model))),
      };
    }
    const { table } = problem;
    return {
      text:
        problem.kind === "lost"
          ? t.rich("problem.lost", {
              name: table.lost[0]?.label ?? "",
              more: table.lost.length - 1,
              table: table.name,
              b: strong,
            })
          : problem.kind === "failed"
            ? t.rich("problem.failed", { table: table.name, b: strong })
            : t.rich("problem.late", {
                table: table.name,
                when: table.readAt === null ? "" : ago(table.readAt),
                b: strong,
              }),
      action: look(datasetPageHref(slug, table.id)),
    };
  };

  const line = (): ReactNode => {
    if (chosen !== undefined) {
      const Icon = sourceGlyph(chosen);
      const { test } = chosen;
      return (
        <>
          <Icon
            aria-hidden
            className={`size-4 shrink-0 ${test?.ok === false ? "text-danger" : "text-primary"}`}
          />
          <p className="min-w-0 flex-1 truncate">
            <b className="font-strong">{chosen.name}</b>
            <span className="text-muted-foreground">
              {" · "}
              {chosen.installed ? chosen.kind : t("notInstalled", { kind: chosen.kind })}
              {test === null
                ? null
                : ` · ${t(test.ok ? "answered" : "didNotAnswer", { when: ago(test.at) })}`}
            </span>
          </p>
          {canEdit ? (
            <Link href={bring(chosen.id)} className={`${buttonSecondary} max-sm:hidden`}>
              {t("bringFrom")}
            </Link>
          ) : null}
          {canConnect ? (
            <Link
              href={workspaceHref(slug, `/connections/${encodeURIComponent(chosen.id)}`)}
              className={buttonSecondary}
            >
              <Settings2 aria-hidden className="size-4" />
              {t("settings")}
            </Link>
          ) : null}
        </>
      );
    }
    const [first] = problems;
    if (first !== undefined) {
      const { text, action } = problemOf(first);
      return (
        <>
          <CircleAlert aria-hidden className="size-4 shrink-0 text-danger" />
          <p className="min-w-0 flex-1 truncate">{text}</p>
          {problems.length > 1 ? (
            <button
              type="button"
              aria-pressed={narrowed?.kind === "problems"}
              className="h-control shrink-0 rounded-theme px-2.5 text-support text-muted-foreground motion-colors hover:bg-accent hover:text-accent-foreground aria-pressed:bg-primary/12 aria-pressed:text-foreground md:h-8"
              onClick={() =>
                setNarrowed(narrowed?.kind === "problems" ? null : { kind: "problems" })
              }
            >
              {t("problem.more", { count: problems.length - 1 })}
            </button>
          ) : null}
          {action}
        </>
      );
    }
    return (
      <p className="min-w-0 flex-1 truncate text-muted-foreground">
        {t.rich("sum", {
          tables: tables.length,
          sources: sources.length,
          b: (chunks) => <b className="font-strong text-foreground">{chunks}</b>,
        })}
      </p>
    );
  };

  const connect = canConnect ? (
    <Link href={workspaceHref(slug, "/connections/new")} className={buttonClass("primary")}>
      <Plus aria-hidden className="size-4" />
      {t("connect")}
    </Link>
  ) : null;

  const ask = (
    <AskData
      slug={slug}
      wanted={{ kind: "data" }}
      trigger={
        <button type="button" className={buttonClass("primary")}>
          <Lock aria-hidden className="size-4" />
          {asks("ask.data")}
        </button>
      }
    />
  );
  const bringOne = canEdit ? (
    <Link href={bring(chosen?.id)} className={buttonClass("primary")}>
      <Plus aria-hidden className="size-4" />
      {t("bring")}
    </Link>
  ) : (
    ask
  );

  return (
    // `data-full`: the frame of the app gives it the whole width, and keeps its menu.
    <div
      data-full
      className="flex min-w-0 flex-col lg:grid lg:h-dvh lg:grid-cols-[18rem_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:overflow-hidden"
    >
      <header className="flex flex-wrap items-center gap-2 border-b bg-background px-3 py-2 lg:col-span-2 lg:h-13 lg:flex-nowrap lg:py-0">
        <h1 className="flex-1 pl-1 text-heading font-strong lg:basis-0 lg:text-body">
          {t("title")}
        </h1>
        <SearchField
          label={t("search")}
          value={search}
          maxLength={SEARCH_MAX}
          onChange={(event) => setChosen({ search: event.target.value, narrowed })}
          className="max-w-none max-lg:order-last max-lg:basis-full lg:w-115"
        />
        <div className="flex items-center justify-end gap-2 lg:flex-1 lg:basis-0">
          {requests.length === 0 && !opensRequests ? null : (
            <DataRequests
              slug={slug}
              initial={requests}
              decides={canEdit}
              open={opensRequests}
              ago={ago}
            />
          )}
          {canEdit ? (
            <>
              <NewModel slug={slug} variant="secondary" />
              <Link href={bring()} className={buttonClass("primary")}>
                <Plus aria-hidden className="size-4" />
                {t("bring")}
              </Link>
            </>
          ) : (
            ask
          )}
        </div>
      </header>
      <DataSources
        slug={slug}
        sources={sources.map((source) => ({
          source,
          age: ageOf(tablesOf(tables, source.id)),
        }))}
        folders={foldersOf(tables, order)}
        narrowed={narrowed}
        onNarrow={setNarrowed}
        canConnect={canConnect}
        ago={ago}
      />
      <div className="min-w-0 lg:col-start-2 lg:row-start-2">
        <Strip label={t("state")}>{line()}</Strip>
      </div>
      <div className="flex min-w-0 flex-col gap-4 p-3 lg:col-start-2 lg:row-start-3 lg:overflow-y-auto lg:overscroll-contain lg:p-5">
        {children}
        {blocks.map((block) => (
          <DataBlock
            key={block.model?.id ?? "loose"}
            slug={slug}
            block={block}
            wanted={plainText(searched.trim())}
            environment={format.environment}
            now={now}
            canEdit={canEdit}
          />
        ))}
        {blocks.length > 0 ? null : searched.trim() !== "" ? (
          <Nothing
            title={
              inQuery === null ? t("searching") : t("nothingCalled", { text: searched.trim() })
            }
          />
        ) : narrowed?.kind === "problems" ? (
          <Nothing title={t("nothingWrong")} />
        ) : narrowed !== null ? (
          <Nothing title={t("nothingFrom")}>{bringOne}</Nothing>
        ) : !canEdit ? (
          <Nothing title={t("nothingToUse")}>{ask}</Nothing>
        ) : sources.length === 0 ? (
          <Nothing title={t(canConnect ? "noSources" : "askForSources")}>{connect}</Nothing>
        ) : (
          <Nothing title={t("noTablesAtAll")}>{bringOne}</Nothing>
        )}
      </div>
    </div>
  );
}
