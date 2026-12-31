import { cn, Tooltip } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { type AgentActivityQuery, agentActivityHref } from "@/lib/agent-activity-query";
import { type AgentReach, daysLeft, type LevelUse, REACH_LEVELS } from "@/lib/agent-reach";
import type { AppFormat } from "@/lib/format";
import type { WorkspaceAgentGrantRow } from "@/server/auth/agent-grants";

/** Agent, how far and last time. On a narrow screen the track goes under the name. */
const COLUMNS =
  "@2xl:grid-cols-[minmax(8rem,1.15fr)_minmax(19rem,2.1fr)_6rem] @2xl:gap-x-4 px-4 grid items-center";
const REACH_WIDTH = { structure: "w-1/3", data: "w-2/3", drafts: "w-full" } as const;
/** The further it goes, the stronger: a draft is the only thing that stays in the workspace. */
const FILL = {
  structure: "bg-primary/14",
  data: "bg-primary/30",
  drafts: "bg-primary font-emphasis text-primary-foreground",
} as const;

export interface AgentRow {
  key: WorkspaceAgentGrantRow;
  reach: AgentReach;
}

/**
 * One row per key that can get in, with its reach in the middle (ADR 0318): the dashed line is how
 * far the key may go and the fill is what the agent did. Each filled part shows its calls.
 */
