"use client";

import { Check, Copy } from "lucide-react";
import { useMessages, useTranslations } from "next-intl";
import { useActionState, useEffect, useOptimistic, useRef, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { KeptSelect } from "@/components/forms/kept-select";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { CloseSessionsState, FormState, InviteState, ResetLinkState } from "../actions";

type Action<S> = (state: S, form: FormData) => Promise<S>;

/** Name of a role in the screen language. A custom role (F4) is shown by its key. */
function useRoleName() {
  const t = useTranslations("roles");
  const known = useMessages().roles;
  return (role: string) => (Object.hasOwn(known, role) ? t(role as keyof typeof known) : role);
}

export function RoleLabel({ role, inline = false }: { role: string; inline?: boolean }) {
  const name = useRoleName()(role);
  if (inline) return <span>{name}</span>;
  return (
    <span className="inline-flex h-8 items-center rounded-theme border px-3 text-body">{name}</span>
  );
}

/**
 * Change the role, remove a member and close their sessions. Removing and closing sessions ask for
 * a second confirmation on screen.
 */
export function MemberActions({
  userId,
  name,
  role,
  roleOptions,
  canChangeRole,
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
  role: string;
  roleOptions: string[];
  canChangeRole: boolean;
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
  const [roleState, roleAction, rolePending] = useActionState(changeRole, { errors: {} });
  const [removeState, removeAction, removePending] = useActionState(remove, { errors: {} });
  const [resetState, resetAction, resetPending] = useActionState(resetLink, { errors: {} });
  const [closeState, closeAction, closePending] = useActionState(closeSessions, { errors: {} });
  const [confirming, setConfirming] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  // The closing done, the button comes back: the person is still on the list and one reads how many
  // were closed.
  useEffect(() => {
    if (closeState.closed !== undefined) setConfirmingClose(false);
  }, [closeState]);
  // The one just chosen while it is being saved. Afterwards, the one the server says.
  const [shownRole, showRole] = useOptimistic(role);
  const roleForm = useRef<HTMLFormElement>(null);
  const selectId = `role-${userId}`;

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        {canChangeRole ? (
          <form
            ref={roleForm}
            action={(form) => {
              showRole(String(form.get("role")));
              roleAction(form);
            }}
          >
            <input type="hidden" name="userId" value={userId} />
            <label htmlFor={selectId} className="sr-only">
              {t("changeRole", { name })}
            </label>
            <KeptSelect
              id={selectId}
              name="role"
              value={shownRole}
              disabled={rolePending}
              onChange={() => roleForm.current?.requestSubmit()}
              className={`${inputClass} w-auto`}
            >
              {roleOptions.map((r) => (
                <option key={r} value={r}>
                  {roleName(r)}
                </option>
              ))}
            </KeptSelect>
          </form>
        ) : (
          <RoleLabel role={role} />
        )}
        {canRemove ? (
          confirming ? (
            <form action={removeAction} className="flex gap-2">
              <input type="hidden" name="userId" value={userId} />
              <button type="submit" disabled={removePending} className={buttonDanger}>
                {t("removeConfirm", { name })}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className={buttonSecondary}
              >
                {t("cancel")}
              </button>
            </form>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className={buttonSecondary}>
              {t("remove")}
            </button>
          )
        ) : null}
        {canCloseSessions ? (
          confirmingClose ? (
            <form action={closeAction} className="flex flex-wrap gap-2">
              <input type="hidden" name="userId" value={userId} />
              <button type="submit" disabled={closePending} className={buttonDanger}>
                {t("closeSessionsConfirm", { name })}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClose(false)}
                className={buttonSecondary}
              >
                {t("cancel")}
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingClose(true)}
              aria-label={t("closeSessionsFor", { name })}
              className={buttonSecondary}
            >
              {t("closeSessions")}
            </button>
          )
        ) : null}
        {canReset ? (
          <form action={resetAction}>
            <input type="hidden" name="userId" value={userId} />
            <button
              type="submit"
              disabled={resetPending}
              aria-label={t("resetLinkFor", { name })}
              className={buttonSecondary}
            >
              {resetPending ? t("resetLinkCreating") : t("resetLink")}
            </button>
          </form>
        ) : null}
      </div>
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
          {t("sessionsClosed", { count: closeState.closed, name })}
        </p>
      ) : null}
      {resetState.created ? <ResetLinkResult userId={userId} created={resetState.created} /> : null}
    </div>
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
  action,
}: {
  invitationId: string;
  action: Action<FormState>;
}) {
  const t = useTranslations("settings.invitations");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex flex-col gap-2 sm:items-end">
      <input type="hidden" name="invitationId" value={invitationId} />
      <button type="submit" disabled={pending} className={buttonSecondary}>
        {t("revoke")}
      </button>
      <FormError error={state.errors.form} />
    </form>
  );
}
