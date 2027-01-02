"use client";

/**
 * The button of a newer version, from the moment it starts to arrive, and its box: what it brings and, once
 * it is here, when to put it in place (ADR 0319).
 */
import { Popover } from "@mixto/ui";
import { CircleArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { type AppUpdate, RESTART_APP } from "@/lib/app-update";
import { useAppFormat } from "@/lib/use-format";

export function AppUpdateBox({ update }: { update: AppUpdate }) {
  const t = useTranslations("shell.update");
  const format = useAppFormat();
  const [open, setOpen] = useState(false);
  const { version, current, percent, news } = update;
  const name = t("name", { version });
  return (
    <Popover
      label={name}
      align="end"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button
          type="button"
          className="motion-colors inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme bg-primary/10 px-3 text-body font-emphasis whitespace-nowrap text-primary hover:bg-primary/15"
        >
          {percent === null ? (
            <CircleArrowUp aria-hidden className="size-4" />
          ) : (
            <Ring percent={percent} />
          )}
          {t("ready")}
        </button>
      }
    >
      <div className="w-70 text-support">
        <div className="flex items-baseline gap-2">
          <h2 className="mr-auto text-body font-emphasis">{name}</h2>
          <p className="text-caption text-muted-foreground">{t("current", { version: current })}</p>
        </div>
        {news.length === 0 ? null : (
          <ul className="mt-2 flex flex-col gap-1.5">
            {news.map(({ title, text }) => (
              <li key={title} className="text-muted-foreground">
                <span className="font-emphasis text-foreground">{title}</span> · {text}
              </li>
            ))}
          </ul>
        )}
        {/* The same height while it arrives and when it is here: nothing moves under whoever is reading. */}
        <div className="-mx-3 mt-3 border-t px-3 pt-3">
          {percent === null ? (
            <div className="flex flex-wrap gap-2">
              {/* A plain link: the app reads where it goes and restarts, and the page never leaves. */}
              <a href={RESTART_APP} className={`${buttonPrimary} flex-1`}>
                {t("now")}
              </a>
              <button type="button" className={buttonSecondary} onClick={() => setOpen(false)}>
                {t("later")}
              </button>
            </div>
          ) : (
            <div className="flex h-control items-center gap-3">
              <Bar percent={percent} label={name} />
              <span className="shrink-0 numeric">{format.percent(percent / 100, 0)}</span>
            </div>
          )}
          <p role="status" className="mt-2 text-caption text-muted-foreground">
            {percent === null ? t("safe") : t("coming")}
          </p>
        </div>
      </div>
    </Popover>
  );
}

function Bar({ percent, label }: { percent: number; label: string }) {
  return (
    <svg
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 min-w-0 flex-1 text-primary"
    >
      <rect width="100%" height="100%" rx={3} fill="currentColor" opacity={0.15} />
      <rect width={`${percent}%`} height="100%" rx={3} fill="currentColor" />
    </svg>
  );
}

const AROUND = 2 * Math.PI * 9;

/** In the button, how much has arrived without opening anything. */
function Ring({ percent }: { percent: number }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={3}
      className="size-4 -rotate-90"
    >
      <circle cx={12} cy={12} r={9} opacity={0.25} />
      <circle cx={12} cy={12} r={9} strokeDasharray={`${(AROUND * percent) / 100} ${AROUND}`} />
    </svg>
  );
}
