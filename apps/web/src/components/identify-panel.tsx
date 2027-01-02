"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { IdentifyForm } from "@/app/account/account-forms";
import type { IdentifyState } from "@/app/account/types";
import type { ProviderChoice } from "@/components/sign-in/provider-buttons";
import { ProviderMark } from "@/components/sign-in/provider-mark";
import { buttonSecondary } from "@/components/state-panel";
import { OIDC_START_PATH } from "@/server/auth/paths";

/**
 * Asks whoever has the session to confirm it is them (ADR 0117), with their password or with a
 * provider they sign in with. The screen that shows it says what for; the texts of the box are the same.
 */
export function IdentifyPanel({
  intro,
  failed,
  none,
  action,
  password,
  providers,
  returnTo,
}: {
  intro: ReactNode;
  /** What to say if the provider did not confirm; null if it was not tried. */
  failed: string | null;
  /** What to say to whoever has no way of doing it from here. */
  none: string;
  action: (state: IdentifyState, form: FormData) => Promise<IdentifyState>;
  /** The person has a password in this installation. */
  password: boolean;
  /** The providers that serve this person. */
  providers: readonly ProviderChoice[];
  /** The screen that asks, where a provider brings them back to. */
  returnTo: string;
}) {
  const t = useTranslations("account.sessions");
  return (
    <div
      data-section="identify"
      className="flex flex-col gap-4 rounded-theme border bg-muted px-3 py-3 text-body"
    >
      <p>{intro}</p>
      {failed ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {failed}
        </p>
      ) : null}
      {password ? <IdentifyForm action={action} /> : null}
      {providers.length > 0 ? (
        // A normal submission to the route that starts the sign-in with the provider (ADR 0058). It
        // asks the provider for a new identification and comes back to `returnTo`, with this same
        // session.
        <form method="post" action={OIDC_START_PATH} className="flex flex-wrap gap-2">
          <input type="hidden" name="purpose" value="reauth" />
          <input type="hidden" name="next" value={returnTo} />
          {providers.map(({ id, kind, name }) => (
            <button
              key={id}
              type="submit"
              name="provider"
              value={id}
              className={`${buttonSecondary} gap-2`}
            >
              <ProviderMark kind={kind} />
              <span className="min-w-0 truncate">
                {name ? t("identifyWithProvider", { name }) : t("identifyWithProviderGeneric")}
              </span>
            </button>
          ))}
        </form>
      ) : null}
      {!password && providers.length === 0 ? <p>{none}</p> : null}
    </div>
  );
}
