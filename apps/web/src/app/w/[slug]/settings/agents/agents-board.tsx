"use client";

import { Switch } from "@mixto/ui";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type ComponentProps,
  type ReactNode,
  startTransition,
  useActionState,
  useOptimistic,
  useState,
  useTransition,
} from "react";
import { FormError } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import type { AgentKeyState, FormState } from "../actions";
import { ConnectAgent } from "./connect-agent";

/**
 * The frame of the agents screen (ADR 0318): the answer and the switch above, the agents, and on
 * the side the detail of one or the panel to connect another.
 *
 * The answer of creating a key lives here, and not in its panel: it arrives together with the list
 * already rebuilt, where nothing asks for the panel any more, and the panel would take with it the
 * only copy of the key. While there is a key, the panel stays.
 */
export function AgentsBoard({
  headline,
  note,
  enabled,
  setEnabled,
  connecting,
  connectHref,
  agentHref,
  base,
  createKey,
  connect,
  table,
  detail,
}: {
  headline: string;
  note: ReactNode;
  enabled: boolean;
  setEnabled: (enabled: boolean) => Promise<FormState>;
  /** The address, or having no agent, asks for the panel to connect one. */
  connecting: boolean;
  connectHref: string;
  /** The address of an agent, up to its identifier. */
  agentHref: string;
  base: string;
  createKey: (state: AgentKeyState, form: FormData) => Promise<AgentKeyState>;
  connect: Omit<
    ComponentProps<typeof ConnectAgent>,
    "enabled" | "state" | "submit" | "pending" | "onClose"
  >;
  /** Null while no agent has ever been connected. */
  table: ReactNode | null;
  detail: ReactNode | null;
}) {
  const t = useTranslations("settings.agents");
  const router = useRouter();
  // Without a form it forgets the key, which does not stay in the page once its panel is left.
  const [state, submit, creating] = useActionState(
    async (before: AgentKeyState, form: FormData | null): Promise<AgentKeyState> =>
      form === null ? { errors: {} } : createKey(before, form),
    { errors: {} },
  );
  const [pending, startSwitch] = useTransition();
  const [on, setOn] = useOptimistic(enabled);
  const [error, setError] = useState<string | undefined>();
  const open = connecting || state.created !== undefined;
  const close = () => {
    const next = state.created ? `${agentHref}${state.created.id}` : base;
    startTransition(() => {
      submit(null);
      router.push(next, { scroll: false });
    });
  };
  return (
    <div className="@container">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-[1_1_26rem]">
          <h2 data-testid="agents-headline" className="text-heading font-strong text-balance">
            {headline}
          </h2>
          {note ? <p className="text-body text-muted-foreground">{note}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Switch
            label={t("enabled")}
            checked={on}
            loading={pending}
            onChange={(event) => {
              const next = event.target.checked;
              startSwitch(async () => {
                setOn(next);
                setError((await setEnabled(next)).errors.form);
              });
            }}
          />
          {open ? null : (
            <Link href={connectHref} scroll={false} className={`${buttonPrimary} max-md:h-touch`}>
              <Plus aria-hidden className="size-4" />
              {t("keys.title")}
            </Link>
          )}
        </div>
        <div className="w-full empty:hidden">
          <FormError error={error} />
        </div>
      </div>
      {/* Looking at an agent leaves the key just created behind: the panel says to copy it first. */}
      <div
        onClickCapture={(event) => {
          if (state.created && (event.target as Element).closest("a[data-agent]")) {
            startTransition(() => submit(null));
          }
        }}
        className={
          table === null
            ? "max-w-2xl"
            : "grid grid-cols-[minmax(0,1fr)] items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_23.75rem]"
        }
      >
        {table}
        <aside
          key="side"
          data-enter="panel"
          className={`min-w-0 rounded-theme-large border bg-card text-card-foreground ${open ? "@max-5xl:order-first" : detail ? "@max-5xl:hidden" : "hidden"}`}
        >
          {open ? (
            <ConnectAgent
              {...connect}
              enabled={on}
              state={state}
              submit={submit}
              pending={creating}
              onClose={table === null ? null : close}
            />
          ) : (
            detail
          )}
        </aside>
      </div>
    </div>
  );
}
