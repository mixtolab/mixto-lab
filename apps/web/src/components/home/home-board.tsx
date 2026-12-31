"use client";

import { Skeleton } from "@mixto/ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { PageTile } from "@/components/page-tile";
import { createDatasetClient } from "@/lib/dataset-client";
import { createPageClient } from "@/lib/page-editor/client";
import { type Lead, useFigures } from "./figures";
import { LeadPage } from "./lead-page";
import { type HomePageRow, PageList } from "./page-list";
import { type Todo, type TodoAct, TodoList } from "./todo";

/**
 * The home of a workspace with pages (ADR 0306). One page is in sight with what it is about; the list
 * chooses which; beside it, what needs someone. The three share what was read and what was solved.
 */
export function HomeBoard({
  slug,
  title,
  actions,
  rows,
  leads,
  first,
  todos,
  editor,
  allHref,
  sample,
  children,
}: {
  slug: string;
  title: string;
  actions: ReactNode;
  /** The pages of the list, in its order. */
  rows: readonly HomePageRow[];
  leads: Readonly<Record<string, Lead>>;
  /** The page that opens in sight, or `null` if none has anything to show. */
  first: string | null;
  /** What the server already knows; the goals are added when the figures arrive. */
  todos: readonly Todo[];
  editor: boolean;
  allHref: string;
  /** The offer of sample data while the workspace has none, under the list of pages. */
  sample: ReactNode;
  /** What goes under the list of what is left to do. */
  children: ReactNode;
}) {
  const t = useTranslations("home");
  const router = useRouter();
  const ids = useMemo(() => rows.map((row) => row.id), [rows]);
  const of = useFigures(ids);
  const [chosen, setChosen] = useState(first);
  const [solved, setSolved] = useState<ReadonlySet<string>>(new Set());
  const top = useRef<HTMLDivElement>(null);
  const page = rows.find((row) => row.id === chosen) ?? rows.find((row) => row.id === first);
  const lead = page === undefined ? undefined : leads[page.id];
  const state = page === undefined ? null : of(page.id);

  const goals = rows.flatMap((row): Todo[] => {
    const figures = of(row.id);
    if (figures.kind !== "ready") return [];
    return figures.figures.flatMap((figure) =>
      figure.goal === null || figure.goal.reached || figure.change?.pending === true
        ? []
        : [
            {
              key: `goal ${row.id} ${figure.field}`,
              icon: <PageTile slug={row.slug} icon={row.icon} large />,
              title: t("todo.goal", { name: figure.label, percent: figure.goal.text }),
              detail: row.name,
              href: row.href,
              go: t("todo.openPage"),
            },
          ],
    );
  });
  const left = [...todos, ...goals].filter((todo) => !solved.has(todo.key));
  const waiting = rows.some((row) => of(row.id).kind === "loading");

  const run = useCallback(
    async (act: TodoAct): Promise<boolean> => {
      const answer =
        act.kind === "publish"
          ? await createPageClient(slug).publish(act.pageId, act.versionId, act.number)
          : await createDatasetClient(slug).refreshSaved(act.datasetId, {});
      return answer.ok;
    },
    [slug],
  );

  function select(id: string) {
    setChosen(id);
    // On a phone the page in sight is further up than the list: what changed is shown.
    top.current?.scrollIntoView({ block: "nearest" });
  }

  const side = editor || left.length > 0 || children !== null;
  const main = state?.kind === "ready" ? state.figures[0] : undefined;
  const subtitle =
    state?.kind === "loading" ? (
      <Skeleton className="h-5 w-72 max-w-full" />
    ) : main?.change || left.length > 0 ? (
      <span>
        {main?.change ? (
          <>
            {t.rich(main.change.points ? "summary.points" : "summary.change", {
              name: main.label,
              change: main.change.text,
              b: (chunks) => <b className="font-emphasis text-foreground">{chunks}</b>,
            })}{" "}
          </>
        ) : null}
        {left.length > 0
          ? t.rich("summary.todo", {
              count: left.length,
              b: (chunks) => <b className="font-emphasis text-foreground">{chunks}</b>,
            })
          : null}
      </span>
    ) : null;

  return (
    <div ref={top} className="flex scroll-mt-20 flex-col gap-4">
      <PageHeader title={title} subtitle={subtitle} actions={actions} />
      <div className={`grid items-start gap-4 ${side ? "lg:grid-cols-[minmax(0,1fr)_21rem]" : ""}`}>
        <div className="enter-block flex min-w-0 flex-col gap-4">
          {page !== undefined && lead !== undefined && state !== null ? (
            <LeadPage key={page.id} slug={slug} page={page} lead={lead} state={state} />
          ) : null}
          <PageList
            rows={rows}
            of={of}
            selected={lead === undefined ? null : (page?.id ?? null)}
            onSelect={select}
            allHref={allHref}
          />
          {sample}
        </div>
        <div className="enter-block flex min-w-0 flex-col gap-4">
          {editor || left.length > 0 ? (
            <TodoList
              todos={left}
              waiting={waiting}
              run={run}
              onDone={(key) => {
                setSolved((now) => new Set(now).add(key));
                router.refresh();
              }}
            />
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}
