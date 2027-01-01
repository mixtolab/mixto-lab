import { assignableRoles, decideMemberChange, type MemberRef } from "@mixto/core";
import { countOwners } from "@mixto/db";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import {
  SettingsGroup,
  SettingsList,
  SettingsRow,
  SettingsSection,
} from "@/components/settings/section";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getResetSetup } from "@/server/auth/instance";
import { listResettableMembers } from "@/server/auth/password-reset";
import { getDb } from "@/server/db";
import { listPendingInvitations } from "@/server/invitations";
import { getMailer } from "@/server/mail";
import { decideCloseMemberSessions, listMembers } from "@/server/members";
import { usageSinceOf } from "@/server/workspaces";
import {
  changeRoleAction,
  closeMemberSessionsAction,
  createResetLinkAction,
  inviteAction,
  removeMemberAction,
  revokeInvitationAction,
} from "../actions";
import { InviteForm, MemberRow, RevokeButton, RoleLabel } from "./member-forms";

/** From how long without coming in it is said in the list: an account nobody uses is one to review. */
const MEMBER_AWAY_MS = 90 * 86_400_000;

export default async function MembersSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("settings")]);
  if (!ctx.allowed("member.manage")) return <Forbidden ctx={ctx} permission="member.manage" />;
  const format = await getAppFormat(ctx.workspace);
  const db = getDb();
  const workspaceId = ctx.workspace.id;
  const [members, pending, ownerCount, usageSince] = await Promise.all([
    listMembers(db, workspaceId),
    listPendingInvitations(db, workspaceId),
    countOwners(db, workspaceId),
    usageSinceOf(db, workspaceId),
  ]);
  const now = new Date();
  /** When they last came in. Before the workspace noted it, or they were in it, nothing is known. */
  const seen = ({ lastSeenAt, joinedAt }: (typeof members)[number]) => {
    const from = joinedAt > usageSince ? joinedAt : usageSince;
    const date = format.date(lastSeenAt ?? from, "medium");
    return {
      away: now.getTime() - (lastSeenAt ?? from).getTime() > MEMBER_AWAY_MS,
      seen:
        lastSeenAt === null
          ? t("members.notSeen", { date })
          : date === format.date(now, "medium")
            ? t("members.seenToday")
            : t("members.seen", { when: date }),
    };
  };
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
        await getResetSetup(),
      );

  return (
    <SettingsSection title={t("members.title")}>
      <SettingsList label={t("members.title")}>
        {members.map((m) => {
          const target: MemberRef = { userId: m.userId, workspaceId, role: m.role };
          const allowed = (change: "remove" | { role: string }) =>
            decideMemberChange(ctx.actor, workspaceId, {
              ...(change === "remove"
                ? { kind: "remove" }
                : { kind: "setRole", role: change.role }),
              target,
              ownerCount,
            }).allowed;
          const canGive = roles.filter((role) => allowed({ role }));
          return (
            <MemberRow
              key={m.userId}
              userId={m.userId}
              name={m.name}
              email={m.email}
              self={m.userId === ctx.viewer.id}
              joined={t("members.joined", { date: format.date(m.joinedAt, "medium") })}
              {...seen(m)}
              role={m.role}
              roleOptions={
                canGive.length < 2 || canGive.includes(m.role) ? canGive : [m.role, ...canGive]
              }
              canRemove={allowed("remove")}
              canReset={resettable.has(m.userId)}
              canCloseSessions={
                decideCloseMemberSessions(ctx.actor, workspaceId, target, ownerCount).allowed
              }
              resetLink={createResetLinkAction.bind(null, ctx.workspace.slug)}
              changeRole={changeRoleAction.bind(null, ctx.workspace.slug)}
              remove={removeMemberAction.bind(null, ctx.workspace.slug)}
              closeSessions={closeMemberSessionsAction.bind(null, ctx.workspace.slug)}
            />
          );
        })}
      </SettingsList>

      {pending.length > 0 ? (
        <SettingsGroup title={t("invitations.pendingTitle")}>
          <SettingsList label={t("invitations.pendingTitle")}>
            {pending.map((inv) => (
              <SettingsRow
                key={inv.id}
                name={inv.email}
                longName
                action={
                  roles.includes(inv.role) ? (
                    <RevokeButton
                      invitationId={inv.id}
                      email={inv.email}
                      action={revokeInvitationAction.bind(null, ctx.workspace.slug)}
                    />
                  ) : null
                }
              >
                <RoleLabel role={inv.role} /> ·{" "}
                {t("invitations.expires", {
                  when: format.dateTime(inv.expiresAt, "medium", "short"),
                })}
              </SettingsRow>
            ))}
          </SettingsList>
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        title={t("invitations.title")}
        intro={roles.length > 0 ? t("invitations.intro") : t("invitations.noRoles")}
      >
        {roles.length > 0 ? (
          <InviteForm roles={roles} action={inviteAction.bind(null, ctx.workspace.slug)} />
        ) : null}
      </SettingsGroup>
    </SettingsSection>
  );
}
