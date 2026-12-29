"use client";

import { Icon } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Panel } from "@/components/panel";
import { useFigures } from "./figures";
import { Person } from "./people";

export interface ReviewItem {
  readonly id: string;
  readonly href: string;
  readonly text: string;
  readonly detail: string | null;
  readonly person: string | null;
  readonly tone: "danger" | "warning" | "neutral";
}

const TONES = {
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-muted-foreground",
} as const;

function Line({ item }: { item: ReviewItem }) {
  return (
    <li className="enter-row">
      <Link
        href={item.href}
        className="flex min-h-8 items-center gap-2 rounded-theme px-2 text-body hover:bg-accent hover:text-accent-foreground"
      >
        <span aria-hidden className={`size-2 shrink-0 rounded-theme-small ${TONES[item.tone]}`} />
        <span title={item.text} className="min-w-0 flex-1 truncate">
          {item.text}
        </span>
        {item.detail === null ? null : (
          <span className="shrink-0 text-caption text-muted-foreground">{item.detail}</span>
        )}
        {item.person === null ? null : <Person name={item.person} />}
      </Link>
    </li>
  );
}

function Group({ title, items }: { title: string; items: readonly ReviewItem[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="flex gap-2 px-2 pb-0.5 text-caption font-strong text-muted-foreground">
        {title}
        <span className="numeric font-regular">{items.length}</span>
      </h3>
      <ul>
        {items.map((item) => (
          <Line key={item.id} item={item} />
        ))}
      </ul>
    </div>
  );
}

/** What needs someone: data that stopped, pages to publish and goals that are not met. */
export function ReviewPanel({
  stopped,
  unpublished,
  pages,
  pageIds,
}: {
  stopped: readonly ReviewItem[];
  unpublished: readonly ReviewItem[];
  /** The pages whose goals are looked at. */
  pages: readonly { readonly id: string; readonly name: string; readonly href: string }[];
  pageIds: readonly string[];
}) {
  const t = useTranslations("home.review");
  const of = useFigures(pageIds);
  const states = pages.map((page) => ({ page, state: of(page.id) }));
  const below = states.flatMap(({ page, state }) =>
    state.kind !== "ready"
      ? []
      : state.figures.flatMap((figure): ReviewItem[] =>
          figure.goal === null || figure.goal.reached || figure.change?.pending === true
            ? []
            : [
                {
                  id: `${page.id} ${figure.field}`,
                  href: page.href,
                  text: t("belowGoal", { name: figure.label, percent: figure.goal.text }),
                  detail: page.name,
                  person: null,
                  tone: "warning",
                },
              ],
        ),
  );
  const nothing = stopped.length + unpublished.length + below.length === 0;
  const waiting = states.some(({ state }) => state.kind === "loading");
  return (
    <Panel title={t("title")}>
      <div className="flex flex-col gap-3 px-2 pb-3">
        <Group title={t("stopped")} items={stopped} />
        <Group title={t("unpublished")} items={unpublished} />
        <Group title={t("goals")} items={below} />
        {nothing ? (
          <p
            className={`flex min-h-8 items-center gap-2 px-2 text-body text-muted-foreground ${waiting ? "invisible" : ""}`}
          >
            <Icon name="success" className="size-4 text-success" />
            {t("nothing")}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
