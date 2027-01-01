"use client";

import { buttonClass } from "@mixto/ui";
import { Check, Copy } from "lucide-react";
import { useMessages, useTranslations } from "next-intl";
import { useActionState, useEffect, useOptimistic, useRef, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { KeptSelect } from "@/components/forms/kept-select";
import { OpenRow } from "@/components/settings/open-row";
import { SettingsRow } from "@/components/settings/section";
import { Initial } from "@/components/shell/menu-parts";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { CloseSessionsState, FormState, InviteState, ResetLinkState } from "../actions";

type Action<S> = (state: S, form: FormData) => Promise<S>;

/** Name of a role in the screen language. A custom role (F4) is shown by its key. */
function useRoleName() {
  const t = useTranslations("roles");
  const known = useMessages().roles;
  return (role: string) => (Object.hasOwn(known, role) ? t(role as keyof typeof known) : role);
}

export function RoleLabel({ role }: { role: string }) {
  return <span>{useRoleName()(role)}</span>;
}

/**
 * A person of the workspace: who they are and their role, and behind «Cambiar» what can be done with
 * them: change the role, close their sessions, give them a link for another password and remove
 * them. Removing and closing sessions ask for a second confirmation on screen.
 */
export function MemberRow({
  userId,
  name,
  email,
  self,
  joined,
  seen,
  away,
  role,
  roleOptions,
  canRemove,
  canReset,
  canCloseSessions,
  changeRole,
  remove,
  resetLink,
  closeSessions,
}: {
  userId: string;
  name: string;
  email: string;
  /** It is whoever is looking. */
  self: boolean;
  /** Since when they are in the workspace, already written. */
  joined: string;
  /** When they last came in, already written. */
  seen: string;
  /** They have not come in for months: it is said without opening their row. */
  away: boolean;
  role: string;
  /** The roles it can be given. With one or none, the role is only said. */
  roleOptions: string[];
  canRemove: boolean;
  canReset: boolean;
  canCloseSessions: boolean;
  changeRole: Action<FormState>;
  remove: Action<FormState>;
  resetLink: Action<ResetLinkState>;
  closeSessions: Action<CloseSessionsState>;
}) {
  const t = useTranslations("settings.members");
  const roleName = useRoleName();
  const [open, setOpen] = useState(false);
  const [roleState, roleAction, rolePending] = useActionState(changeRole, { errors: {} });
  const [removeState, removeAction, removePending] = useActionState(remove, { errors: {} });
  const [resetState, resetAction, resetPending] = useActionState(resetLink, { errors: {} });
  const [closeState, closeAction, closePending] = useActionState(closeSessions, { errors: {} });
  const [confirming, setConfirming] = useState<"remove" | "sessions" | null>(null);
  // The closing done, the button comes back: the person is still on the list and one reads how many
  // were closed.
  useEffect(() => {
    if (closeState.closed !== undefined) setConfirming(null);
  }, [closeState]);
  // The one just chosen while it is being saved. Afterwards, the one the server says.
  const [shownRole, showRole] = useOptimistic(role);
  const roleForm = useRef<HTMLFormElement>(null);
  const shownName = name || email;
  const canChangeRole = roleOptions.length > 1;
  const row = {
    icon: <Initial text={shownName} small person />,
    name: (
      <>
        {shownName}
        {self ? <span className="font-regular text-muted-foreground"> ({t("you")})</span> : null}
      </>
    ),
  };
  const line = away ? (
    <>
      {email}
      <span className="block text-caption">{seen}</span>
    </>
  ) : (
    email
  );
  const roleNote = <span className="text-muted-foreground">{roleName(shownRole)}</span>;
  if (!canChangeRole && !canRemove && !canReset && !canCloseSessions) {
    return (
      <SettingsRow {...row} action={roleNote}>
        {line}
      </SettingsRow>
    );
  }
  return (
    <OpenRow {...row} value={line} note={roleNote} open={open} onOpenChange={setOpen}>
      <div className="flex flex-col items-start gap-4">
        {canChangeRole ? (
          <form
            ref={roleForm}
            action={(form) => {
              showRole(String(form.get("role")));
              roleAction(form);
            }}
            className="w-full max-w-sm"
          >
            <input type="hidden" name="userId" value={userId} />
            <Field id={`role-${userId}`} label={t("changeRole", { name: shownName })}>
              <KeptSelect
                id={`role-${userId}`}
                name="role"
                value={shownRole}
                disabled={rolePending}
                onChange={() => roleForm.current?.requestSubmit()}
                className={inputClass}
              >
                {roleOptions.map((r) => (
                  <option key={r} value={r}>
                    {roleName(r)}
                  </option>
                ))}
              </KeptSelect>
            </Field>
          </form>
        ) : null}
        {confirming === null ? (
          <div className="flex flex-wrap gap-2">
            {canCloseSessions ? (
              <button
                type="button"
                onClick={() => setConfirming("sessions")}
                aria-label={t("closeSessionsFor", { name: shownName })}
                className={buttonSecondary}
              >
                {t("closeSessions")}
              </button>
            ) : null}
            {canReset ? (
              <form action={resetAction}>
                <input type="hidden" name="userId" value={userId} />
                <button
                  type="submit"
                  disabled={resetPending}
                  aria-label={t("resetLinkFor", { name: shownName })}
                  className={buttonSecondary}
                >
                  {resetPending ? t("resetLinkCreating") : t("resetLink")}
                </button>
              </form>
            ) : null}
            {canRemove ? (
              <button
                type="button"
                onClick={() => setConfirming("remove")}
                aria-label={t("removeFor", { name: shownName })}
                className={buttonSecondary}
              >
                {t("remove")}
              </button>
            ) : null}
          </div>
        ) : (
          <form
            action={confirming === "remove" ? removeAction : closeAction}
            className="flex flex-wrap gap-2"
          >
            <input type="hidden" name="userId" value={userId} />
            <button
              type="submit"
              disabled={confirming === "remove" ? removePending : closePending}
              className={buttonDanger}
            >
              {t(confirming === "remove" ? "removeConfirm" : "closeSessionsConfirm", {
                name: shownName,
              })}
            </button>
            <button type="button" onClick={() => setConfirming(null)} className={buttonSecondary}>
              {t("cancel")}
            </button>
          </form>
        )}
        <FormError
          error={
            roleState.errors.form ??
            removeState.errors.form ??
            resetState.errors.form ??
            closeState.errors.form
          }
        />
        {closeState.closed !== undefined ? (
          <p role="status" className="text-body">
            {t("sessionsClosed", { count: closeState.closed, name: shownName })}
          </p>
        ) : null}
        {resetState.created ? (
          <ResetLinkResult userId={userId} created={resetState.created} />
        ) : null}
        <p className="text-caption text-muted-foreground">
          {joined}
          <br />
          {seen}
        </p>
      </div>
    </OpenRow>
  );
}

/** The just generated link, in view only once to copy and hand it over. */
function ResetLinkResult({
  userId,
  created,
}: {
  userId: string;
  created: NonNullable<ResetLinkState["created"]>;
}) {
  const t = useTranslations("settings.members");
  const [copied, setCopied] = useState(false);
  const fieldId = `reset-link-${userId}`;
  return (
    <div
      role="status"
      className="flex w-full max-w-2xl flex-col gap-2 rounded-theme border bg-muted p-4"
    >
      <p className="text-body">
        {t("resetLinkCreated", { email: created.email, minutes: created.minutes })}
      </p>
      <label htmlFor={fieldId} className="sr-only">
        {t("resetLinkLabel")}
      </label>
      <div className="flex gap-2">
        <input
          id={fieldId}
          readOnly
          value={created.link}
          onFocus={(e) => e.currentTarget.select()}
          className={`${inputClass} font-mono`}
        />
        <button
          type="button"
          className={`${buttonSecondary} shrink-0 whitespace-nowrap`}
          onClick={async () => {
            await navigator.clipboard.writeText(created.link);
            setCopied(true);
          }}
        >
          {copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
          <span className="ml-2">{copied ? t("resetLinkCopied") : t("resetLinkCopy")}</span>
        </button>
      </div>
    </div>
  );
}

/** Invite by mail with a role. The link is shown only once to copy it. */
export function InviteForm({ roles, action }: { roles: string[]; action: Action<InviteState> }) {
  const t = useTranslations("settings.invitations");
  const roleName = useRoleName();
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [copied, setCopied] = useState(false);
  const errors = state.errors;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <FormError error={errors.form} />
        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <Field id="invite-email" label={t("email")} error={errors.email}>
            <input
              id="invite-email"
              name="email"
              type="email"
              required
              autoComplete="off"
              className={inputClass}
              {...describedBy("invite-email", errors.email)}
            />
          </Field>
          <Field id="invite-role" label={t("role")} error={errors.role}>
            <select
              id="invite-role"
              name="role"
              required
              defaultValue={roles.includes("viewer") ? "viewer" : roles[0]}
              className={inputClass}
              {...describedBy("invite-role", errors.role)}
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {roleName(r)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div>
          <button type="submit" disabled={pending} className={buttonPrimary}>
            {pending ? t("submitting") : t("submit")}
          </button>
        </div>
      </form>

      {state.created ? (
        <div role="status" className="flex flex-col gap-2 rounded-theme border bg-muted p-4">
          <p className="text-body">{t("created", { email: state.created.email })}</p>
          <label htmlFor="invite-link" className="sr-only">
            {t("link")}
          </label>
          <div className="flex gap-2">
            <input
              id="invite-link"
              readOnly
              value={state.created.link}
              onFocus={(e) => e.currentTarget.select()}
              className={`${inputClass} font-mono`}
            />
            <button
              type="button"
              className={buttonSecondary}
              onClick={async () => {
                if (!state.created) return;
                await navigator.clipboard.writeText(state.created.link);
                setCopied(true);
              }}
            >
              {copied ? (
                <Check aria-hidden className="size-4" />
              ) : (
                <Copy aria-hidden className="size-4" />
              )}
              <span className="ml-2">{copied ? t("copied") : t("copy")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RevokeButton({
  invitationId,
  email,
  action,
}: {
  invitationId: string;
  email: string;
  action: Action<FormState>;
}) {
  const t = useTranslations("settings.invitations");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex flex-col gap-2 sm:items-end">
      <input type="hidden" name="invitationId" value={invitationId} />
      <button
        type="submit"
        disabled={pending}
        aria-label={t("revokeFor", { email })}
        className={`${buttonClass("secondary", "small")} max-md:h-touch`}
      >
        {t("revoke")}
      </button>
      <FormError error={state.errors.form} />
    </form>
  );
}
