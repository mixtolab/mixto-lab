import { AUDIT_ACTIONS, isAuditAction } from "@mixto/core";
import { listAudit, listAuditActors } from "@mixto/db";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { inputClass } from "@/components/forms/classes";
import { auditHref, parseAuditQuery } from "@/lib/audit-query";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getDb } from "@/server/db";

/** La clave de idioma de una acción: next-intl usa el punto para anidar, así que va con guion bajo. */
const actionKey = <A extends string>(action: A) => action.replace(".", "_") as ReplaceDot<A>;
type ReplaceDot<S extends string> = S extends `${infer H}.${infer T}` ? `${H}_${T}` : S;

/** Registro de cambios del espacio, de lo más nuevo a lo más viejo. Pide `audit.view`. */
export default async function AuditSettings({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const [ctx, t, raw] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.audit"),
    searchParams,
  ]);
  if (!ctx.allowed("audit.view")) return <Forbidden ctx={ctx} permission="audit.view" />;
  const format = await getAppFormat(ctx.workspace);
  const query = parseAuditQuery(raw);
  const db = getDb();
  const workspaceId = ctx.workspace.id;
  const [page, actors] = await Promise.all([
    listAudit(
      db,
      {
        workspaceId,
        ...(query.action ? { action: query.action } : {}),
        ...(query.actorId ? { actorId: query.actorId } : {}),
      },
      query.after ? { after: query.after } : {},
    ),
    listAuditActors(db, workspaceId),
  ]);
  const base = workspaceHref(ctx.workspace.slug, "/settings/audit");

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h2 className="text-subtitle font-strong">{t("title")}</h2>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </header>

      {query.staleCursor ? (
        <p role="status" className="rounded-theme border bg-surface p-3 text-body">
          {t("staleCursor")}
        </p>
      ) : null}

      <form method="get" action={base} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1.5 sm:w-64">
          <label htmlFor="audit-action" className="text-body font-emphasis">
            {t("filterAction")}
          </label>
          <select
            id="audit-action"
            name="action"
            defaultValue={query.action ?? ""}
            className={inputClass}
          >
            <option value="">{t("all")}</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {t(`actions.${actionKey(a)}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5 sm:w-64">
          <label htmlFor="audit-actor" className="text-body font-emphasis">
            {t("filterActor")}
          </label>
          <select
            id="audit-actor"
            name="actor"
            defaultValue={query.actorId ?? ""}
            className={inputClass}
          >
            <option value="">{t("all")}</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name || a.email}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="h-control rounded-theme bg-primary px-4 text-body font-emphasis text-primary-foreground"
        >
          {t("apply")}
        </button>
      </form>

      {page.rows.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y rounded-theme border bg-surface text-surface-foreground">
          {page.rows.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 p-4">
              <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between">
                <p className="font-emphasis">
                  {isAuditAction(row.action) ? t(`actions.${actionKey(row.action)}`) : row.action}
                </p>
                <time dateTime={row.at.toISOString()} className="text-body text-muted-foreground">
                  {format.dateTime(row.at, "medium", "medium")}
                </time>
              </div>
              <p className="text-body text-muted-foreground">
                {row.actorId
                  ? t("by", { name: row.actorName || row.actorEmail || "" })
                  : t("noActor")}
              </p>
              {row.before !== null || row.after !== null ? (
                <details className="text-body">
                  <summary className="cursor-pointer text-muted-foreground">{t("detail")}</summary>
                  <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                    <div>
                      <dt className="font-emphasis">{t("before")}</dt>
                      <dd>
                        <pre className="overflow-x-auto rounded-theme border bg-background p-2 font-mono text-caption">
                          {JSON.stringify(row.before, null, 2)}
                        </pre>
                      </dd>
                    </div>
                    <div>
                      <dt className="font-emphasis">{t("after")}</dt>
                      <dd>
                        <pre className="overflow-x-auto rounded-theme border bg-background p-2 font-mono text-caption">
                          {JSON.stringify(row.after, null, 2)}
                        </pre>
                      </dd>
                    </div>
                  </dl>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {page.next ? (
        <a
          href={auditHref(base, { ...query, after: page.next })}
          className="self-start text-body underline"
        >
          {t("older")}
        </a>
      ) : null}
    </section>
  );
}
