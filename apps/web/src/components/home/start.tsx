import { tintOf } from "@mixto/widgets-kit/tint";
import { Check, ChevronRight, LayoutDashboard, Plug, Table2, Upload, UserPlus } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { Tile } from "@/components/page-tile";
import { Panel } from "@/components/panel";
import { workspaceHref } from "@/lib/nav";

export interface StartConnector {
  readonly id: string;
  readonly name: string;
  readonly icon: string | undefined;
  readonly family: "sql" | "tabular" | "api";
}

/** Where the data can come from: a file of the person or one of the installed connectors. */
export async function SourcesPanel({
  slug,
  upload,
  connectors,
}: {
  slug: string;
  /** The connector files are uploaded with, if there is one. */
  upload: string | undefined;
  connectors: readonly StartConnector[];
}) {
  const t = await getTranslations("home.sources");
  const href = (id: string) =>
    workspaceHref(slug, `/connections/new?connector=${encodeURIComponent(id)}`);
  return (
    <Panel title={t("title")}>
      <div className="@container flex flex-col gap-3 px-4 pb-4">
        {upload === undefined ? null : (
          <div className="flex flex-wrap items-center gap-3 rounded-theme border border-border-strong border-dashed p-3.5">
            <Tile tint="text-primary" large>
              <Upload className="size-4" />
            </Tile>
            <div className="min-w-0 flex-1">
              <p className="text-body font-emphasis">{t("fileTitle")}</p>
              <p className="text-caption text-muted-foreground">{t("fileBody")}</p>
            </div>
            <Link href={href(upload)} className={buttonSecondary}>
              {t("fileAction")}
            </Link>
          </div>
        )}
        <ul className="grid grid-cols-2 gap-2 @lg:grid-cols-3">
          {connectors.map((one) => (
            <li key={one.id} className="enter-row">
              <Link
                href={href(one.id)}
                className="flex h-full items-center gap-2.5 rounded-theme border p-2.5 text-body font-emphasis transition hover:-translate-y-0.5 hover:border-border-strong hover:shadow-raised"
              >
                <ConnectorIcon svg={one.icon} family={one.family} tint={tintOf(one.id)} />
                <span className="min-w-0 break-words">{one.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

const STEPS = [
  { key: "connect", Icon: Plug, begin: "/connections/new", review: "/data", tint: "text-chart-1" },
  { key: "query", Icon: Table2, begin: "/data/bring", review: "/data", tint: "text-chart-2" },
  {
    key: "page",
    Icon: LayoutDashboard,
    begin: "/pages/new",
    review: "/pages",
    tint: "text-chart-3",
  },
] as const;

export type StepStates = Readonly<
  Record<(typeof STEPS)[number]["key"], { readonly allowed: boolean; readonly done: boolean }>
>;

/** The steps to the first page, for as long as there is none (ADR 0127). */
export async function StepsPanel({ slug, states }: { slug: string; states: StepStates }) {
  const t = await getTranslations("home");
  // Only the next step carries the filled button: it is what there is to do now.
  const next = STEPS.find(({ key }) => states[key].allowed && !states[key].done)?.key;
  return (
    <Panel title={t("stepsTitle")}>
      <ol className="flex flex-col">
        {STEPS.map(({ key, Icon, begin, review, tint }) => {
          const { allowed, done } = states[key];
          return (
            <li
              key={key}
              data-step={key}
              data-done={done}
              className="enter-row flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3"
            >
              <Tile tint={done ? "text-success" : tint} large>
                {done ? <Check className="size-4" /> : <Icon className="size-4" />}
              </Tile>
              <div className="min-w-0 flex-1 basis-40">
                <h3 className="text-body font-emphasis">{t(`steps.${key}.title`)}</h3>
                <p className="text-caption text-muted-foreground">
                  {allowed ? (done ? t("done") : t(`steps.${key}.body`)) : t("restricted")}
                </p>
              </div>
              {allowed ? (
                <Link
                  href={workspaceHref(slug, done ? review : begin)}
                  className={key === next ? buttonPrimary : buttonSecondary}
                >
                  {t(done ? `steps.${key}.review` : `steps.${key}.action`)}
                </Link>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

export interface NextStep {
  /** `connectFirst`: there is no source yet, so there is no «more» to connect. */
  readonly key: "connectFirst" | "connect" | "page" | "invite";
  readonly href: string;
}

const NEXT_ICONS = {
  connectFirst: Plug,
  connect: Plug,
  page: LayoutDashboard,
  invite: UserPlus,
} as const;
const NEXT_TINTS = {
  connectFirst: "text-chart-1",
  connect: "text-chart-1",
  page: "text-chart-2",
  invite: "text-chart-3",
} as const;

/** What to do after the first page. */
export async function NextSteps({ steps }: { steps: readonly NextStep[] }) {
  const t = await getTranslations("home.next");
  return (
    <Panel title={t("title")}>
      <ul className="px-2 pb-2">
        {steps.map(({ key, href }) => {
          const Icon = NEXT_ICONS[key];
          return (
            <li key={key} className="enter-row">
              <Link
                href={href}
                className="flex min-h-10 items-center gap-2.5 rounded-theme px-2 text-body hover:bg-accent hover:text-accent-foreground"
              >
                <Tile tint={NEXT_TINTS[key]} large>
                  <Icon className="size-4" />
                </Tile>
                <span className="min-w-0 flex-1">{t(key)}</span>
                <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