export function AgentTable({
  rows,
  base,
  query,
  selectedId,
  enabled,
  toolTitle,
  format,
  now,
  detail,
  footer,
}: {
  rows: readonly AgentRow[];
  base: string;
  query: AgentActivityQuery;
  /** The agent of the panel on the side: the one asked for or, on a wide screen, the first one. */
  selectedId: string | null;
  enabled: boolean;
  toolTitle: (tool: string) => string;
  format: AppFormat;
  now: Date;
  /** The detail of the agent asked for: where there is no side, it goes under its row. */
  detail: ReactNode;
  footer: ReactNode;
}) {
  const t = useTranslations("settings.agents");
  return (
    <section
      data-enter="panel"
      aria-label={t("title")}
      className="min-w-0 rounded-theme-large border bg-card text-card-foreground"
    >
      {rows.length === 0 ? (
        <p className="border-b px-4 py-4 text-body text-muted-foreground">{t("table.empty")}</p>
      ) : (
        <>
          <div
            aria-hidden
            className={cn(
              COLUMNS,
              "h-10 border-b text-caption text-muted-foreground @max-2xl:hidden",
            )}
          >
            <span>{t("table.agent")}</span>
            <span className="grid grid-cols-3">
              {REACH_LEVELS.map((level) => (
                <span key={level} className="pl-2.5">
                  {t(`keys.scopes.${level}`)}
                </span>
              ))}
            </span>
            <span className="text-right">{t("table.last")}</span>
          </div>
          <ul data-testid="agent-keys">
            {rows.map(({ key, reach }) => {
              const asked = query.grantId === key.id;
              const left = daysLeft(key.expiresAt, now);
              return (
                <li key={key.id} className="border-b">
                  <div
                    className={cn(
                      COLUMNS,
                      "relative min-h-15 motion-colors hover:bg-accent/45 @max-2xl:grid-cols-[minmax(0,1fr)_auto] @max-2xl:gap-x-3 @max-2xl:pt-1 @max-2xl:pb-3",
                      asked && "bg-primary/7",
                      selectedId === key.id && "@5xl:bg-primary/7",
                    )}
                  >
                    <Link
                      href={agentActivityHref(base, { grantId: key.id })}
                      scroll={false}
                      data-agent={key.id}
                      aria-current={asked ? "true" : undefined}
                      className="min-w-0 py-2 text-body font-emphasis wrap-anywhere after:absolute after:inset-0"
                    >
                      {/* Someone else's text: it may bring letters that change the direction. */}
                      <bdi>{key.name}</bdi>
                    </Link>
                    <Track
                      agent={key}
                      reach={reach}
                      base={base}
                      pressed={asked ? query.level : undefined}
                      enabled={enabled}
                      toolTitle={toolTitle}
                      format={format}
                    />
                    <p className="numeric text-right text-support @max-2xl:col-start-2 @max-2xl:row-start-1">
                      {key.lastUsedAt ? (
                        <time
                          dateTime={key.lastUsedAt.toISOString()}
                          title={format.dateTime(key.lastUsedAt, "medium", "short")}
                        >
                          {format.relative(key.lastUsedAt, now)}
                        </time>
                      ) : (
                        t("table.never")
                      )}
                      {reach.outside === 0 ? null : (
                        <span className="block text-caption text-danger">
                          {t("table.refused", { count: reach.outside })}
                        </span>
                      )}
                      {left === null ? null : (
                        <span className="block text-caption text-warning">
                          {t("table.endsSoon", { days: left })}
                        </span>
                      )}
                    </p>
                  </div>
                  {asked && detail ? <div className="border-t @5xl:hidden">{detail}</div> : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {footer}
    </section>
  );
}

function Track({
  agent,
  reach,
  base,
  pressed,
  enabled,
  toolTitle,
  format,
}: {
  agent: WorkspaceAgentGrantRow;
  reach: AgentReach;
  base: string;
  pressed: LevelUse["level"] | undefined;
  enabled: boolean;
  toolTitle: (tool: string) => string;
  format: AppFormat;
}) {
  const t = useTranslations("settings.agents");
  const used = reach.levels.filter((one) => one.allowed && one.calls > 0);
  const first = used[0]?.level;
  const last = used.at(-1)?.level;
  return (
    <div className="relative grid h-9 grid-cols-3 @max-2xl:col-span-2 @max-2xl:row-start-2 @max-2xl:h-touch">
      <span
        aria-hidden
        data-reach={agent.scope}
        className={cn(
          "absolute inset-y-0 left-0 rounded-theme border border-dashed border-input-border",
          REACH_WIDTH[agent.scope],
        )}
      />
      {reach.levels.map((one, index) => {
        const name = t(`keys.scopes.${one.level}`);
        // Under a phone's width there is no header: each part says what it is.
        const label = (
          <span aria-hidden className="text-caption font-regular @2xl:hidden">
            {name}
          </span>
        );
        const place = cn(
          "relative flex min-w-0 items-center px-2.5 text-support whitespace-nowrap @max-2xl:flex-col @max-2xl:items-start @max-2xl:justify-center @max-2xl:px-2 @max-2xl:text-caption",
          index === 0 && "col-start-1",
          index === 1 && "col-start-2",
          index === 2 && "col-start-3",
        );
        if (!one.allowed) return null;
        if (one.calls === 0) {
          return (
            <span
              key={one.level}
              className={cn(place, "pointer-events-none text-muted-foreground")}
            >
              {label}
              {t("table.unused")}
            </span>
          );
        }
        // A change that failed changed nothing: it counts as a call.
        const changed = one.level === "drafts" && one.succeeded > 0;
        const what = changed
          ? t("table.changes", { count: one.succeeded })
          : t("table.calls", { count: one.calls });
        const active = pressed === one.level;
        const words = { agent: agent.name, level: name, what };
        return (
          <Tooltip
            key={one.level}
            content={
              <span className="flex flex-col gap-0.5">
                <span className="font-emphasis">{name}</span>
                {one.tools.map(({ tool, calls }) => (
                  <span key={tool} className="flex justify-between gap-4">
                    <span>{toolTitle(tool)}</span>
                    <span className="numeric">{format.number(calls)}</span>
                  </span>
                ))}
                {one.rows > 0 ? (
                  <span className="flex justify-between gap-4 text-muted-foreground">
                    <span>{t("table.rowsRead")}</span>
                    <span className="numeric">{format.number(one.rows)}</span>
                  </span>
                ) : null}
              </span>
            }
          >
            <Link
              href={agentActivityHref(base, {
                grantId: agent.id,
                ...(active ? {} : { level: one.level }),
              })}
              scroll={false}
              data-agent={agent.id}
              data-level={one.level}
              aria-label={t(active ? "table.all" : "table.only", words)}
              aria-current={active ? "true" : undefined}
              className={cn(
                place,
                "enter-track numeric hover:inset-ring-2 hover:inset-ring-primary/60 aria-[current=true]:inset-ring-2 aria-[current=true]:inset-ring-foreground",
                enabled && (one.level !== "drafts" || changed)
                  ? FILL[one.level]
                  : enabled
                    ? FILL.data
                    : "bg-accent text-muted-foreground",
                one.level === first && "rounded-l-theme",
                one.level === last && "rounded-r-theme",
              )}
            >
              {label}
              {what}
            </Link>
          </Tooltip>
        );
      })}
    </div>
  );
}
