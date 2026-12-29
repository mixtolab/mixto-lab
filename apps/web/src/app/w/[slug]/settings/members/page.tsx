import { assignableRoles, decideMemberChange, type MemberRef } from "@mixto/core";
import { countOwners } from "@mixto/db";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getOidc } from "@/server/auth/instance";
import { listResettableMembers } from "@/server/auth/password-reset";
import { getDb } from "@/server/db";
import { listPendingInvitations } from "@/server/invitations";
import { getMailer } from "@/server/mail";
import { decideCloseMemberSessions, listMembers } from "@/server/members";
import {
  changeRoleAction,
  closeMemberSessionsAction,
  createResetLinkAction,
  inviteAction,
  removeMemberAction,
  revokeInvitationAction,
} from "../actions";
import { InviteForm, MemberActions, RevokeButton, RoleLabel } from "./member-forms";

export default async function MembersSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("settings")]);
  if (!ctx.allowed("member.manage")) return <Forbidden ctx={ctx} permission="member.manage" />;
  const format = await getAppFormat(ctx.workspace);
  const db = getDb();
  const workspaceId = ctx.workspace.id;
  const [members, pending, ownerCount] = await Promise.all([
    listMembers(db, workspaceId),
    listPendingInvitations(db, workspaceId),
    countOwners(db, workspaceId),
  ]);
  const roles = assignableRoles(ctx.actor, workspaceId).map((r) => r.key);
  // Generating the password link is the way of an installation without mail. With mail, the person
  // asks for it on their own and here it is not offered. Nor for whoever signs in with the
  // provider.
  const resettable = getMailer()
    ? new Set<string>()
    : await listResettableMembers(
        db,
        ctx.actor,
        workspaceId,
        members.map((m) => m.userId),
        { providerConfigured: getOidc() !== null },
      );

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-4">
        <header>
          <h2 className="text-subtitle font-strong">{t("members.title")}</h2>
          <p className="text-body text-muted-foreground">{t("members.intro")}</p>
        </header>
        {members.length === 0 ? (
          <p className="text-body text-muted-foreground">{t("members.empty")}</p>
        ) : (
          <ul className="divide-y rounded-theme border bg-surface text-surface-foreground">
            {members.map((m) => {
              const target: MemberRef = { userId: m.userId, workspaceId, role: m.role };
              const roleOptions = roles.filter(
                (role) =>
                  decideMemberChange(ctx.actor, workspaceId, {
                    kind: "setRole",
                    target,
                    role,
                    ownerCount,
                  }).allowed,
              );
              const canRemove = decideMemberChange(ctx.actor, workspaceId, {
                kind: "remove",
                target,
                ownerCount,
              }).allowed;
              const canReset = resettable.has(m.userId);
              const canCloseSessions = decideCloseMemberSessions(
                ctx.actor,
                workspaceId,
                target,
                ownerCount,
              ).allowed;
              const isSelf = m.userId === ctx.viewer.id;
              return (
                <li
                  key={m.userId}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate font-emphasis">
                      {m.name}
                      {isSelf ? (
                        <span className="text-muted-foreground"> ({t("members.you")})</span>
                      ) : null}
                    </p>
                    <p className="truncate text-body text-muted-foreground">{m.email}</p>
                    <p className="text-caption text-muted-foreground">
                      {t("members.joined")} {format.date(m.joinedAt, "medium")}
                    </p>
                  </div>
                  {roleOptions.length > 1 || canRemove || canReset || canCloseSessions ? (
                    <MemberActions
                      userId={m.userId}
                      name={m.name || m.email}
                      role={m.role}
                      roleOptions={
                        roleOptions.includes(m.role) ? roleOptions : [m.role, ...roleOptions]
                      }
                      canChangeRole={roleOptions.length > 1}
                      canRemove={canRemove}
                      canReset={canReset}
                      canCloseSessions={canCloseSessions}
                      resetLink={createResetLinkAction.bind(null, ctx.workspace.slug)}
                      changeRole={changeRoleAction.bind(null, ctx.workspace.slug)}
                      remove={removeMemberAction.bind(null, ctx.workspace.slug)}
                      closeSessions={closeMemberSessionsAction.bind(null, ctx.workspace.slug)}
                    />
                  ) : (
                    <RoleLabel role={m.role} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <header>
          <h2 className="text-subtitle font-strong">{t("invitations.title")}</h2>
          <p className="text-body text-muted-foreground">{t("invitations.intro")}</p>
        </header>
        {roles.length > 0 ? (
          <InviteForm roles={roles} action={inviteAction.bind(null, ctx.workspace.slug)} />
        ) : (
          <p className="text-body text-muted-foreground">{t("invitations.noRoles")}</p>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-subtitle font-strong">{t("invitations.pendingTitle")}</h2>
        {pending.length === 0 ? (
          <p className="text-body text-muted-foreground">{t("invitations.pendingEmpty")}</p>
        ) : (
          <ul className="divide-y rounded-theme border bg-surface text-surface-foreground">
            {pending.map((inv) => (
              <li
                key={inv.id}
                className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate font-emphasis">{inv.email}</p>
                  <p className="text-body text-muted-foreground">
                    <RoleLabel role={inv.role} inline /> · {t("invitations.expires")}{" "}
                    {format.dateTime(inv.expiresAt, "medium", "short")}
                  </p>
                </div>
                {roles.includes(inv.role) ? (
                  <RevokeButton
                    invitationId={inv.id}
                    action={revokeInvitationAction.bind(null, ctx.workspace.slug)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
