"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { IdentifyForm } from "@/app/account/account-forms";
import type { IdentifyState } from "@/app/account/types";
import { buttonSecondary } from "@/components/state-panel";

/**
 * Asks whoever has the session to confirm it is them (ADR 0117), with their password or with the
 * identity provider. The screen that shows it says what for; the texts of the box are the same.
 */
export function IdentifyPanel({
  intro,
  failed,
  none,
  action,
  password,
  provider,
}: {
  intro: ReactNode;
  /** What to say if the provider did not confirm; null if it was not tried. */
  failed: string | null;
  /** What to say to whoever has neither of the two ways. */
  none: string;
  action: (state: IdentifyState, form: FormData) => Promise<IdentifyState>;
  /** The person has a password in this installation. */
  password: boolean;
  /** The provider, if it serves this person: where it starts, where to return and its name. */
  provider: { startPath: string; returnTo: string; name: string | null } | null;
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
      {provider ? (
        // A normal submission to the route that starts the sign-in with the provider (ADR 0058). It
        // asks the provider for a new identification and comes back to `returnTo`, with this same
        // session.
        <form method="post" action={provider.startPath}>
          <input type="hidden" name="purpose" value="reauth" />
          <input type="hidden" name="next" value={provider.returnTo} />
          <button type="submit" className={buttonSecondary}>
            {provider.name
              ? t("identifyWithProvider", { name: provider.name })
              : t("identifyWithProviderGeneric")}
          </button>
        </form>
      ) : null}
      {!password && !provider ? <p>{none}</p> : null}
    </div>
  );
}
