import type { AgentCallPage, AgentCallRow, LimitedSummaryRow } from "@mixto/db";
import { cn, Tooltip } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { type AgentActivityQuery, agentActivityHref } from "@/lib/agent-activity-query";
import type { AppFormat } from "@/lib/format";
import type { WorkspaceAgentGrantRow } from "@/server/auth/agent-grants";

const LINK =
  "font-emphasis text-foreground underline decoration-input-border underline-offset-4 max-md:py-2";

/** An agent of the panel: a key, or what is left of one that was already deleted. */
export type DetailAgent = { id: string; name: string; key: WorkspaceAgentGrantRow | null };

/**
 * What one agent did (ADR 0318), by day. A call that went well says nothing more; one that did not
 * says why. It never shows what the agent sent or the values it read.
 */
export function AgentDetail({
  agent,
  page,
  held,
  query,
  base,
  agentsOffReason,
  revoke,
  toolTitle,
  format,
}: {
  agent: DetailAgent;
  page: AgentCallPage;
  /** What had no turn in the last 24 hours. */
  held: readonly LimitedSummaryRow[];
  query: AgentActivityQuery;
  base: string;
  agentsOffReason: string;
  revoke: ReactNode;
  toolTitle: (tool: string) => string;
  format: AppFormat;
}) {
  const t = useTranslations("settings.agents");
  const { key } = agent;
  const own: AgentActivityQuery = {
    grantId: agent.id,
    ...(query.level ? { level: query.level } : {}),
  };
  const reasons = new Map<LimitedSummaryRow["reason"], { calls: number; last: Date }>();
  if (!query.level && !query.after) {
    for (const row of held) {
      const before = reasons.get(row.reason);
      reasons.set(row.reason, {
        calls: (before?.calls ?? 0) + row.calls,
        last: before && before.last > row.lastMinute ? before.last : row.lastMinute,
      });
    }
  }
  const days: { day: string; rows: AgentCallRow[] }[] = [];
  for (const row of page.rows) {
    const day = format.date(row.startedAt, "medium");
    const open = days.at(-1);
    if (open?.day === day) open.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  const count = page.rows.length;
  const empty = count === 0 && reasons.size === 0;

  /** A reason in words; one without them yet keeps its code. */
  const reasonText = (reason: string) => {
    const key = `reasons.${reason}` as Parameters<typeof t.has>[0];
    return t.has(key) ? t(key) : reason;
  };

  /** What is worth saying of a call: nothing, if it went well. */
  const notes = (row: AgentCallRow): { text: string; tone: string }[] => {
    const out: { text: string; tone: string }[] = [];
    if (row.outcome === null) {
      out.push({ text: t("outcomes.unfinished"), tone: "text-muted-foreground" });
    } else if (row.reason === agentsOffReason) {
      out.push({ text: t("detail.agentsOff"), tone: "text-danger" });
    } else if (row.outcome !== "ok") {
      const outcome = t(`outcomes.${row.outcome}`);
      out.push({
        text: row.reason ? `${outcome} · ${reasonText(row.reason)}` : outcome,
        tone: "text-danger",
      });
    }
    if (row.uncertain) out.push({ text: t("detail.uncertain"), tone: "text-warning" });
    if (row.cut) out.push({ text: t("detail.cut"), tone: "text-muted-foreground" });
    return out;
  };

  return (
    <section aria-label={agent.name} data-testid="agent-detail" className="min-w-0">
      <div className="flex flex-col gap-2.5 px-4 py-3.5">
        {/* The confirmation of revoking takes a line of its own, under the name. */}
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <h3 className="min-w-0 flex-1 text-body-large font-strong wrap-anywhere">
            <bdi>{agent.name}</bdi>
          </h3>
          {revoke}
          <Link href={base} scroll={false} className={cn(LINK, "text-support @5xl:hidden")}>
            {t("detail.close")}
          </Link>
        </div>
        <p className="text-caption text-muted-foreground">
          {key
            ? t.rich("detail.line", {
                person: key.userName || key.userEmail,
                isolate: (chunks) => <bdi>{chunks}</bdi>,
                ending: key.ending,
                status: key.status,
                when: format.date(key.revokedAt ?? key.expiresAt, "medium"),
              })
            : t("detail.deleted")}
        </p>
      </div>
      {query.staleCursor ? (
        <p role="status" className="border-t px-4 py-3 text-support text-warning">
          {t("detail.staleCursor")}
        </p>
      ) : null}
      {empty ? (
        <p className="border-t px-4 py-4 text-support text-muted-foreground">
          {query.level
            ? t("detail.noneLevel")
            : key?.status === "active" && !key.lastUsedAt
              ? t("detail.never")
              : t("detail.noneStored")}
        </p>
      ) : (
        <section
          aria-label={t("detail.calls", { name: agent.name })}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a box with scrolling is operated with the keyboard
          tabIndex={0}
          className="max-h-110 overflow-y-auto border-t pb-2 focus-visible:-outline-offset-2"
        >
          {reasons.size > 0 ? (
            <>
              <h4 className="px-4 pt-2.5 pb-1 text-caption text-muted-foreground">
                {t("detail.heldTitle")}
              </h4>
              <ul data-testid="agent-held">
                {[...reasons].map(([reason, { calls, last }]) => (
                  <li key={reason} className="flex gap-2.5 px-4 py-1.5 text-support">
                    <time
                      dateTime={last.toISOString()}
                      className="numeric w-20 shrink-0 whitespace-nowrap text-caption text-muted-foreground"
                    >
                      {format.time(last, "short")}
                    </time>
                    <span className="text-danger">
                      {t(`detail.held.${reason}`, { count: calls })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {days.map(({ day, rows }) => (
            <div key={day}>
              <h4 className="px-4 pt-2.5 pb-1 text-caption text-muted-foreground">{day}</h4>
              <ul data-testid="agent-calls">
                {rows.map((row) => (
                  <li
                    key={row.id}
                    className="flex min-h-8 items-baseline gap-2.5 px-4 py-1.5 text-support hover:bg-accent/45"
                  >
                    <time
                      dateTime={row.startedAt.toISOString()}
                      className="numeric w-20 shrink-0 whitespace-nowrap text-caption text-muted-foreground"
                    >
                      {format.time(row.startedAt, "medium")}
                    </time>
                    <span className="min-w-0 flex-1">
                      <Tooltip
                        content={t("detail.internals", {
                          tool: row.tool ?? t("unknownTool"),
                          time: format.duration(row.durationMs ?? 0, "milliseconds"),
                          size: format.bytes(row.replyBytes ?? 0),
                        })}
                      >
                        <span className="wrap-anywhere">
                          {row.tool === null ? t("unknownTool") : toolTitle(row.tool)}
                        </span>
                      </Tooltip>
                      {notes(row).map((note) => (
                        <span key={note.text} className={cn("block text-caption", note.tone)}>
                          {note.text}
                        </span>
                      ))}
                    </span>
                    {row.rows ? (
                      <span className="numeric shrink-0 text-caption text-muted-foreground">
                        {t("detail.rows", { count: row.rows })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
      {count > 0 || query.level || query.after ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-t px-4 py-2.5 text-caption text-muted-foreground">
          <span className="numeric">
            {query.level ? `${t(`keys.scopes.${query.level}`)}: ` : ""}
            {query.after
              ? t("detail.earlier", { count })
              : page.next
                ? t("detail.latest", { count })
                : t("detail.stored", { count })}
          </span>
          <span className="flex flex-wrap gap-x-4">
            {query.level ? (
              <Link
                href={agentActivityHref(base, { grantId: agent.id })}
                scroll={false}
                className={LINK}
              >
                {t("detail.all")}
              </Link>
            ) : null}
            {query.after ? (
              <Link href={agentActivityHref(base, own)} scroll={false} className={LINK}>
                {t("detail.newest")}
              </Link>
            ) : null}
            {page.next ? (
              <Link
                href={agentActivityHref(base, { ...own, after: page.next })}
                scroll={false}
                className={LINK}
              >
                {t("detail.older")}
              </Link>
            ) : null}
          </span>
        </div>
      ) : null}
    </section>
  );
}
